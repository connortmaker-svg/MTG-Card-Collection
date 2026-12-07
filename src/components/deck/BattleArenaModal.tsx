import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  X,
  Swords,
  Plus,
  Trash2,
  Loader2,
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  User,
  Bot,
  ArrowLeft,
  CheckCircle2,
  Play,
} from 'lucide-react';
import { api } from '../../api';
import type { CommanderDeck } from '../../types';
import { getDeckKind } from '../../utils/mtg';

interface BattleArenaModalProps {
  open: boolean;
  decks: CommanderDeck[];
  initialDeck?: CommanderDeck | null;
  onClose: () => void;
}

interface SeatDraft {
  uid: string;
  source: 'vault' | 'precon' | 'random';
  deckId: string;
  preconId: string;
  controller: 'human' | 'forge_ai';
  name: string;
}

interface ActiveMatch {
  gameId: string;
  viewerPath: string;
  missingCardsBySeat: { seat: number; deckName: string; missing: string[] }[];
}

export const BattleArenaModal: React.FC<BattleArenaModalProps> = ({
  open,
  decks,
  initialDeck = null,
  onClose,
}) => {
  const [statusLoading, setStatusLoading] = useState(false);
  const [arenaOnline, setArenaOnline] = useState<boolean | null>(null);
  const [activeGamesCount, setActiveGamesCount] = useState(0);
  const [precons, setPrecons] = useState<{ id: string; name: string; group: string }[]>([]);
  const [preconFilter, setPreconFilter] = useState('');

  const [seats, setSeats] = useState<SeatDraft[]>([]);
  const [format, setFormat] = useState<'auto' | 'commander' | 'constructed'>('auto');
  const [startingLife, setStartingLife] = useState<string>('');
  const [forgeAiDelayMs, setForgeAiDelayMs] = useState<number>(1500);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeMatch, setActiveMatch] = useState<ActiveMatch | null>(null);
  const [showMissingWarning, setShowMissingWarning] = useState(true);

  const playableDecks = useMemo(
    () => decks.filter((d) => (d.cards || []).some((c) => !c.isMaybeboard)),
    [decks]
  );

  const physicalDecks = useMemo(
    () => playableDecks.filter((d) => getDeckKind(d) === 'collection'),
    [playableDecks]
  );

  const whatIfDecks = useMemo(
    () => playableDecks.filter((d) => getDeckKind(d) === 'sandbox'),
    [playableDecks]
  );

  const checkStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const st = await api.getArenaStatus();
      setArenaOnline(st.online);
      setActiveGamesCount(st.games || 0);
      if (st.online) {
        api
          .getArenaPrecons()
          .then((res) => {
            if (res.ok) setPrecons(res.decks || []);
          })
          .catch(() => {});
      }
    } catch {
      setArenaOnline(false);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  // Initialize default 2-seat matchup whenever modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    setActiveMatch(null);
    setShowMissingWarning(true);
    void checkStatus();

    const firstDeck =
      (initialDeck && playableDecks.find((d) => d.id === initialDeck.id)) || playableDecks[0] || null;
    const secondDeck =
      playableDecks.find((d) => d.id !== firstDeck?.id) || firstDeck || null;

    setSeats([
      {
        uid: 'seat-0',
        source: firstDeck ? 'vault' : 'random',
        deckId: firstDeck?.id || '',
        preconId: '',
        controller: 'human',
        name: 'You',
      },
      {
        uid: 'seat-1',
        source: secondDeck ? 'vault' : 'random',
        deckId: secondDeck?.id || '',
        preconId: '',
        controller: 'forge_ai',
        name: 'Forge AI',
      },
    ]);
  }, [open, initialDeck?.id, checkStatus]);

  const filteredPrecons = useMemo(() => {
    const q = preconFilter.trim().toLowerCase();
    const list = precons.filter((p) => p.group === 'Commander precons' || p.id.startsWith('precon:'));
    if (!q) return list.slice(0, 120);
    return list.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 120);
  }, [precons, preconFilter]);

  const updateSeat = (uid: string, patch: Partial<SeatDraft>) => {
    setSeats((prev) => prev.map((s) => (s.uid === uid ? { ...s, ...patch } : s)));
  };

  const addSeat = () => {
    if (seats.length >= 4) return;
    const fallbackDeck = playableDecks[seats.length % Math.max(1, playableDecks.length)];
    setSeats((prev) => [
      ...prev,
      {
        uid: `seat-${Date.now()}-${prev.length}`,
        source: fallbackDeck ? 'vault' : 'random',
        deckId: fallbackDeck?.id || '',
        preconId: filteredPrecons[0]?.id || '',
        controller: 'forge_ai',
        name: `Forge AI ${prev.length}`,
      },
    ]);
  };

  const removeSeat = (uid: string) => {
    if (seats.length <= 2) return;
    setSeats((prev) => prev.filter((s) => s.uid !== uid));
  };

  const handleStartMatch = async () => {
    setError(null);
    setStarting(true);
    try {
      const payloadSeats = seats.map((s) => ({
        source: s.source,
        ...(s.source === 'vault' ? { deckId: s.deckId } : {}),
        ...(s.source === 'precon' ? { preconId: s.preconId } : {}),
        controller: s.controller,
        ...(s.name.trim() ? { name: s.name.trim() } : {}),
      }));
      const lifeNum = Number(startingLife);
      const res = await api.startArenaMatch({
        seats: payloadSeats,
        format,
        forgeAiDelayMs,
        ...(Number.isFinite(lifeNum) && lifeNum > 0 ? { startingLife: Math.floor(lifeNum) } : {}),
      });
      setActiveMatch({
        gameId: res.gameId,
        viewerPath: res.viewerPath,
        missingCardsBySeat: res.missingCardsBySeat || [],
      });
      setShowMissingWarning(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start virtual battle.');
    } finally {
      setStarting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-3 bg-black/85 backdrop-blur-sm">
      <div
        className={`arena-panel-gold w-full flex flex-col rounded-none sm:rounded-xl overflow-hidden ${
          activeMatch
            ? 'h-[100dvh] sm:h-[96dvh] max-w-[1680px]'
            : 'max-w-4xl h-[100dvh] sm:h-auto sm:max-h-[92dvh]'
        }`}
      >
        {/* Header */}
        <div className="px-4 py-2.5 wood-bar pt-safe flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Swords className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
              {activeMatch ? `VIRTUAL BATTLE — ${activeMatch.gameId.toUpperCase()}` : 'VIRTUAL BATTLE ARENA (FORGE AI & HUMAN)'}
            </h2>
            {!activeMatch && arenaOnline !== null && (
              <span
                className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold uppercase border shrink-0 ${
                  arenaOnline
                    ? 'bg-[#2f6e3a] text-white border-[#9fe0a8]'
                    : 'bg-[#752718] text-[#fff2eb] border-[#d9957d]'
                }`}
              >
                {arenaOnline ? `Forge Online${activeGamesCount > 0 ? ` (${activeGamesCount})` : ''}` : 'Engine Offline'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {activeMatch && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveMatch(null)}
                  className="arena-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  New Match
                </button>
                <a
                  href={activeMatch.viewerPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="arena-btn-cyan px-2.5 py-1 text-[11px] flex items-center gap-1"
                  title="Open tabletop in its own full-screen browser tab"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Full Tab
                </a>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Close Battle Arena"
              className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* LIVE MATCH EMBEDDED TABLETOP */}
        {activeMatch ? (
          <div className="flex-1 flex flex-col min-h-0 bg-[#140c06]">
            {showMissingWarning && activeMatch.missingCardsBySeat.length > 0 && (
              <div className="px-4 py-2 bg-[#752718] border-b border-[#c9a24a] text-xs text-[#fff4d6] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-[#f3dc8f] shrink-0" />
                  <span className="truncate">
                    Some newer cards aren&apos;t in pinned Forge 2.0.16 and were skipped:{' '}
                    {activeMatch.missingCardsBySeat
                      .map((m) => `${m.deckName} (${m.missing.slice(0, 4).join(', ')}${m.missing.length > 4 ? '…' : ''})`)
                      .join(' • ')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMissingWarning(false)}
                  className="text-[11px] font-bold text-[#f3dc8f] hover:underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
            <iframe
              src={activeMatch.viewerPath}
              title="MTG Virtual Battle Arena"
              className="w-full flex-1 border-0 bg-[#140c06]"
            />
          </div>
        ) : (
          /* MATCH SETUP LOBBY */
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            {/* Engine Status Banner */}
            {arenaOnline === false && (
              <div className="rounded-[4px] bg-[#f8e6c8] border-2 border-[#b07d2b] p-3.5 space-y-2 text-xs text-[#4a2c0c]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-arena font-bold uppercase text-[#7a1b12] flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    Forge Battle Engine Sidecar Is Not Running
                  </span>
                  <button
                    type="button"
                    onClick={() => void checkStatus()}
                    disabled={statusLoading}
                    className="arena-btn-secondary px-2.5 py-1 text-[10px] flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${statusLoading ? 'animate-spin' : ''}`} />
                    Recheck
                  </button>
                </div>
                <p>
                  Start the local Forge sidecar (pinned to Forge 2.0.16 — never auto-updates) to fight your Physical &amp; What-If decks:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-num text-[11px]">
                  <div className="bg-[#1f130a] text-[#f3dc8f] rounded-[3px] px-2.5 py-2 border border-[#6e5018]">
                    <div className="text-[9px] uppercase text-[#c9a24a] mb-0.5">Linux / Nginx Server</div>
                    <div>bash arena/scripts/setup.sh <span className="text-[#a9874f]">(first time)</span></div>
                    <div>pm2 start arena/scripts/run.sh --name mtg-arena</div>
                  </div>
                  <div className="bg-[#1f130a] text-[#f3dc8f] rounded-[3px] px-2.5 py-2 border border-[#6e5018]">
                    <div className="text-[9px] uppercase text-[#c9a24a] mb-0.5">Windows Local</div>
                    <div>npm run arena:start</div>
                  </div>
                </div>
              </div>
            )}

            {arenaOnline === true && (
              <div className="rounded-[3px] bg-[#dff2e1] border border-[#2f6e3a] px-3 py-2 text-xs text-[#1d4a25] flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Forge Rules Engine Ready — pit your Physical &amp; What-If decks against Forge AI or play Human vs. Forge AI!
                </span>
                <a
                  href="/arena/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-bold text-[#1d3c5c] hover:underline flex items-center gap-1"
                >
                  Open Past Games / Lobby
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}

            {/* Seats List */}
            <div className="parch-inset p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-2">
                <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                  MATCH SEATS ({seats.length} / 4 PLAYERS)
                </span>
                {seats.length < 4 && (
                  <button
                    type="button"
                    onClick={addSeat}
                    className="arena-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Seat (Pod)
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {seats.map((seat, idx) => (
                  <div
                    key={seat.uid}
                    className="rounded-[4px] bg-[#fbf3dc] border border-[#a9874f] p-3 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#2a1c0d] text-[#f3dc8f] font-arena text-[10px] font-bold">
                          SEAT {idx + 1}
                        </span>
                        {/* Strictly Human vs Forge AI controller toggle */}
                        <div className="inline-flex rounded-[3px] bg-[#e6d5ad] border border-[#8a682a] p-0.5">
                          <button
                            type="button"
                            onClick={() => updateSeat(seat.uid, { controller: 'human', name: seat.name.startsWith('Forge AI') ? `Human ${idx + 1}` : seat.name })}
                            className={`px-2.5 py-1 rounded-[2px] text-[11px] font-arena font-bold flex items-center gap-1 cursor-pointer ${
                              seat.controller === 'human'
                                ? 'bg-[#2b5276] text-white'
                                : 'text-[#4a2c0c] hover:text-[#2a1606]'
                            }`}
                          >
                            <User className="w-3.5 h-3.5" />
                            Human
                          </button>
                          <button
                            type="button"
                            onClick={() => updateSeat(seat.uid, { controller: 'forge_ai', name: seat.name === 'You' || seat.name.startsWith('Human') ? `Forge AI ${idx + 1}` : seat.name })}
                            className={`px-2.5 py-1 rounded-[2px] text-[11px] font-arena font-bold flex items-center gap-1 cursor-pointer ${
                              seat.controller === 'forge_ai'
                                ? 'bg-[#c9a24a] text-[#2a1c0d]'
                                : 'text-[#4a2c0c] hover:text-[#2a1606]'
                            }`}
                          >
                            <Bot className="w-3.5 h-3.5" />
                            Forge AI
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={seat.name}
                          onChange={(e) => updateSeat(seat.uid, { name: e.target.value })}
                          placeholder={`Player ${idx + 1}`}
                          className="parch-input w-32 px-2 py-1 text-xs font-semibold"
                        />
                        {seats.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeSeat(seat.uid)}
                            title="Remove seat"
                            className="p-1 text-[#9e2a1e] hover:bg-[#f8d7d0] rounded cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Deck Source & Deck Picker */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <select
                        value={seat.source}
                        onChange={(e) => {
                          const nextSrc = e.target.value as SeatDraft['source'];
                          updateSeat(seat.uid, {
                            source: nextSrc,
                            deckId: nextSrc === 'vault' ? seat.deckId || playableDecks[0]?.id || '' : seat.deckId,
                            preconId: nextSrc === 'precon' ? seat.preconId || filteredPrecons[0]?.id || '' : seat.preconId,
                          });
                        }}
                        className="parch-input sm:col-span-4 px-2.5 py-1.5 text-xs font-bold"
                      >
                        <option value="vault" disabled={playableDecks.length === 0}>
                          My Decks (Physical &amp; What-If)
                        </option>
                        <option value="precon" disabled={precons.length === 0}>
                          Forge Precon ({precons.length})
                        </option>
                        <option value="random">Random Forge Deck</option>
                      </select>

                      {seat.source === 'vault' ? (
                        <select
                          value={seat.deckId}
                          onChange={(e) => updateSeat(seat.uid, { deckId: e.target.value })}
                          className="parch-input sm:col-span-8 px-2.5 py-1.5 text-xs font-semibold"
                        >
                          {physicalDecks.length > 0 && (
                            <optgroup label="Physical Commander Decks">
                              {physicalDecks.map((d) => {
                                const cnt = d.cards
                                  .filter((c) => !c.isMaybeboard)
                                  .reduce((s, c) => s + c.quantity, 0);
                                return (
                                  <option key={d.id} value={d.id}>
                                    [Physical] {d.name} ({cnt} cards)
                                  </option>
                                );
                              })}
                            </optgroup>
                          )}
                          {whatIfDecks.length > 0 && (
                            <optgroup label="What-If Decks">
                              {whatIfDecks.map((d) => {
                                const cnt = d.cards
                                  .filter((c) => !c.isMaybeboard)
                                  .reduce((s, c) => s + c.quantity, 0);
                                return (
                                  <option key={d.id} value={d.id}>
                                    [What-If] {d.name} ({cnt} cards)
                                  </option>
                                );
                              })}
                            </optgroup>
                          )}
                        </select>
                      ) : seat.source === 'precon' ? (
                        <div className="sm:col-span-8 flex gap-1.5">
                          <input
                            type="text"
                            value={preconFilter}
                            onChange={(e) => setPreconFilter(e.target.value)}
                            placeholder="Filter precons..."
                            className="parch-input w-32 px-2 py-1.5 text-xs"
                          />
                          <select
                            value={seat.preconId}
                            onChange={(e) => updateSeat(seat.uid, { preconId: e.target.value })}
                            className="parch-input flex-1 px-2 py-1.5 text-xs font-semibold min-w-0"
                          >
                            {filteredPrecons.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div className="sm:col-span-8 flex items-center text-xs italic text-[#5a4325] px-2">
                          Forge generates a balanced random Commander deck (or 60-card deck in Constructed).
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Game Rules & Forge AI Speed */}
            <div className="parch-inset p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  FORMAT
                </span>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as 'auto' | 'commander' | 'constructed')}
                  className="parch-input w-full px-2.5 py-1.5 text-xs font-semibold"
                >
                  <option value="auto">Auto (Commander if all have commander)</option>
                  <option value="commander">Commander (40 life)</option>
                  <option value="constructed">Constructed (20 life)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  FORGE AI SPEED
                </span>
                <select
                  value={forgeAiDelayMs}
                  onChange={(e) => setForgeAiDelayMs(Number(e.target.value))}
                  className="parch-input w-full px-2.5 py-1.5 text-xs font-semibold"
                >
                  <option value={0}>Full Speed (instant AI turns)</option>
                  <option value={700}>Fast (0.7s / move)</option>
                  <option value={1500}>Normal (1.5s / move)</option>
                  <option value={3000}>Slow (3.0s / move)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  STARTING LIFE (OPTIONAL)
                </span>
                <input
                  type="number"
                  min="1"
                  value={startingLife}
                  onChange={(e) => setStartingLife(e.target.value)}
                  placeholder="Default (40 EDH / 20)"
                  className="parch-input w-full px-2.5 py-1.5 text-xs font-mono-num font-bold"
                />
              </label>
            </div>

            {error && (
              <div className="rounded-[3px] bg-[#f8d7d0] border border-[#9e2a1e] px-3 py-2 text-xs font-semibold text-[#7a1b12]">
                {error}
              </div>
            )}

            {/* Launch Button */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs text-[#5a4325]">
                Tip: Pick <strong>Forge AI vs. Forge AI</strong> to watch two of your decks battle automatically, or <strong>Human vs. Forge AI</strong> to pilot your deck yourself!
              </span>
              <button
                type="button"
                disabled={starting || arenaOnline === false}
                onClick={handleStartMatch}
                className="arena-btn-primary px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer disabled:opacity-45"
              >
                {starting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Play className="w-4 h-4" />
                )}
                {starting ? 'STARTING FORGE MATCH...' : 'START VIRTUAL BATTLE'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
