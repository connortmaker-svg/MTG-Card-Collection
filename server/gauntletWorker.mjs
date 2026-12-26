// Dedicated Headless Commander Gauntlet Worker Thread.
// Runs Ironsmith WebAssembly 1v1 Commander battles at maximum CPU speed (0 ms AI delay,
// no Chronicle/Timeline/LiveStore overhead) while keeping its compiled card registry warm
// across archetypes and subsequent deck simulations.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { buildGauntletEngineDeck } from './gauntletDecks.mjs';

const arenaWebDir = String(workerData?.arenaWebDir || '');
const workerIndex = Number(workerData?.workerIndex) || 0;
const vendorDir = path.join(arenaWebDir, 'vendor', 'ironsmith');

process.on('unhandledRejection', (err) => {
  console.error(`[GauntletWorker #${workerIndex}] Unhandled rejection:`, err);
});

const engineMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'engine.js')).href);
const convertMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'convert.js')).href);
const stateMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'state.js')).href);
const botMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'bot.js')).href);

const { setEngineSource, loadIronsmith, Engine, IdMap, deckCard } = engineMod;
const { HANDLERS, boardSig } = convertMod;
const { StateBuilder } = stateMod;
const { botAnswer } = botMod;

const wasmPath = path.join(vendorDir, 'engine_bg.wasm');
const wasmGzPath = path.join(vendorDir, 'engine_bg.wasm.gz');
const wasmBytes = fs.existsSync(wasmPath)
  ? fs.readFileSync(wasmPath)
  : fs.existsSync(wasmGzPath)
    ? zlib.gunzipSync(fs.readFileSync(wasmGzPath))
    : null;

if (!wasmBytes) {
  throw new Error('Ironsmith WASM engine not found in arena/web/vendor/ironsmith.');
}

setEngineSource({
  module: pathToFileURL(path.join(vendorDir, 'ironsmith.js')).href,
  wasm: wasmBytes,
});

await loadIronsmith();

// Persistent warm Engine instance: keeps compiled card rules cached across matches (0ms recompile!)
let engine = await Engine.create();

const cancelledJobs = new Set();
const tick = () => new Promise((r) => setImmediate(r));

function fallbackOutput(prompt) {
  const t = prompt?.input?.type;
  if (t === 'payManaCost') return { type: 'payManaCost', output: { type: 'cancel' } };
  if (t === 'chooseBoardTargets' && prompt.input.cancellable) {
    return { type: 'chooseBoardTargets', output: { type: 'cancel' } };
  }
  if (t === 'chooseAction') return { type: 'chooseAction', output: { type: 'pass' } };
  if (t === 'chooseBlockers') {
    return { type: 'chooseBlockers', output: { type: 'declareBlockers', assignments: [] } };
  }
  if (t === 'chooseAttackers') {
    return {
      type: 'chooseAttackers',
      output: {
        type: 'declareAttackers',
        assignments: (prompt.input.attackers || [])
          .filter((a) => a.mustAttack && a.validTargetIds?.length)
          .map((a) => ({ attackerId: a.attackerId, targetId: a.validTargetIds[0] })),
      },
    };
  }
  if (t === 'chooseFromSelection') {
    const min = Number(prompt.input.minChoices ?? prompt.input.min ?? 0);
    const items = prompt.input.options || prompt.input.choices || [];
    const indices = [];
    for (let i = 0; i < Math.min(min, items.length); i++) indices.push(i);
    return { type: 'chooseFromSelection', output: { type: 'selectionDecision', chosenIndices: indices } };
  }
  if (t === 'chooseCards') {
    const min = Number(prompt.input.min ?? 0);
    const ids = (prompt.input.cards || prompt.input.validCardIds || [])
      .slice(0, min)
      .map((c) => (typeof c === 'string' ? c : c.id));
    return { type: 'chooseCards', output: { type: 'chooseCardsDecision', chosenCardIds: ids } };
  }
  if (t === 'chooseNumber') {
    const min = Number(prompt.input.min ?? 0);
    return { type: 'chooseNumber', output: { type: 'numberDecision', chosenNumber: min } };
  }
  return null;
}

function makeBotSeat(index, name) {
  return {
    index,
    engineIndex: index,
    kind: 'builtin_ai',
    name,
    ownStops: new Set(['main1', 'main2']),
    oppStops: new Set(['declare_blockers', 'end_step']),
    respondToOwnStack: false,
    autoPayMana: true,
    respondToOpponentTriggers: false,
    passUntilTurn: -1,
    passUntilMyTurn: false,
    passUntilTurnStarted: -1,
    pendingErrors: [],
    lastAutoPay: null,
    manualPayOnce: false,
    note() {},
  };
}

function extractCommanderDamageMax(playerObj) {
  const cd = playerObj?.commanderDamage;
  if (!cd || typeof cd !== 'object') return 0;
  let max = 0;
  for (const val of Object.values(cd)) {
    const n = typeof val === 'number' ? val : Number(val?.damage ?? val?.amount ?? 0);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

async function runSingleBattle(
  userDeckEngine,
  oppDeckEngine,
  { seed, userFirst, jobId, maxTurns = 30, maxSteps = 2000, maxGameMs = 32000 }
) {
  const startMs = Date.now();
  const userIdx = userFirst ? 0 : 1;
  const oppIdx = userFirst ? 1 : 0;

  const orderedDecks = userFirst
    ? [userDeckEngine, oppDeckEngine]
    : [oppDeckEngine, userDeckEngine];

  const seats = orderedDecks.map((d, i) => makeBotSeat(i, d.name));
  const ids = new IdMap();

  const cfg = {
    names: seats.map((s) => s.name),
    life: 40,
    seed,
    gameId: `gauntlet-${jobId}-${seed}`,
    commander: true,
    bots: [0, 1],
    // Skips Ironsmith's redundant per-priority mana-payability solver (~2.6x faster in headless sim!)
    humanPlayers: [true, true],
    decks: orderedDecks,
  };

  // CRITICAL: clear cached WASM views & history before starting each match on the warm engine!
  engine.changed();
  engine.history = [];
  engine.pregame = null;
  engine.start(cfg);
  engine.changed();

  const sb = new StateBuilder({
    ids,
    seats: orderedDecks.map((d) => ({
      label: d.name,
      deck: d.name,
      commanders: (d.commanders || []).map((c) => c.name),
    })),
    images: () => null,
    round: (t) => t,
    knockout: () => null,
    stats: () => ({}),
    commanders: () => [],
    cardRef: () => null,
  });

  let userMulligans = 0;
  const ctx = {
    ids,
    autoPassWhenNoActions: true,
    isTrigger: () => false,
    autoPass: () => {},
    noteActivation: () => {},
    expectAutoPay: () => {},
    note: () => {},
    noteMulligan: (seat, keep) => {
      if (!keep && seat?.engineIndex === userIdx) userMulligans++;
    },
  };

  let steps = 0;
  let lastSig = '';
  let repeats = 0;
  let payRun = 0;
  let lastPaySeat = null;
  let recentPayCancels = 0;
  let lastCancelTurn = -1;
  let turn = 1;
  let cancelled = false;
  let hitCap = false;

  while (steps < maxSteps) {
    if (steps % 40 === 0) {
      await tick();
      if (cancelledJobs.has(jobId)) {
        cancelled = true;
        break;
      }
      if (Date.now() - startMs > maxGameMs) {
        hitCap = true;
        break;
      }
    }

    const pend = engine.pending();
    if (!pend) break;

    const gv = pend.view?.state?.gameView;
    if (gv?.turn) turn = gv.turn;
    if (turn > maxTurns) {
      hitCap = true;
      break;
    }

    steps++;
    const seat = seats[pend.p];
    const ptype = pend.prompt.input.type;

    const before = engine.view(null);
    const sig = `${pend.p}|${ptype}|${boardSig(before)}`;
    repeats = sig === lastSig ? repeats + 1 : 0;
    lastSig = sig;

    if (repeats >= 10) {
      const fb = fallbackOutput(pend.prompt);
      if (fb) {
        engine.respond(pend.p, pend.prompt.promptId, fb);
        repeats = 0;
        continue;
      }
      // Unrecoverable stuck prompt loop (e.g. mandatory choice with no valid engine transition) -> pass/cap
      hitCap = true;
      break;
    }

    if (ptype !== 'payManaCost') seat.lastAutoPay = null;
    payRun = ptype === 'payManaCost' && lastPaySeat === seat ? payRun + 1 : 0;
    lastPaySeat = ptype === 'payManaCost' ? seat : null;
    if (payRun >= 12) {
      engine.respond(pend.p, pend.prompt.promptId, {
        type: 'payManaCost',
        output: { type: 'cancel' },
      });
      if (turn === lastCancelTurn) recentPayCancels++;
      else {
        lastCancelTurn = turn;
        recentPayCancels = 1;
      }
      payRun = 0;
      continue;
    }

    // If a seat keeps cancelling unpayable spells in the same turn, force a clean pass on chooseAction
    if (ptype === 'chooseAction' && turn === lastCancelTurn && recentPayCancels >= 3) {
      engine.respond(pend.p, pend.prompt.promptId, {
        type: 'chooseAction',
        output: { type: 'pass' },
      });
      recentPayCancels = 0;
      continue;
    }

    const handler = HANDLERS[ptype];
    if (!handler) {
      const fb = fallbackOutput(pend.prompt);
      if (fb) {
        engine.respond(pend.p, pend.prompt.promptId, fb);
        continue;
      }
      hitCap = true;
      break;
    }

    const output = await handler(ctx, seat, pend.prompt, pend.view, async (d) => {
      const st = sb.build(engine, seat.engineIndex);
      let a;
      try {
        a = botAnswer(d, st, seat, null);
      } catch {
        a = d.defaultAnswer;
      }
      if (d.validator && d.validator(a)) a = d.defaultAnswer;
      return a;
    });

    if (output == null) {
      engine.concede(pend.p);
      continue;
    }

    let r = engine.respond(pend.p, pend.prompt.promptId, output);
    if (r?.error && output.type === 'chooseAction' && (output.output?.until || output.output?.exhaustStack)) {
      r = engine.respond(pend.p, pend.prompt.promptId, {
        type: 'chooseAction',
        output: { type: 'pass' },
      });
    }
    if (r?.error) {
      if (output.type === 'payManaCost') seat.manualPayOnce = true;
      const fb = fallbackOutput(pend.prompt);
      if (fb && repeats >= 4) {
        engine.respond(pend.p, pend.prompt.promptId, fb);
      }
    } else {
      seat.manualPayOnce = false;
    }
  }

  if (cancelled) {
    return { cancelled: true };
  }

  const finalGv = engine.view(null)?.state?.gameView || {};
  const players = Array.isArray(finalGv.players) ? finalGv.players : [];
  const userP = players[userIdx] || {};
  const oppP = players[oppIdx] || {};
  const userLife = Number(userP.life ?? 0);
  const oppLife = Number(oppP.life ?? 0);
  const finalEngineTurn = Math.max(1, Number(finalGv.turn || turn || 1));
  // Ironsmith increments gv.turn on each player's turn; convert to standard Commander round number
  const finalRound = Math.max(1, Math.ceil(finalEngineTurn / 2));

  // Detect library counts for mill check
  const zones = Array.isArray(finalGv.zones) ? finalGv.zones : [];
  const userLib = zones.find((z) => z.zone === 'library' && z.ownerId === `player-${userIdx}`);
  const oppLib = zones.find((z) => z.zone === 'library' && z.ownerId === `player-${oppIdx}`);
  const userLibCount = Number(userLib?.count ?? userLib?.cards?.length ?? 50);
  const oppLibCount = Number(oppLib?.count ?? oppLib?.cards?.length ?? 50);

  const userCmdDmgTaken = extractCommanderDamageMax(userP);
  const oppCmdDmgTaken = extractCommanderDamageMax(oppP);

  let outcome = 'draw';
  let winMethod = 'turn_cap';

  if (!hitCap && steps < maxSteps && finalGv.gameOver) {
    const winnerId = finalGv.winnerId;
    if (winnerId === `player-${userIdx}`) {
      outcome = 'win';
      if (oppCmdDmgTaken >= 21) winMethod = 'commander_damage';
      else if (oppLibCount <= 0) winMethod = 'mill';
      else if (Number(oppP.counters?.poison || 0) >= 10) winMethod = 'poison';
      else if (oppLife <= 0) winMethod = 'life';
      else winMethod = 'special';
    } else if (winnerId === `player-${oppIdx}`) {
      outcome = 'loss';
      if (userCmdDmgTaken >= 21) winMethod = 'commander_damage';
      else if (userLibCount <= 0) winMethod = 'mill';
      else if (Number(userP.counters?.poison || 0) >= 10) winMethod = 'poison';
      else if (userLife <= 0) winMethod = 'life';
      else winMethod = 'special';
    } else {
      outcome = 'draw';
      winMethod = 'draw';
    }
  } else {
    // If a slow board stall hits the turn/time cap, adjudicate only if one side has a clear commanding lead
    const bfScore = (pid) => {
      const bf = zones.find((z) => z.zone === 'battlefield' && z.ownerId === pid);
      const hand = zones.find((z) => z.zone === 'hand' && z.ownerId === pid);
      let power = 0;
      let nonLands = 0;
      for (const c of bf?.cards || []) {
        const types = c.types || [];
        if (types.includes('Creature')) {
          power += Math.max(0, parseInt(String(c.power ?? '0'), 10) || 0);
        }
        if (!types.includes('Land')) nonLands++;
      }
      const handCount = Number(hand?.count ?? hand?.cards?.length ?? 0);
      return power * 1.8 + nonLands * 1.5 + handCount * 1.2;
    };
    const userScore = userLife + bfScore(`player-${userIdx}`);
    const oppScore = oppLife + bfScore(`player-${oppIdx}`);
    const diff = userScore - oppScore;
    if (diff >= 16) {
      outcome = 'win';
      winMethod = 'adjudicated_win';
    } else if (diff <= -16) {
      outcome = 'loss';
      winMethod = 'adjudicated_loss';
    } else {
      outcome = 'draw';
      winMethod = 'turn_cap';
    }
  }

  return {
    cancelled: false,
    outcome,
    winMethod,
    turns: finalRound,
    userLife,
    oppLife,
    userMulligans,
    userFirst,
    steps,
    durationMs: Date.now() - startMs,
  };
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.kind === 'cancel') {
    if (msg.jobId) cancelledJobs.add(msg.jobId);
    return;
  }

  if (msg.kind === 'run_batch') {
    const { jobId, userDeck, tasks } = msg;
    cancelledJobs.delete(jobId);

    try {
      const userDeckEngine = {
        name: userDeck.name || 'Your Deck',
        commanders: (userDeck.commandersData || []).map(deckCard),
        main: (userDeck.main || []).map(deckCard),
      };

      // Build opponent decks assigned to this worker
      const oppDecksById = new Map();
      const decksToRegister = [userDeckEngine];
      for (const task of tasks) {
        if (!oppDecksById.has(task.archetypeId)) {
          const raw = buildGauntletEngineDeck(task.archetypeId);
          const ed = {
            name: raw.name,
            commanders: raw.commandersData.map(deckCard),
            main: raw.main.map(deckCard),
          };
          oppDecksById.set(task.archetypeId, ed);
          decksToRegister.push(ed);
        }
      }

      // Compile any uncompiled cards in chunks (cached across runs!)
      const reg = await engine.registerInChunks(decksToRegister, tick, 8, (done, total) => {
        parentPort.postMessage({
          kind: 'compile_progress',
          jobId,
          workerIndex,
          done,
          total,
        });
      });

      const userCardNames = new Set([
        ...userDeckEngine.commanders.map((c) => c.name.toLowerCase()),
        ...userDeckEngine.main.map((c) => c.name.toLowerCase()),
      ]);
      const failedUserCards = (reg?.failed || [])
        .map((f) => String(f?.name || ''))
        .filter((nm) => nm && userCardNames.has(nm.toLowerCase()));

      // Filter out any uncompiled user cards so matches never throw "unknown card name"
      const failedSet = new Set(failedUserCards.map((n) => n.toLowerCase()));
      const playableUserDeck =
        failedSet.size > 0
          ? {
              ...userDeckEngine,
              commanders: userDeckEngine.commanders.filter((c) => !failedSet.has(c.name.toLowerCase())),
              main: userDeckEngine.main.filter((c) => !failedSet.has(c.name.toLowerCase())),
            }
          : userDeckEngine;

      for (const task of tasks) {
        if (cancelledJobs.has(jobId)) break;
        const oppDeckEngine = oppDecksById.get(task.archetypeId);
        for (const g of task.games) {
          if (cancelledJobs.has(jobId)) break;
          let result;
          try {
            result = await runSingleBattle(playableUserDeck, oppDeckEngine, {
              seed: g.seed,
              userFirst: g.userFirst,
              jobId,
            });
          } catch (err) {
            // If WASM state ever gets corrupted on an exotic card interaction, recreate fresh engine cleanly
            console.warn(`[GauntletWorker #${workerIndex}] Battle error vs ${task.archetypeId}:`, err?.message || err);
            try {
              engine.free();
            } catch {
              // ignore
            }
            engine = await Engine.create();
            await engine.registerInChunks(decksToRegister, tick, 12);
            result = {
              cancelled: false,
              outcome: 'draw',
              winMethod: 'error',
              turns: 1,
              userLife: 40,
              oppLife: 40,
              userMulligans: 0,
              userFirst: g.userFirst,
              steps: 0,
              durationMs: 0,
            };
          }

          if (result.cancelled) break;
          parentPort.postMessage({
            kind: 'game_result',
            jobId,
            workerIndex,
            archetypeId: task.archetypeId,
            gameIndex: g.gameIndex,
            result,
          });
        }
      }

      parentPort.postMessage({
        kind: 'batch_done',
        jobId,
        workerIndex,
        cancelled: cancelledJobs.has(jobId),
        failedUserCards,
      });
    } catch (err) {
      parentPort.postMessage({
        kind: 'batch_error',
        jobId,
        workerIndex,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      cancelledJobs.delete(jobId);
    }
  }
});

parentPort.postMessage({ kind: 'ready', workerIndex });
