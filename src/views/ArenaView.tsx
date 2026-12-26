import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Swords,
  Play,
  Plus,
  Trash2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Bot,
  User,
  Maximize2,
  Minimize2,
  Loader2,
  Terminal,
  ArrowLeft,
  Cpu,
} from 'lucide-react';
import { api } from '../api';
import type { CommanderDeck } from '../types';
import { getDeckKind } from '../utils/mtg';

interface ArenaViewProps {
  decks: CommanderDeck[];
  initialDeck?: CommanderDeck | null;
  onClearInitialDeck?: () => void;
}

type SeatSource = 'vault' | 'archidekt' | 'list';

interface SeatConfig {
  id: string;
  source: SeatSource;
  deckId: string;
  archidektUrl: string;
  deckListText: string;
  controller: 'human' | 'builtin_ai';
  name: string;
}

interface MissingCardsWarning {
  seat: number;
  deckName: string;
  missing: string[];
}

interface CompileProgress {
  phase: 'coin_toss' | 'wasm' | 'compiling' | 'starting' | 'ready' | 'error';
  done: number;
  total: number;
  message: string;
}

interface ActiveMatch {
  gameId: string;
  viewerPath: string;
  format: string;
  missingCardsBySeat: MissingCardsWarning[];
}

function buildDirectDeckPayload(deck: CommanderDeck) {
  const commanders = [];
  const main = [];
  for (const entry of deck.cards || []) {
    if (entry.isMaybeboard || !entry.card?.name) continue;
    const c = entry.card;
    const item = {
      name: c.name,
      quantity: Math.max(1, Number(entry.quantity) || 1),
      manaCost: c.manaCost || '',
      cmc: c.cmc ?? 0,
      typeLine: c.typeLine || '',
      oracleText: c.oracleText || '',
      colors: c.colors || [],
      colorIdentity: c.colorIdentity || [],
      power: c.power,
      toughness: c.toughness,
      loyalty: c.loyalty,
      setCode: c.setCode || '',
      collectorNumber: c.collectorNumber || '',
      layout: c.layout || 'normal',
      imageNormal: c.imageNormal || '',
      imageSmall: c.imageSmall || '',
      rarity: c.rarity || 'common',
      commanderLegal: c.commanderLegal || 'legal',
      faces: c.faces,
    };
    if (entry.isCommander) commanders.push(item);
    else main.push(item);
  }
  return { name: deck.name, commanders, main };
}

export const ArenaView: React.FC<ArenaViewProps> = ({
  decks,
  initialDeck,
  onClearInitialDeck,
}) => {
  const [statusLoading, setStatusLoading] = useState(true);
  const [engineReady, setEngineReady] = useState(false);
  const [engineVersion, setEngineVersion] = useState('1.0.4');
  const [format, setFormat] = useState<'auto' | 'commander' | 'constructed'>('auto');
  const [startingLife, setStartingLife] = useState<string>('');
  const [aiDelayMs, setAiDelayMs] = useState<number>(0);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeMatch, setActiveMatch] = useState<ActiveMatch | null>(null);
  const [compileProgress, setCompileProgress] = useState<CompileProgress | null>(null);
  const [tabletopReady, setTabletopReady] = useState(false);
  const [tabletopError, setTabletopError] = useState<string | null>(null);
  const [showTabletop, setShowTabletop] = useState(false);
  const [iframeMounted, setIframeMounted] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeReadyRef = useRef(false);
  const pendingLaunchRef = useRef<{ requestId: string; payload: unknown; dispatched: boolean } | null>(null);

  const playableDecks = useMemo(
    () => decks.filter((d) => (d.cards || []).some((c) => !c.isMaybeboard)),
    [decks]
  );

  const [seats, setSeats] = useState<SeatConfig[]>(() => {
    const firstId = initialDeck?.id || playableDecks[0]?.id || '';
    const secondId =
      playableDecks.find((d) => d.id !== firstId)?.id || firstId || '';
    return [
      {
        id: 'seat-0',
        source: firstId ? 'vault' : 'list',
        deckId: firstId,
        archidektUrl: '',
        deckListText: '',
        controller: 'human',
        name: 'You',
      },
      {
        id: 'seat-1',
        source: secondId ? 'vault' : 'list',
        deckId: secondId,
        archidektUrl: '',
        deckListText: '',
        controller: 'builtin_ai',
        name: 'Built-in AI',
      },
    ];
  });

  // Sync seat 1 when user clicks "Battle" from a specific deck
  useEffect(() => {
    if (!initialDeck) return;
    setSeats((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      next[0] = {
        ...next[0],
        source: 'vault',
        deckId: initialDeck.id,
      };
      if (next.length >= 2 && next[1].source === 'vault' && !next[1].deckId) {
        const alt = playableDecks.find((d) => d.id !== initialDeck.id) || initialDeck;
        next[1] = { ...next[1], deckId: alt.id };
      }
      return next;
    });
    setShowTabletop(false);
    setActiveMatch(null);
    setFullScreen(false);
    onClearInitialDeck?.();
  }, [initialDeck, playableDecks, onClearInitialDeck]);

  const checkStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const st = await api.getArenaStatus();
      setEngineReady(Boolean(st.ready));
      if (st.version) setEngineVersion(st.version);
    } catch {
      setEngineReady(false);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  const flushPendingLaunch = useCallback(() => {
    const pending = pendingLaunchRef.current;
    const win = iframeRef.current?.contentWindow;
    if (!pending || pending.dispatched || !win || !iframeReadyRef.current) return;
    pending.dispatched = true;
    win.postMessage(
      {
        type: 'mtg-collection:start-match',
        requestId: pending.requestId,
        payload: pending.payload,
      },
      window.location.origin
    );
  }, []);

  // Listen for ready / match-started / live-status / match-error events from the embedded /arena/ iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'mtg-arena:ready') {
        iframeReadyRef.current = true;
        flushPendingLaunch();
      } else if (msg.type === 'mtg-arena:match-started') {
        if (pendingLaunchRef.current && msg.requestId !== pendingLaunchRef.current.requestId) {
          return;
        }
        pendingLaunchRef.current = null;
        setStarting(false);
        setError(null);
        setActiveMatch({
          gameId: String(msg.gameId || ''),
          viewerPath: String(msg.viewerPath || '/arena/'),
          format: String(msg.format || 'commander'),
          missingCardsBySeat: Array.isArray(msg.missingCardsBySeat) ? msg.missingCardsBySeat : [],
        });
      } else if (msg.type === 'mtg-arena:live-status') {
        if (msg.compileProgress) {
          setCompileProgress(msg.compileProgress as CompileProgress);
        }
        if (msg.status === 'error' && msg.error) {
          setTabletopError(String(msg.error));
          setStarting(false);
          return;
        }
        if (msg.hasState || msg.hasDecision || msg.status === 'lobby' || msg.status === 'finished') {
          setTabletopReady(true);
          setStarting(false);
        } else if (
          msg.compileProgress &&
          ['wasm', 'compiling', 'starting'].includes(String(msg.compileProgress.phase))
        ) {
          // After coin toss finishes, show compilation progress bar until the board is dealt
          setTabletopReady(false);
        }
      } else if (msg.type === 'mtg-arena:match-error') {
        if (pendingLaunchRef.current && msg.requestId !== pendingLaunchRef.current.requestId) {
          return;
        }
        pendingLaunchRef.current = null;
        setStarting(false);
        setShowTabletop(false);
        setError(String(msg.error || 'Could not start Battle Arena match.'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [flushPendingLaunch]);

  // Allow Esc key to exit full-screen tabletop
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreen]);

  const updateSeat = (idx: number, patch: Partial<SeatConfig>) => {
    setSeats((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const addSeat = () => {
    if (seats.length >= 4) return;
    const usedIds = new Set(seats.map((s) => s.deckId));
    const nextDeck = playableDecks.find((d) => !usedIds.has(d.id)) || playableDecks[0];
    setSeats((prev) => [
      ...prev,
      {
        id: `seat-${Date.now()}`,
        source: nextDeck ? 'vault' : 'list',
        deckId: nextDeck?.id || '',
        archidektUrl: '',
        deckListText: '',
        controller: 'builtin_ai',
        name: `Built-in AI ${prev.length}`,
      },
    ]);
  };

  const removeSeat = (idx: number) => {
    if (seats.length <= 2) return;
    setSeats((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleStartMatch = () => {
    setError(null);
    const builtSeats: Record<string, unknown>[] = [];
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      const base: Record<string, unknown> = {
        controller: s.controller,
        ...(s.name.trim() ? { name: s.name.trim() } : {}),
      };
      if (s.source === 'vault') {
        const deck = playableDecks.find((d) => d.id === s.deckId);
        if (!deck) {
          setError(`Seat ${i + 1}: pick one of your Vault decks (or switch to Paste List / Archidekt).`);
          return;
        }
        const direct = buildDirectDeckPayload(deck);
        if (direct.commanders.length === 0 && direct.main.length === 0) {
          setError(`Seat ${i + 1}: "${deck.name}" has no cards.`);
          return;
        }
        base.deck = direct;
      } else if (s.source === 'archidekt') {
        const url = s.archidektUrl.trim();
        if (!url) {
          setError(`Seat ${i + 1}: paste a public Archidekt deck URL.`);
          return;
        }
        base.deck_url = url;
      } else {
        const list = s.deckListText.trim();
        if (!list) {
          setError(`Seat ${i + 1}: paste a deck list (e.g. "1 Sol Ring").`);
          return;
        }
        base.deck_url = list.startsWith('list:') ? list : `list:${list}`;
      }
      builtSeats.push(base);
    }

    const lifeNum = startingLife.trim() ? parseInt(startingLife.trim(), 10) : undefined;
    const payload = {
      seats: builtSeats,
      format,
      decision_timeout_s: 0,
      agents_choose_names: false,
      ai_delay_ms: aiDelayMs,
      ...(lifeNum && Number.isFinite(lifeNum) && lifeNum > 0 ? { starting_life: lifeNum } : {}),
    };

    const requestId = `match-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    pendingLaunchRef.current = { requestId, payload, dispatched: false };
    setStarting(true);
    setActiveMatch(null);
    setCompileProgress({ phase: 'wasm', done: 0, total: 0, message: 'Initializing Battle Arena...' });
    setTabletopReady(false);
    setTabletopError(null);
    setIframeMounted(true);
    setShowTabletop(true);

    if (iframeReadyRef.current) {
      flushPendingLaunch();
    }
  };

  const handleBackToSetup = () => {
    // Gracefully close the active game while keeping the Web Worker + compiled card registry warm for instant rematches!
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'mtg-collection:close-active' },
        window.location.origin
      );
    } catch {
      // ignore if iframe not mounted
    }
    setFullScreen(false);
    setShowTabletop(false);
    setIframeMounted(false);
    iframeReadyRef.current = false;
    setStarting(false);
    setActiveMatch(null);
    setCompileProgress(null);
    setTabletopReady(false);
    setTabletopError(null);
    pendingLaunchRef.current = null;
  };

  // Keep the Arena iframe mounted once started so the on-device WebAssembly compiled card cache stays warm across matches!
  return (
    <div className="space-y-5">
      {/* LIVE TABLETOP VIEW (visible when a match is active; kept mounted hidden during setup so WASM stays warm) */}
      {iframeMounted && (
        <div
          className={
            !showTabletop
              ? 'hidden'
              : fullScreen
                ? 'fixed inset-0 z-50 bg-[#120b05] p-2 sm:p-3 flex flex-col gap-2'
                : 'space-y-3'
          }
        >
          <div className="arena-panel-gold px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <Swords className="w-5 h-5 text-[#7a5414] shrink-0" />
              <div className="min-w-0">
                <div className="font-arena text-sm font-black text-[#2a1606] tracking-wider flex items-center gap-2 flex-wrap">
                  <span>
                    {activeMatch
                      ? `LIVE BATTLE ARENA — ${activeMatch.format.toUpperCase()}`
                      : starting
                        ? 'STARTING MATCH ON SERVER...'
                        : 'BATTLE ARENA'}
                  </span>
                  {activeMatch && (
                    <span className="text-[11px] font-mono-num px-2 py-0.5 rounded bg-[#2f6e3a]/15 text-[#1f5228] border border-[#2f6e3a]/40">
                      Game {activeMatch.gameId}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#5a4325]">
                  Running on your Vault Server — zero browser WASM download, warm compiled cards stay cached across matches &amp; devices.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleBackToSetup}
                className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                NEW MATCH SETUP
              </button>
              <button
                type="button"
                onClick={() => setFullScreen((v) => !v)}
                className="arena-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                {fullScreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    EXIT FULL SCREEN
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    FULL SCREEN
                  </>
                )}
              </button>
            </div>
          </div>

          {activeMatch && activeMatch.missingCardsBySeat.length > 0 && (
            <div className="px-4 py-2 rounded-[3px] bg-[#fff3d1] border border-[#b8861d] text-xs text-[#5a3b08] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#a16207]" />
              <div>
                <strong>Note:</strong> Some cards couldn&apos;t be loaded and were skipped:{' '}
                {activeMatch.missingCardsBySeat
                  .map((m) => `${m.deckName} (${m.missing.slice(0, 4).join(', ')}${m.missing.length > 4 ? ` +${m.missing.length - 4} more` : ''})`)
                  .join(' • ')}
              </div>
            </div>
          )}

          <div
            className={`relative rounded-[4px] overflow-hidden border-2 border-[#6e5018] shadow-[0_14px_38px_rgba(0,0,0,0.75)] bg-[#140c06] ${
              fullScreen ? 'flex-1 min-h-0' : ''
            }`}
          >
            {tabletopError ? (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#140c06]/92 backdrop-blur-[2px] p-6">
                <div className="arena-panel-gold max-w-lg w-full p-6 text-center space-y-3 shadow-2xl border-2 border-[#9e2a1e]">
                  <AlertTriangle className="w-8 h-8 text-[#9e2a1e] mx-auto" />
                  <h2 className="font-arena text-base font-black text-[#7a1d14] tracking-wider">
                    BATTLE ARENA ENGINE ERROR
                  </h2>
                  <p className="text-xs text-[#5a4325] leading-relaxed break-words">
                    {tabletopError}
                  </p>
                  <button
                    type="button"
                    onClick={handleBackToSetup}
                    className="arena-btn-primary px-4 py-2 text-xs cursor-pointer"
                  >
                    BACK TO MATCH SETUP
                  </button>
                </div>
              </div>
            ) : (starting || !tabletopReady) && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#140c06]/88 backdrop-blur-[2px] p-6">
                <div className="arena-panel-gold max-w-md w-full p-6 text-center space-y-3.5 shadow-2xl">
                  <Loader2 className="w-8 h-8 animate-spin text-[#7a5414] mx-auto" />
                  <h2 className="font-arena text-base font-black text-[#2a1606] tracking-wider">
                    {compileProgress?.phase === 'compiling'
                      ? 'COMPILING CARD RULES ON SERVER'
                      : compileProgress?.phase === 'starting'
                        ? 'DEALING OPENING HANDS...'
                        : 'CONNECTING TO SERVER ARENA ENGINE'}
                  </h2>
                  <p className="text-xs font-semibold text-[#4a2c0c]">
                    {compileProgress?.message || 'Starting server rules engine...'}
                  </p>
                  {compileProgress && compileProgress.total > 0 && compileProgress.phase === 'compiling' && (
                    <div className="space-y-1">
                      <div className="w-full h-2.5 rounded-full bg-[#d8c494] border border-[#8a682a] overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#7a5414] via-[#c9a24a] to-[#2f6e3a] transition-all duration-300"
                          style={{
                            width: `${Math.min(100, Math.round((compileProgress.done / compileProgress.total) * 100))}%`,
                          }}
                        />
                      </div>
                      <div className="text-[11px] font-mono-num text-[#5a4325]">
                        {Math.min(100, Math.round((compileProgress.done / compileProgress.total) * 100))}% ({compileProgress.done} / {compileProgress.total} unique cards)
                      </div>
                    </div>
                  )}
                  <p className="text-[11px] text-[#5a4325] leading-relaxed">
                    Running on your server CPU (zero browser WASM download) — cards stay cached in server memory so rematches &amp; phone games start fast!
                  </p>
                </div>
              </div>
            )}

            <iframe
              ref={iframeRef}
              title="MTG Battle Arena Tabletop"
              src="/arena/"
              onLoad={() => {
                try {
                  iframeRef.current?.contentWindow?.postMessage(
                    { type: 'mtg-collection:ping' },
                    window.location.origin
                  );
                } catch {
                  // ignore cross-frame init race
                }
              }}
              className={
                fullScreen
                  ? 'w-full h-full border-0 bg-[#140c06]'
                  : 'w-full h-[calc(100dvh-205px)] min-h-[580px] border-0 bg-[#140c06]'
              }
            />
          </div>
        </div>
      )}

      {/* MATCH SETUP LOBBY VIEW */}
      <div className={showTabletop ? 'hidden' : 'space-y-5'}>
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Swords className="w-6 h-6 text-[#c9a24a]" />
            VIRTUAL BATTLE ARENA
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            Pit your Physical, What-If, Sandbox &amp; Friends&apos; decks against each other or Built-in AI — running on your Vault Server so phones &amp; browsers download 0 MB of WASM.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-3 py-1.5 rounded-[3px] text-xs font-arena font-bold flex items-center gap-1.5 border ${
              engineReady
                ? 'bg-[#1a3320] text-[#b4f2be] border-[#4f9a5d]'
                : 'bg-[#3b1b15] text-[#f5b4a7] border-[#a94432]'
            }`}
          >
            {statusLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : engineReady ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5" />
            )}
            {statusLoading
              ? 'Checking WASM Engine...'
              : engineReady
                ? `Ironsmith WASM v${engineVersion} Ready`
                : 'WASM Engine Not Installed'}
          </span>

          <button
            type="button"
            onClick={checkStatus}
            title="Refresh Engine Status"
            className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
            REFRESH
          </button>
        </div>
      </div>

      {/* Setup Banner if WASM isn't downloaded yet */}
      {!statusLoading && !engineReady ? (
        <div className="arena-panel-gold p-6 space-y-4">
          <div className="flex items-start gap-3">
            <Terminal className="w-6 h-6 text-[#9e2a1e] shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h2 className="font-arena text-base font-black text-[#2a1606]">
                One-Time WebAssembly Engine Download Required
              </h2>
              <p className="text-sm text-[#5a4325]">
                Run the one-time setup command on your machine/server to download the pinned <strong>Ironsmith WebAssembly</strong> rules engine (~25 MB, never auto-updates, zero Java or sidecar daemon needed):
              </p>
            </div>
          </div>
          <div className="bg-[#1c1209] text-[#f3dc8f] font-mono text-xs p-3.5 rounded border border-[#6e5018] space-y-1.5 overflow-x-auto">
            <div className="text-[#a9874f]"># Linux, macOS, or Windows (one-time download):</div>
            <div>npm run arena:setup</div>
          </div>
          <p className="text-xs text-[#5a4325]">
            Once setup completes, click <strong>REFRESH</strong> above — no server restart is even required.
          </p>
        </div>
      ) : (
        <div className="arena-panel-gold p-5 sm:p-6 space-y-5">
          {/* Status bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#a9874f]/60">
            <div className="flex items-center gap-2 text-xs text-[#5a4325]">
              <Cpu className="w-4 h-4 text-[#2f6e3a]" />
              <span>
                Browser WebAssembly rules engine ready — select 2 to 4 seats below (Human or Built-in AI) and launch a live match!
              </span>
            </div>
            {seats.length < 4 && (
              <button
                type="button"
                onClick={addSeat}
                className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                ADD PLAYER (UP TO 4)
              </button>
            )}
          </div>

          {/* Seat Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {seats.map((seat, idx) => (
              <div
                key={seat.id}
                className="parch-inset p-4 space-y-3 border border-[#a9874f]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="plaque-gilt px-2 py-0.5 text-[11px] font-arena font-bold">
                      SEAT {idx + 1}
                    </span>
                    <input
                      type="text"
                      value={seat.name}
                      onChange={(e) => updateSeat(idx, { name: e.target.value })}
                      placeholder={`Player ${idx + 1}`}
                      className="parch-input px-2 py-1 text-xs font-semibold w-40"
                    />
                  </div>
                  {seats.length > 2 && (
                    <button
                      type="button"
                      onClick={() => removeSeat(idx)}
                      title="Remove Seat"
                      className="p-1 text-[#752718] hover:bg-[#f8d7d0] rounded cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* Controller: Human vs Built-in AI */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      updateSeat(idx, {
                        controller: 'human',
                        name: seat.name.startsWith('Built-in AI') ? `Human ${idx + 1}` : seat.name,
                      })
                    }
                    className={`px-3 py-2 rounded-[3px] text-xs font-arena font-bold flex items-center justify-center gap-1.5 border cursor-pointer transition-colors ${
                      seat.controller === 'human'
                        ? 'bg-[#2f6e3a] text-white border-[#9fe0a8] shadow'
                        : 'bg-[#f6ebd0] text-[#5a4325] border-[#a9874f] hover:bg-[#efe0bb]'
                    }`}
                  >
                    <User className="w-3.5 h-3.5" />
                    Human
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateSeat(idx, {
                        controller: 'builtin_ai',
                        name:
                          seat.name === 'You' || seat.name.startsWith('Human')
                            ? `Built-in AI ${idx + 1}`
                            : seat.name,
                      })
                    }
                    className={`px-3 py-2 rounded-[3px] text-xs font-arena font-bold flex items-center justify-center gap-1.5 border cursor-pointer transition-colors ${
                      seat.controller === 'builtin_ai'
                        ? 'bg-[#2b5276] text-white border-[#9cc7ea] shadow'
                        : 'bg-[#f6ebd0] text-[#5a4325] border-[#a9874f] hover:bg-[#efe0bb]'
                    }`}
                  >
                    <Bot className="w-3.5 h-3.5" />
                    Built-in AI
                  </button>
                </div>

                {/* Deck Source Picker */}
                <div className="space-y-2">
                  <select
                    value={seat.source}
                    onChange={(e) => {
                      const nextSource = e.target.value as SeatSource;
                      updateSeat(idx, {
                        source: nextSource,
                        deckId:
                          nextSource === 'vault' && !seat.deckId
                            ? playableDecks[0]?.id || ''
                            : seat.deckId,
                      });
                    }}
                    className="parch-input w-full px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <option value="vault" disabled={playableDecks.length === 0}>
                      My Vault Deck ({playableDecks.length} available)
                    </option>
                    <option value="archidekt">Archidekt Public Deck Link</option>
                    <option value="list">Paste Deck List</option>
                  </select>

                  {seat.source === 'vault' && (
                    <select
                      value={seat.deckId}
                      onChange={(e) => updateSeat(idx, { deckId: e.target.value })}
                      className="parch-input w-full px-2.5 py-2 text-xs"
                    >
                      {playableDecks.length === 0 && (
                        <option value="">No decks in vault yet</option>
                      )}
                      {playableDecks.map((d) => {
                        const kind = getDeckKind(d);
                        const cardCount = d.cards
                          .filter((c) => !c.isMaybeboard)
                          .reduce((s, c) => s + (c.quantity || 1), 0);
                        const kindLabel =
                          kind === 'whatif'
                            ? 'What-If'
                            : kind === 'sandbox'
                              ? 'Sandbox'
                              : kind === 'friend'
                                ? d.ownerName
                                  ? `Friend · ${d.ownerName}`
                                  : 'Friend'
                                : 'Physical';
                        return (
                          <option key={d.id} value={d.id}>
                            [{kindLabel}] {d.name} ({cardCount} cards)
                          </option>
                        );
                      })}
                    </select>
                  )}

                  {seat.source === 'archidekt' && (
                    <input
                      type="url"
                      value={seat.archidektUrl}
                      onChange={(e) => updateSeat(idx, { archidektUrl: e.target.value })}
                      placeholder="https://archidekt.com/decks/..."
                      className="parch-input w-full px-2.5 py-2 text-xs"
                    />
                  )}

                  {seat.source === 'list' && (
                    <textarea
                      rows={4}
                      value={seat.deckListText}
                      onChange={(e) => updateSeat(idx, { deckListText: e.target.value })}
                      placeholder={'Commander\n1 Atraxa, Praetors\' Voice\n\nDeck\n1 Sol Ring\n...'}
                      className="parch-input w-full px-2.5 py-2 text-xs font-mono"
                    />
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Game Rules & Built-in AI Speed */}
          <div className="parch-inset p-3.5 border border-[#a9874f] grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] mb-1">
                FORMAT
              </label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'auto' | 'commander' | 'constructed')}
                className="parch-input w-full px-2.5 py-1.5 text-xs"
              >
                <option value="auto">Auto (Commander if decks have commanders)</option>
                <option value="commander">Commander (40 life)</option>
                <option value="constructed">Constructed (20 life)</option>
              </select>
            </div>

            <div>
              <label className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] mb-1">
                BUILT-IN AI SPEED
              </label>
              <select
                value={aiDelayMs}
                onChange={(e) => setAiDelayMs(Number(e.target.value))}
                className="parch-input w-full px-2.5 py-1.5 text-xs"
              >
                <option value={0}>Instant (Full Speed — 0ms · Recommended)</option>
                <option value={30}>Turbo (0.03s / move)</option>
                <option value={120}>Fast (0.12s / move)</option>
                <option value={400}>Normal (0.4s / move)</option>
                <option value={900}>Relaxed (0.9s / move)</option>
              </select>
            </div>

            <div>
              <label className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] mb-1">
                STARTING LIFE (OPTIONAL)
              </label>
              <input
                type="number"
                min={1}
                placeholder="Default (40 EDH / 20 1v1)"
                value={startingLife}
                onChange={(e) => setStartingLife(e.target.value)}
                className="parch-input w-full px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-[3px] bg-[#f8d7d0] border border-[#9e2a1e] text-xs text-[#7a1d14] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Launch Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-[#5a4325]">
              Tip: Set both seats to <strong>Built-in AI</strong> to watch your decks duel automatically, or pick <strong>Human</strong> to pilot your deck yourself.
            </p>
            <button
              type="button"
              onClick={handleStartMatch}
              disabled={!engineReady || starting}
              className="arena-btn-primary px-6 py-2.5 text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {starting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-current" />
              )}
              {starting ? 'STARTING MATCH...' : 'START VIRTUAL BATTLE'}
            </button>
          </div>
        </div>
      )}
      </div>
    </div>
  );
};
