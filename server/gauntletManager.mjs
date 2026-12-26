// Multi-Worker Headless Commander Gauntlet Orchestrator.
// Manages a warm pool of Ironsmith WASM worker threads (partitioned deterministically by archetype so
// each worker compiles its assigned archetypes ONCE and reuses them across all future deck tests),
// resolves user deck cards cleanly via gauntletCards.json + Scryfall batch lookup, aggregates live
// statistical telemetry, and supports clean cancellation + idle memory reclamation.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import {
  GAUNTLET_CATEGORIES,
  GAUNTLET_DECKS,
  getGauntletArchetypeSummaries,
  loadGauntletCardDict,
} from './gauntletDecks.mjs';
import { buildFastGauntletDeck, runFastCommanderBattle } from './fastGauntletSim.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_SCRIPT = path.join(__dirname, 'gauntletWorker.mjs');

const IDLE_SHUTDOWN_MS = 20 * 60 * 1000;
const JOB_RETENTION_MS = 60 * 60 * 1000;
const SCRYFALL_HEADERS = {
  'User-Agent': 'MyMTGCollectionGauntlet/1.0',
  Accept: 'application/json',
  'Content-Type': 'application/json',
};

function computeWorkerCount() {
  const cpus = Math.max(1, os.cpus().length || 2);
  const totalMemGb = os.totalmem() / 1024 ** 3;
  // Each Ironsmith WASM worker uses ~160–240 MB RAM; leave plenty of headroom for Express + Arena
  const maxByMem = Math.max(1, Math.floor((totalMemGb - 1.5) / 0.35));
  const maxByCpu = cpus >= 12 ? 5 : cpus >= 8 ? 4 : cpus >= 4 ? 2 : 1;
  return Math.max(1, Math.min(5, maxByCpu, maxByMem));
}

function compactScryfallCard(sc) {
  const c = {
    name: sc.name,
    mana_cost:
      sc.mana_cost ??
      (Array.isArray(sc.card_faces)
        ? sc.card_faces
            .map((f) => f.mana_cost || '')
            .filter(Boolean)
            .join(' // ')
        : ''),
    type_line: sc.type_line || (Array.isArray(sc.card_faces) ? sc.card_faces[0]?.type_line : '') || '',
    oracle_text:
      sc.oracle_text ??
      (Array.isArray(sc.card_faces) ? sc.card_faces[0]?.oracle_text : '') ??
      '',
    layout: sc.layout || 'normal',
    cmc: Number(sc.cmc || 0),
    color_identity: Array.isArray(sc.color_identity) ? sc.color_identity : [],
  };
  for (const k of ['power', 'toughness', 'loyalty', 'defense']) {
    if (sc[k] != null) c[k] = String(sc[k]);
  }
  if (Array.isArray(sc.keywords) && sc.keywords.length) c.keywords = sc.keywords;
  if (Array.isArray(sc.card_faces) && sc.card_faces.length >= 2) {
    c.card_faces = sc.card_faces.map((f) => {
      const o = {
        name: f.name,
        mana_cost: f.mana_cost || '',
        type_line: f.type_line || '',
        oracle_text: f.oracle_text || '',
      };
      for (const k of ['power', 'toughness', 'loyalty', 'defense']) {
        if (f[k] != null) o[k] = String(f[k]);
      }
      return o;
    });
  }
  return c;
}

// 95% Wilson score confidence interval (returned in 0..100%)
function wilsonInterval95(successes, n) {
  if (n <= 0) return [0, 100];
  const z = 1.96;
  const p = Math.max(0, Math.min(1, successes / n));
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [
    Math.round(Math.max(0, (center - margin) * 100) * 10) / 10,
    Math.round(Math.min(100, (center + margin) * 100) * 10) / 10,
  ];
}

// Maps empirical battle telemetry vs the standardized Bracket 3 Gauntlet into a 0-100 Power Score & Bracket tier
function computePowerRating({ effectiveWinRate, avgWinTurn, avgLifeOnWin, completedGames }) {
  if (completedGames <= 0) {
    return { powerScore: 0, estimatedBracket: 2, estimatedTier: 'Pending...' };
  }
  // Base score comes directly from effective win rate (0..100) scaled gently so 50% vs B3 gauntlet ≈ 60 Power (mid-Bracket 3)
  // 20% -> ~31 (B1/Low B2), 38% -> ~48 (Precon B2), 55% -> ~64 (Tuned B3), 72% -> ~79 (High-Power B4), 88% -> ~93 (cEDH B5)
  const base = 14 + effectiveWinRate * 0.88;

  // Speed modifier (in standard Commander rounds): fast wins (T5-T7) add up to +6; slow T12+ wins subtract up to -4
  let speedMod = 0;
  if (avgWinTurn != null && Number.isFinite(avgWinTurn)) {
    speedMod = Math.max(-4, Math.min(6, (9.5 - avgWinTurn) * 1.4));
  }

  // Dominance modifier: high remaining life on wins adds up to +2.5
  let domMod = 0;
  if (avgLifeOnWin != null && Number.isFinite(avgLifeOnWin)) {
    domMod = Math.max(-1.5, Math.min(2.5, ((avgLifeOnWin - 25) / 15) * 2));
  }

  const powerScore = Math.round(Math.max(1, Math.min(100, base + speedMod + domMod)));

  let estimatedBracket = 2;
  let estimatedTier = 'Bracket 2 — Core / Precon';
  if (powerScore >= 88) {
    estimatedBracket = 5;
    estimatedTier = 'Bracket 5 — cEDH / Apex';
  } else if (powerScore >= 73) {
    estimatedBracket = 4;
    estimatedTier = 'Bracket 4 — Optimized High-Power';
  } else if (powerScore >= 54) {
    estimatedBracket = 3;
    estimatedTier = 'Bracket 3 — Upgraded / Tuned';
  } else if (powerScore >= 36) {
    estimatedBracket = 2;
    estimatedTier = 'Bracket 2 — Core / Precon';
  } else {
    estimatedBracket = 1;
    estimatedTier = 'Bracket 1 — Exhibition / Casual';
  }

  return { powerScore, estimatedBracket, estimatedTier };
}

export class GauntletManager {
  constructor({ arenaWebDir, isArenaReady }) {
    this.arenaWebDir = arenaWebDir;
    this.isArenaReady = isArenaReady;
    this.workerCount = computeWorkerCount();
    this.workers = []; // [{ worker, index, readyPromise }]
    this.idleTimer = null;
    this.jobs = new Map();
    this.activeJobId = null;
    this.userCardCache = new Map(); // normalized lower name -> compact Scryfall card
  }

  getInfo() {
    const hasCards = fs.existsSync(path.join(__dirname, 'gauntletCards.json'));
    return {
      ready: hasCards,
      wasmReady: Boolean(this.isArenaReady() && hasCards),
      workerCount: this.workerCount,
      categories: GAUNTLET_CATEGORIES,
      archetypes: getGauntletArchetypeSummaries(),
    };
  }

  touchIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.activeJobId) {
        this.shutdownPool();
      }
    }, IDLE_SHUTDOWN_MS);
    this.idleTimer.unref?.();
  }

  shutdownPool() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    for (const slot of this.workers) {
      try {
        slot.worker.terminate();
      } catch {
        // ignore
      }
    }
    this.workers = [];
  }

  async ensureWorkers(neededCount) {
    const count = Math.max(1, Math.min(this.workerCount, neededCount));
    const readyPromises = [];

    for (let i = 0; i < count; i++) {
      if (!this.workers[i]) {
        const w = new Worker(WORKER_SCRIPT, {
          workerData: {
            arenaWebDir: this.arenaWebDir,
            workerIndex: i,
          },
        });
        let resolveReady;
        let rejectReady;
        const readyPromise = new Promise((res, rej) => {
          resolveReady = res;
          rejectReady = rej;
        });

        const slot = { worker: w, index: i, ready: false, readyPromise };
        this.workers[i] = slot;

        w.on('message', (msg) => {
          if (msg?.kind === 'ready') {
            slot.ready = true;
            resolveReady();
            return;
          }
          this.handleWorkerMessage(msg);
        });

        w.on('error', (err) => {
          console.error(`[GauntletManager] Worker #${i} error:`, err);
          if (!slot.ready) rejectReady(err);
          this.handleWorkerCrash(i, err);
        });

        w.on('exit', (code) => {
          if (this.workers[i] === slot) {
            this.workers[i] = null;
          }
          if (!slot.ready && code !== 0) {
            rejectReady(new Error(`Gauntlet worker #${i} exited with code ${code}`));
          }
        });
      }
      readyPromises.push(this.workers[i].readyPromise);
    }

    await Promise.all(readyPromises);
    this.touchIdleTimer();
    return this.workers.slice(0, count);
  }

  handleWorkerCrash(workerIndex, err) {
    if (!this.activeJobId) return;
    const job = this.jobs.get(this.activeJobId);
    if (!job || job.phase === 'done' || job.phase === 'cancelled' || job.phase === 'error') return;
    job.workerErrors.push(`Worker #${workerIndex}: ${err?.message || String(err)}`);
    job.workersRemaining.delete(workerIndex);
    if (job.workersRemaining.size === 0) {
      job.phase = job.completedGames > 0 ? 'done' : 'error';
      job.error = job.workerErrors.join('; ');
      job.finishedAt = Date.now();
      this.activeJobId = null;
      this.touchIdleTimer();
    }
  }

  async resolveUserDeckCards(rawCards) {
    const dict = loadGauntletCardDict();
    const dictByLower = new Map();
    for (const [k, v] of Object.entries(dict)) {
      dictByLower.set(k.toLowerCase(), v);
    }

    const activeCards = (Array.isArray(rawCards) ? rawCards : []).filter(
      (c) => c && c.name && !c.isMaybeboard && Number(c.quantity || 1) > 0
    );

    const uniqueNames = new Set();
    for (const c of activeCards) {
      uniqueNames.add(String(c.name).trim());
    }

    const missingNames = [];
    for (const name of uniqueNames) {
      const low = name.toLowerCase();
      if (!dictByLower.has(low) && !this.userCardCache.has(low)) {
        missingNames.push(name);
      }
    }

    // Batch-resolve missing cards from Scryfall (/cards/collection supports up to 75/req)
    const unresolved = [];
    for (let i = 0; i < missingNames.length; i += 70) {
      const batch = missingNames.slice(i, i + 70);
      const identifiers = batch.map((name) => {
        // Scryfall /cards/collection prefers front face for DFC/split if full string fails
        const clean = name.includes(' // ') ? name.split(' // ')[0].trim() : name;
        return { name: clean };
      });
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: SCRYFALL_HEADERS,
        body: JSON.stringify({ identifiers }),
      });
      if (!res.ok) {
        throw new Error(`Scryfall lookup failed (HTTP ${res.status}).`);
      }
      const data = await res.json();
      for (const sc of data.data || []) {
        const compacted = compactScryfallCard(sc);
        this.userCardCache.set(sc.name.toLowerCase(), compacted);
        if (Array.isArray(sc.card_faces) && sc.card_faces[0]?.name) {
          this.userCardCache.set(sc.card_faces[0].name.toLowerCase(), compacted);
        }
      }
      for (const nf of data.not_found || []) {
        if (nf?.name) unresolved.push(nf.name);
      }
      if (i + 70 < missingNames.length) {
        await new Promise((r) => setTimeout(r, 90));
      }
    }

    // Build commandersData and main arrays
    const commandersData = [];
    const main = [];
    const failedResolve = [...unresolved];

    const lookup = (name) => {
      const low = name.toLowerCase();
      if (dictByLower.has(low)) return dictByLower.get(low);
      if (this.userCardCache.has(low)) return this.userCardCache.get(low);
      if (name.includes(' // ')) {
        const front = name.split(' // ')[0].trim().toLowerCase();
        if (dictByLower.has(front)) return dictByLower.get(front);
        if (this.userCardCache.has(front)) return this.userCardCache.get(front);
      }
      return null;
    };

    for (const entry of activeCards) {
      const nm = String(entry.name).trim();
      const sc = lookup(nm);
      if (!sc) {
        if (!failedResolve.includes(nm)) failedResolve.push(nm);
        continue;
      }
      const qty = Math.max(1, Math.min(99, Number(entry.quantity || 1)));
      if (entry.isCommander) {
        commandersData.push(sc);
      } else {
        for (let q = 0; q < qty; q++) {
          main.push(sc);
        }
      }
    }

    if (main.length < 15) {
      throw new Error('Deck must have at least 15 playable mainboard cards to run the Gauntlet.');
    }

    return {
      commandersData,
      main,
      unresolved: failedResolve,
    };
  }

  pruneOldJobs() {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (id === this.activeJobId) continue;
      if (now - (job.finishedAt || job.startedAt) > JOB_RETENTION_MS) {
        this.jobs.delete(id);
      }
    }
  }

  async startJob({ deckName, cards, gamesPerArchetype = 5, archetypeIds = null, engineMode = 'fast' }) {
    const mode = engineMode === 'wasm' ? 'wasm' : 'fast';
    if (mode === 'wasm' && !this.isArenaReady()) {
      throw new Error('Ironsmith Battle Arena WASM engine is not installed on the server.');
    }
    this.pruneOldJobs();

    // Cancel any currently running gauntlet job cleanly before starting a new one
    if (this.activeJobId) {
      this.cancelJob(this.activeJobId);
    }

    const validIds = new Set(GAUNTLET_DECKS.map((d) => d.id));
    const selectedDefs =
      Array.isArray(archetypeIds) && archetypeIds.length > 0
        ? GAUNTLET_DECKS.filter((d) => archetypeIds.includes(d.id) && validIds.has(d.id))
        : GAUNTLET_DECKS;

    if (selectedDefs.length === 0) {
      throw new Error('Select at least one Gauntlet archetype to simulate.');
    }

    const maxPer = mode === 'fast' ? 25 : 10;
    const perArch = Math.max(1, Math.min(maxPer, Math.round(Number(gamesPerArchetype) || 5)));
    const resolved = await this.resolveUserDeckCards(cards);

    const jobId = 'gnt-' + crypto.randomBytes(6).toString('hex');
    const totalGames = selectedDefs.length * perArch;
    const baseSeed = (crypto.randomBytes(4).readUInt32BE(0) % 900000) + 10000;

    const archStats = new Map();
    for (const def of selectedDefs) {
      archStats.set(def.id, {
        id: def.id,
        name: def.name,
        category: def.category,
        commander: def.commander,
        colorIdentity: def.colorIdentity,
        description: def.description,
        gamesTotal: perArch,
        gamesCompleted: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        totalTurns: 0,
        winTurnsSum: 0,
        lossTurnsSum: 0,
        lifeOnWinSum: 0,
        fastestWinTurn: null,
        mulligansSum: 0,
        playWins: 0,
        playGames: 0,
        drawWins: 0,
        drawGames: 0,
        commanderDamageWins: 0,
        millLosses: 0,
        turnCapDraws: 0,
      });
    }

    const userDeckPayload = {
      name: String(deckName || 'Commander Deck').trim(),
      commandersData: resolved.commandersData,
      main: resolved.main,
    };

    // FAST HEADLESS ENGINE: runs 100–400 card-aware Commander battles in < 2 seconds!
    if (mode === 'fast') {
      const job = {
        jobId,
        engineMode: 'fast',
        deckName: userDeckPayload.name,
        commanderName: resolved.commandersData[0]?.name || 'Commander',
        gamesPerArchetype: perArch,
        totalGames,
        completedGames: 0,
        phase: 'simulating',
        workerCount: 1,
        startedAt: Date.now(),
        simStartedAt: Date.now(),
        finishedAt: null,
        error: null,
        compileByWorker: new Map([[0, { done: 1, total: 1 }]]),
        workersRemaining: new Set([0]),
        workerErrors: [],
        failedDeckCards: new Set(resolved.unresolved),
        archStats,
        selectedOrder: selectedDefs.map((d) => d.id),
      };

      this.jobs.set(jobId, job);
      this.activeJobId = jobId;

      // Run in micro-sliced chunks via setImmediate so Express remains 100% responsive & cancelable
      const queue = [];
      selectedDefs.forEach((def, localIdx) => {
        const oppDeck = buildFastGauntletDeck(def.id);
        for (let g = 0; g < perArch; g++) {
          queue.push({
            archetypeId: def.id,
            oppDeck,
            seed: baseSeed + localIdx * 100 + g * 7,
            userFirst: (g + localIdx) % 2 === 0,
          });
        }
      });

      const runChunk = () => {
        if (job.phase === 'cancelled') return;
        const CHUNK = 15;
        for (let k = 0; k < CHUNK && queue.length > 0; k++) {
          const item = queue.shift();
          const r = runFastCommanderBattle(userDeckPayload, item.oppDeck, {
            seed: item.seed,
            userFirst: item.userFirst,
          });
          this.recordGameResult(job, item.archetypeId, r);
        }
        if (queue.length > 0 && job.phase !== 'cancelled') {
          setImmediate(runChunk);
        } else {
          if (job.phase !== 'cancelled') job.phase = 'done';
          job.finishedAt = Date.now();
          job.workersRemaining.clear();
          if (this.activeJobId === job.jobId) this.activeJobId = null;
        }
      };

      setImmediate(runChunk);

      return {
        ok: true,
        jobId,
        engineMode: 'fast',
        totalGames,
        workerCount: 1,
        status: this.getJobStatus(jobId),
      };
    }

    // DEEP IRONSMITH WASM ENGINE (Multi-Worker Pool)
    // Deterministic shard: assign each archetype to (globalIndex % workerCount) so every worker ALWAYS
    // owns the exact same subset of archetypes and keeps them compiled in warm WASM RAM!
    const activeWorkerCount = Math.min(this.workerCount, selectedDefs.length);
    const workerTasks = Array.from({ length: activeWorkerCount }, () => []);

    selectedDefs.forEach((def, localIdx) => {
      const globalIdx = GAUNTLET_DECKS.findIndex((d) => d.id === def.id);
      const bucket = globalIdx % activeWorkerCount;
      const games = [];
      for (let g = 0; g < perArch; g++) {
        games.push({
          gameIndex: g,
          seed: baseSeed + globalIdx * 100 + g * 7,
          userFirst: (g + localIdx) % 2 === 0,
        });
      }
      workerTasks[bucket].push({
        archetypeId: def.id,
        games,
      });
    });

    const usedWorkers = workerTasks
      .map((tasks, idx) => ({ idx, tasks }))
      .filter((w) => w.tasks.length > 0);

    const job = {
      jobId,
      engineMode: 'wasm',
      deckName: userDeckPayload.name,
      commanderName: resolved.commandersData[0]?.name || 'Commander',
      gamesPerArchetype: perArch,
      totalGames,
      completedGames: 0,
      phase: 'compiling',
      workerCount: usedWorkers.length,
      startedAt: Date.now(),
      simStartedAt: null,
      finishedAt: null,
      error: null,
      compileByWorker: new Map(),
      workersRemaining: new Set(usedWorkers.map((w) => w.idx)),
      workerErrors: [],
      failedDeckCards: new Set(resolved.unresolved),
      archStats,
      selectedOrder: selectedDefs.map((d) => d.id),
    };

    this.jobs.set(jobId, job);
    this.activeJobId = jobId;

    // Boot/reuse warm worker pool & dispatch batches asynchronously
    const workers = await this.ensureWorkers(activeWorkerCount);

    for (const { idx, tasks } of usedWorkers) {
      job.compileByWorker.set(idx, { done: 0, total: 1 });
      workers[idx].worker.postMessage({
        kind: 'run_batch',
        jobId,
        userDeck: userDeckPayload,
        tasks,
      });
    }

    return {
      ok: true,
      jobId,
      engineMode: 'wasm',
      totalGames,
      workerCount: usedWorkers.length,
      status: this.getJobStatus(jobId),
    };
  }

  recordGameResult(job, archetypeId, r) {
    if (job.phase === 'compiling') {
      job.phase = 'simulating';
      job.simStartedAt = Date.now();
    }
    const st = job.archStats.get(archetypeId);
    if (!st || !r) return;

    st.gamesCompleted++;
    job.completedGames++;
    const turns = Math.max(1, Number(r.turns || 1));
    st.totalTurns += turns;
    st.mulligansSum += Number(r.userMulligans || 0);

    if (r.userFirst) st.playGames++;
    else st.drawGames++;

    if (r.outcome === 'win') {
      st.wins++;
      st.winTurnsSum += turns;
      st.lifeOnWinSum += Number(r.userLife || 0);
      if (st.fastestWinTurn == null || turns < st.fastestWinTurn) {
        st.fastestWinTurn = turns;
      }
      if (r.userFirst) st.playWins++;
      else st.drawWins++;
      if (r.winMethod === 'commander_damage') st.commanderDamageWins++;
    } else if (r.outcome === 'loss') {
      st.losses++;
      st.lossTurnsSum += turns;
      if (r.winMethod === 'mill') st.millLosses++;
    } else {
      st.draws++;
      if (r.winMethod === 'turn_cap') st.turnCapDraws++;
    }
  }

  handleWorkerMessage(msg) {
    if (!msg || !msg.jobId) return;
    const job = this.jobs.get(msg.jobId);
    if (!job) return;

    if (msg.kind === 'compile_progress') {
      job.compileByWorker.set(msg.workerIndex, {
        done: Number(msg.done || 0),
        total: Math.max(1, Number(msg.total || 1)),
      });
      return;
    }

    if (msg.kind === 'game_result') {
      this.recordGameResult(job, msg.archetypeId, msg.result);
      return;
    }

    if (msg.kind === 'batch_done') {
      for (const nm of msg.failedUserCards || []) {
        if (nm) job.failedDeckCards.add(nm);
      }
      job.workersRemaining.delete(msg.workerIndex);
      if (job.workersRemaining.size === 0) {
        if (job.phase !== 'cancelled') {
          job.phase = 'done';
        }
        job.finishedAt = Date.now();
        if (this.activeJobId === job.jobId) this.activeJobId = null;
        this.touchIdleTimer();
      }
      return;
    }

    if (msg.kind === 'batch_error') {
      job.workerErrors.push(String(msg.error || 'Worker batch error'));
      job.workersRemaining.delete(msg.workerIndex);
      if (job.workersRemaining.size === 0) {
        job.phase = job.completedGames > 0 ? 'done' : 'error';
        job.error = job.workerErrors.join('; ');
        job.finishedAt = Date.now();
        if (this.activeJobId === job.jobId) this.activeJobId = null;
        this.touchIdleTimer();
      }
    }
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.phase === 'done' || job.phase === 'cancelled' || job.phase === 'error') {
      return false;
    }
    job.phase = 'cancelled';
    job.finishedAt = Date.now();
    if (this.activeJobId === jobId) this.activeJobId = null;
    for (const slot of this.workers) {
      if (slot?.worker) {
        try {
          slot.worker.postMessage({ kind: 'cancel', jobId });
        } catch {
          // ignore
        }
      }
    }
    this.touchIdleTimer();
    return true;
  }

  getJobStatus(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;

    const now = job.finishedAt || Date.now();
    const elapsedMs = Math.max(0, now - job.startedAt);

    let compileDone = 0;
    let compileTotal = 0;
    for (const p of job.compileByWorker.values()) {
      compileDone += p.done;
      compileTotal += p.total;
    }

    let etaMs = null;
    if (job.phase === 'simulating' && job.completedGames > 0 && job.completedGames < job.totalGames) {
      const simElapsed = Math.max(100, Date.now() - (job.simStartedAt || job.startedAt));
      const msPerGame = simElapsed / job.completedGames;
      etaMs = Math.round(msPerGame * (job.totalGames - job.completedGames));
    }

    // Aggregate statistics
    let wins = 0;
    let losses = 0;
    let draws = 0;
    let turnCapDraws = 0;
    let totalTurns = 0;
    let winTurnsSum = 0;
    let lossTurnsSum = 0;
    let lifeOnWinSum = 0;
    let fastestWinTurn = null;
    let mulligansSum = 0;
    let playWins = 0;
    let playGames = 0;
    let drawWins = 0;
    let drawGames = 0;
    let commanderDamageWins = 0;

    const catAgg = new Map();
    for (const cat of GAUNTLET_CATEGORIES) {
      catAgg.set(cat.id, {
        id: cat.id,
        name: cat.name,
        description: cat.description,
        wins: 0,
        losses: 0,
        draws: 0,
        gamesCompleted: 0,
      });
    }

    const archetypes = job.selectedOrder.map((id) => {
      const s = job.archStats.get(id);
      wins += s.wins;
      losses += s.losses;
      draws += s.draws;
      turnCapDraws += s.turnCapDraws;
      totalTurns += s.totalTurns;
      winTurnsSum += s.winTurnsSum;
      lossTurnsSum += s.lossTurnsSum;
      lifeOnWinSum += s.lifeOnWinSum;
      mulligansSum += s.mulligansSum;
      playWins += s.playWins;
      playGames += s.playGames;
      drawWins += s.drawWins;
      drawGames += s.drawGames;
      commanderDamageWins += s.commanderDamageWins;
      if (s.fastestWinTurn != null && (fastestWinTurn == null || s.fastestWinTurn < fastestWinTurn)) {
        fastestWinTurn = s.fastestWinTurn;
      }

      const cat = catAgg.get(s.category);
      if (cat) {
        cat.wins += s.wins;
        cat.losses += s.losses;
        cat.draws += s.draws;
        cat.gamesCompleted += s.gamesCompleted;
      }

      const wr =
        s.gamesCompleted > 0
          ? Math.round(((s.wins + 0.5 * s.draws) / s.gamesCompleted) * 1000) / 10
          : 0;

      return {
        id: s.id,
        name: s.name,
        category: s.category,
        commander: s.commander,
        colorIdentity: s.colorIdentity,
        description: s.description,
        gamesTotal: s.gamesTotal,
        gamesCompleted: s.gamesCompleted,
        wins: s.wins,
        losses: s.losses,
        draws: s.draws,
        winRate: wr,
        avgTurn: s.gamesCompleted > 0 ? Math.round((s.totalTurns / s.gamesCompleted) * 10) / 10 : 0,
        avgWinTurn: s.wins > 0 ? Math.round((s.winTurnsSum / s.wins) * 10) / 10 : null,
        avgLossTurn: s.losses > 0 ? Math.round((s.lossTurnsSum / s.losses) * 10) / 10 : null,
        avgLifeOnWin: s.wins > 0 ? Math.round((s.lifeOnWinSum / s.wins) * 10) / 10 : null,
        playWins: s.playWins,
        playGames: s.playGames,
        drawWins: s.drawWins,
        drawGames: s.drawGames,
        commanderDamageWins: s.commanderDamageWins,
        millLosses: s.millLosses,
        turnCapDraws: s.turnCapDraws,
      };
    });

    const completed = job.completedGames;
    const rawWinRate = completed > 0 ? Math.round((wins / completed) * 1000) / 10 : 0;
    const effectiveWinRate =
      completed > 0 ? Math.round(((wins + 0.5 * draws) / completed) * 1000) / 10 : 0;
    const [ciLow, ciHigh] = wilsonInterval95(wins + 0.5 * draws, completed);

    const avgTurn = completed > 0 ? Math.round((totalTurns / completed) * 10) / 10 : 0;
    const avgWinTurn = wins > 0 ? Math.round((winTurnsSum / wins) * 10) / 10 : null;
    const avgLossTurn = losses > 0 ? Math.round((lossTurnsSum / losses) * 10) / 10 : null;
    const avgLifeOnWin = wins > 0 ? Math.round((lifeOnWinSum / wins) * 10) / 10 : null;
    const avgUserMulligans = completed > 0 ? Math.round((mulligansSum / completed) * 100) / 100 : 0;
    const playWinRate = playGames > 0 ? Math.round((playWins / playGames) * 1000) / 10 : null;
    const drawWinRate = drawGames > 0 ? Math.round((drawWins / drawGames) * 1000) / 10 : null;

    const { powerScore, estimatedBracket, estimatedTier } = computePowerRating({
      effectiveWinRate,
      avgWinTurn,
      avgLifeOnWin,
      completedGames: completed,
    });

    const categories = [...catAgg.values()]
      .filter((c) => c.gamesCompleted > 0 || archetypes.some((a) => a.category === c.id))
      .map((c) => ({
        ...c,
        winRate:
          c.gamesCompleted > 0
            ? Math.round(((c.wins + 0.5 * c.draws) / c.gamesCompleted) * 1000) / 10
            : 0,
      }));

    const completedArchs = archetypes.filter((a) => a.gamesCompleted > 0);
    const byBest = [...completedArchs].sort((a, b) => b.winRate - a.winRate || b.wins - a.wins);
    const byWorst = [...completedArchs].sort((a, b) => a.winRate - b.winRate || b.losses - a.losses);

    const toBrief = (a) => ({
      id: a.id,
      name: a.name,
      winRate: a.winRate,
      wins: a.wins,
      losses: a.losses,
      draws: a.draws,
    });

    return {
      ok: true,
      jobId: job.jobId,
      engineMode: job.engineMode || 'fast',
      phase: job.phase,
      workerCount: job.workerCount,
      compileDone,
      compileTotal,
      completedGames: completed,
      totalGames: job.totalGames,
      elapsedMs,
      etaMs,
      error: job.error,
      summary: {
        engineMode: job.engineMode || 'fast',
        deckName: job.deckName,
        commanderName: job.commanderName,
        gamesPerArchetype: job.gamesPerArchetype,
        totalGames: job.totalGames,
        completedGames: completed,
        wins,
        losses,
        draws,
        turnCapDraws,
        winRate: rawWinRate,
        effectiveWinRate,
        ciLow,
        ciHigh,
        powerScore,
        estimatedTier,
        estimatedBracket,
        avgTurn,
        avgWinTurn,
        avgLossTurn,
        fastestWinTurn,
        avgLifeOnWin,
        avgUserMulligans,
        playWinRate,
        playGames,
        drawWinRate,
        drawGames,
        commanderDamageWins,
        failedDeckCards: [...job.failedDeckCards],
        categories,
        archetypes,
        strengths: byBest.slice(0, 4).map(toBrief),
        weaknesses: byWorst.slice(0, 4).map(toBrief),
        completedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : undefined,
        elapsedMs,
      },
    };
  }
}
