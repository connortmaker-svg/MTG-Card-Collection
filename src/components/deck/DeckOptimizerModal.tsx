import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Wand2,
  AlertTriangle,
  CheckCircle2,
  TrendingUp,
  Plus,
  Check,
  Loader2,
  Sparkles,
  Zap,
  Scissors,
  Layers,
} from 'lucide-react';
import { api } from '../../api';
import type {
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
  DeckComboAnalysis,
  OptimizationSuggestionBucket,
} from '../../types';
import {
  formatUsd,
  getOwnershipSummary,
  isCardWithinColorIdentity,
  type DeckStats,
} from '../../utils/mtg';
import { ManaCost } from '../common/ManaCost';

interface DeckOptimizerModalProps {
  open: boolean;
  deck: CommanderDeck;
  deckStats: DeckStats;
  collection: Record<string, CollectionEntry>;
  comboAnalysis: DeckComboAnalysis;
  onClose: () => void;
  onAddCardToDeck: (card: CardData) => Promise<void>;
  onRemoveEntryFromDeck: (entry: DeckCardEntry) => Promise<void>;
  onInspectCard: (card: CardData) => void;
}

interface RoleMetrics {
  id: 'lands' | 'ramp' | 'draw' | 'removal' | 'wipes' | 'protection';
  label: string;
  count: number;
  targetMin: number;
  targetMax: number;
  status: 'low' | 'ok' | 'high';
  tip: string;
}

function classifyCardRoles(card: CardData): Set<RoleMetrics['id']> {
  const roles = new Set<RoleMetrics['id']>();
  const type = (card.typeLine || '').toLowerCase();
  const text = (card.oracleText || '').toLowerCase();

  if (type.includes('land')) {
    roles.add('lands');
    return roles;
  }

  // Ramp: mana rocks, mana dorks, land search, treasure/ritual ramp
  if (
    /search your library for (?:a|up to|any).*(?:land|forest|plains|island|swamp|mountain)/i.test(text) ||
    /you may play an additional land/i.test(text) ||
    (/\{t\}: add \{/i.test(text) && (card.cmc || 0) <= 4) ||
    /create (?:a|two|three|x) tapped? treasure/i.test(text) ||
    /spells you cast cost \{1\} less/i.test(text)
  ) {
    roles.add('ramp');
  }

  // Card Draw / Card Advantage
  if (
    /draw (?:a|two|three|four|x|that many) cards?/i.test(text) ||
    /draw cards equal to/i.test(text) ||
    /exile the top .* you may play/i.test(text) ||
    /reveal the top .* put .* into your hand/i.test(text) ||
    /investigate/i.test(text)
  ) {
    roles.add('draw');
  }

  // Board Wipes
  if (
    /(?:destroy|exile) all (?:creatures|artifacts|enchantments|nonland permanents|permanents)/i.test(text) ||
    /all creatures get -[3-9]\/-[3-9]|all creatures get -x\/-x/i.test(text) ||
    /return all (?:creatures|nonland permanents) to their owners' hands/i.test(text) ||
    /each player sacrifices/i.test(text)
  ) {
    roles.add('wipes');
  }

  // Targeted Removal
  if (
    /(?:destroy|exile) target (?:creature|artifact|enchantment|permanent|nonland permanent|planeswalker)/i.test(text) ||
    /target creature gets -|deals? \d+ damage to target|fight target creature|return target .* to its owner's hand/i.test(text)
  ) {
    roles.add('removal');
  }

  // Protection / Counterspells
  if (
    /counter target (?:spell|noncreature|instant|sorcery|activated)/i.test(text) ||
    /(?:gains?|have) (?:hexproof|indestructible|shroud|protection from)/i.test(text) ||
    /phases? out/i.test(text) ||
    /prevent all (?:combat )?damage/i.test(text)
  ) {
    roles.add('protection');
  }

  return roles;
}

export const DeckOptimizerModal: React.FC<DeckOptimizerModalProps> = ({
  open,
  deck,
  deckStats,
  collection,
  comboAnalysis,
  onClose,
  onAddCardToDeck,
  onRemoveEntryFromDeck,
  onInspectCard,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buckets, setBuckets] = useState<OptimizationSuggestionBucket[]>([]);
  const [detectedThemes, setDetectedThemes] = useState<string[]>([]);
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [cutIds, setCutIds] = useState<Set<string>>(() => new Set());

  const mainEntries = useMemo(
    () => deck.cards.filter((e) => !e.isMaybeboard),
    [deck.cards]
  );

  const commanders = useMemo(
    () => mainEntries.filter((e) => e.isCommander),
    [mainEntries]
  );

  const existingNameSet = useMemo(() => {
    const s = new Set<string>();
    for (const e of mainEntries) {
      const low = e.card.name.toLowerCase();
      s.add(low);
      s.add(low.split(' // ')[0].trim());
    }
    return s;
  }, [mainEntries]);

  // 1. Full Commander Deck Audit (roles, curve, mana-base color balance)
  const audit = useMemo(() => {
    const counts: Record<RoleMetrics['id'], number> = {
      lands: 0,
      ramp: 0,
      draw: 0,
      removal: 0,
      wipes: 0,
      protection: 0,
    };
    for (const entry of mainEntries) {
      const r = classifyCardRoles(entry.card);
      for (const role of r) {
        counts[role] += entry.quantity;
      }
    }

    const roles: RoleMetrics[] = [
      {
        id: 'lands',
        label: 'Lands',
        count: counts.lands,
        targetMin: 35,
        targetMax: 38,
        status: counts.lands < 34 ? 'low' : counts.lands > 40 ? 'high' : 'ok',
        tip:
          counts.lands < 34
            ? `Running only ${counts.lands} lands risks mana screw — aim for 35–38.`
            : counts.lands > 40
              ? `${counts.lands} lands is high unless this is a dedicated Landfall deck.`
              : 'Healthy Commander land count.',
      },
      {
        id: 'ramp',
        label: 'Ramp',
        count: counts.ramp,
        targetMin: 10,
        targetMax: 13,
        status: counts.ramp < 9 ? 'low' : 'ok',
        tip:
          counts.ramp < 9
            ? `Only ${counts.ramp} ramp pieces detected — adding 2–4 low-MV rocks/dorks/land ramp speeds up your curve.`
            : 'Solid early mana acceleration.',
      },
      {
        id: 'draw',
        label: 'Card Draw',
        count: counts.draw,
        targetMin: 10,
        targetMax: 13,
        status: counts.draw < 9 ? 'low' : 'ok',
        tip:
          counts.draw < 9
            ? `Only ${counts.draw} card-advantage engines — add repeatable draw so you don't run out of gas mid-game.`
            : 'Strong card-advantage package.',
      },
      {
        id: 'removal',
        label: 'Removal',
        count: counts.removal,
        targetMin: 8,
        targetMax: 11,
        status: counts.removal < 7 ? 'low' : 'ok',
        tip:
          counts.removal < 7
            ? `Light on single-target removal (${counts.removal}) — add cheap instant-speed answers for threats.`
            : 'Good targeted interaction.',
      },
      {
        id: 'wipes',
        label: 'Board Wipes',
        count: counts.wipes,
        targetMin: 2,
        targetMax: 4,
        status: counts.wipes < 2 ? 'low' : counts.wipes > 6 ? 'high' : 'ok',
        tip:
          counts.wipes < 2
            ? 'Include 2–3 board wipes to reset the table when opponents pull ahead.'
            : 'Good reset coverage.',
      },
      {
        id: 'protection',
        label: 'Protection',
        count: counts.protection,
        targetMin: 3,
        targetMax: 6,
        status: counts.protection < 3 ? 'low' : 'ok',
        tip:
          counts.protection < 3
            ? 'Add a few counterspells, hexproof, or indestructible effects to protect your commander.'
            : 'Good commander protection.',
      },
    ];

    // Check mana pip % vs mana source % balance per color
    const colorWarnings: string[] = [];
    const colorNames: Record<string, string> = {
      W: 'White',
      U: 'Blue',
      B: 'Black',
      R: 'Red',
      G: 'Green',
    };
    const colorCodes = ['W', 'U', 'B', 'R', 'G'] as const;
    const pipTotal = colorCodes.reduce((s, c) => s + (deckStats.manaPips[c] || 0), 0);
    const prodTotal = colorCodes.reduce((s, c) => s + (deckStats.manaSources[c] || 0), 0);
    if (pipTotal > 0 && prodTotal > 0) {
      for (const code of deckStats.colorIdentity) {
        if (!colorNames[code]) continue;
        const cKey = code as (typeof colorCodes)[number];
        const pipPct = Math.round(((deckStats.manaPips[cKey] || 0) / pipTotal) * 100);
        const srcPct = Math.round(((deckStats.manaSources[cKey] || 0) / prodTotal) * 100);
        if (pipPct - srcPct >= 9) {
          colorWarnings.push(
            `${colorNames[code]} makes up ${pipPct}% of your mana pips, but only ${srcPct}% of your mana sources produce ${colorNames[code]}.`
          );
        }
      }
    }

    const highCurveWarning =
      deckStats.avgCmc > 3.55
        ? `Average Mana Value is ${deckStats.avgCmc.toFixed(2)} (a bit top-heavy). Trimming a few 6+ MV spells for 1–3 MV ramp/draw will make early turns much smoother.`
        : null;

    // Potential Cuts: highest-MV non-commander, non-land cards (MV >= 5) that don't fill a low role
    const lowRoleIds = new Set(roles.filter((r) => r.status === 'low').map((r) => r.id));
    const potentialCuts = mainEntries
      .filter((e) => {
        if (e.isCommander) return false;
        if ((e.card.typeLine || '').toLowerCase().includes('land')) return false;
        if ((e.card.cmc || 0) < 5) return false;
        const r = classifyCardRoles(e.card);
        for (const lr of lowRoleIds) {
          if (r.has(lr)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.card.cmc || 0) - (a.card.cmc || 0))
      .slice(0, 8);

    return { roles, colorWarnings, highCurveWarning, potentialCuts };
  }, [mainEntries, deckStats]);

  // 2. $0 Owned Collection Upgrades that fit this Commander's color identity & fill a weak role!
  const ownedRoleUpgrades = useMemo(() => {
    const weakRoleIds = audit.roles.filter((r) => r.status === 'low').map((r) => r.id);
    const targetRoles = weakRoleIds.length > 0 ? weakRoleIds : (['ramp', 'draw', 'removal'] as RoleMetrics['id'][]);
    const matches: { card: CardData; matchedRoles: string[] }[] = [];

    for (const entry of Object.values(collection)) {
      const owned = (entry.quantity || 0) + (entry.foilQuantity || 0);
      if (owned <= 0) continue;
      const c = entry.card;
      if (c.commanderLegal !== 'legal') continue;
      if (!isCardWithinColorIdentity(c, deckStats.colorIdentity)) continue;
      const low = c.name.toLowerCase();
      if (existingNameSet.has(low) || existingNameSet.has(low.split(' // ')[0].trim())) continue;
      if ((c.typeLine || '').toLowerCase().includes('basic')) continue;

      const cardRoles = classifyCardRoles(c);
      const hitRoles = targetRoles.filter((tr) => cardRoles.has(tr));
      if (hitRoles.length > 0 && (c.cmc || 0) <= 4) {
        matches.push({ card: c, matchedRoles: hitRoles });
      }
    }

    return matches
      .sort(
        (a, b) =>
          b.matchedRoles.length - a.matchedRoles.length ||
          (b.card.priceUsd || 0) - (a.card.priceUsd || 0)
      )
      .slice(0, 12);
  }, [audit.roles, collection, deckStats.colorIdentity, existingNameSet]);

  // 3. Fetch live Scryfall Commander upgrade buckets tailored to this deck's gaps & commander synergy
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const neededRoles: {
      id: string;
      title: string;
      reason: string;
      priority: 'high' | 'medium';
    }[] = audit.roles
      .filter((r) => r.status === 'low')
      .map((r) => ({
        id: r.id,
        title: `Upgrade ${r.label} (Currently ${r.count}, Target ${r.targetMin}+)`,
        reason: r.tip,
        priority: 'high',
      }));

    if (neededRoles.length === 0) {
      neededRoles.push(
        {
          id: 'draw',
          title: 'High-Efficiency Card Advantage Upgrades',
          reason: 'Top Commander draw engines in your colors to raise consistency.',
          priority: 'medium',
        },
        {
          id: 'removal',
          title: 'Efficient Interaction Upgrades',
          reason: 'Low-MV instant-speed answers in your commander\'s colors.',
          priority: 'medium',
        }
      );
    }

    api
      .getDeckOptimizationSuggestions({
        colorIdentity: deckStats.colorIdentity,
        commanderNames: commanders.map((c) => c.card.name),
        commanderOracleText: commanders
          .map((c) => `${c.card.typeLine} ${c.card.oracleText}`)
          .join('\n'),
        existingNames: [...existingNameSet],
        neededRoles,
      })
      .then((res) => {
        if (!cancelled) {
          setBuckets(res.buckets || []);
          setDetectedThemes(res.detectedThemes || []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load upgrade suggestions');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, deck.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const topComboUpgrades = comboAnalysis.almostIncluded.slice(0, 6);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 wood-bar flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Wand2 className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                WHAT-IF DECK OPTIMIZER — {deck.name.toUpperCase()}
              </h2>
              <p className="text-[11px] text-[#e6d5ad] truncate">
                Tailored curve, role balance, mana base, commander synergy &amp; 1-card combo upgrades
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {/* SECTION 1: DECK HEALTH & ROLE AUDIT */}
          <div className="parch-inset p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-1.5">
              <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-[#7a5428]" />
                COMMANDER DECK HEALTH AUDIT
              </span>
              {detectedThemes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  {detectedThemes.map((t) => (
                    <span
                      key={t}
                      className="px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold bg-[#1d3c5c] text-[#e8f4ff] border border-[#9cc7ea]"
                    >
                      Theme: {t}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {audit.roles.map((r) => (
                <div
                  key={r.id}
                  title={r.tip}
                  className={`rounded-[3px] p-2.5 border text-center space-y-0.5 ${
                    r.status === 'low'
                      ? 'bg-[#f8e6c8] border-[#c06020]'
                      : r.status === 'high'
                        ? 'bg-[#dce8f5] border-[#2b5276]'
                        : 'bg-[#dff2e1] border-[#2f6e3a]'
                  }`}
                >
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                    {r.label}
                  </div>
                  <div className="text-lg font-mono-num font-black text-[#2a1606] leading-tight">
                    {r.count}
                  </div>
                  <div className="text-[10px] font-semibold flex items-center justify-center gap-1">
                    {r.status === 'ok' ? (
                      <span className="text-[#1d4a25] inline-flex items-center gap-0.5">
                        <CheckCircle2 className="w-3 h-3" /> {r.targetMin}–{r.targetMax}
                      </span>
                    ) : r.status === 'low' ? (
                      <span className="text-[#9e2a1e] inline-flex items-center gap-0.5">
                        <AlertTriangle className="w-3 h-3" /> Need {r.targetMin}+
                      </span>
                    ) : (
                      <span className="text-[#1d3c5c]">Target {r.targetMin}–{r.targetMax}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {(audit.highCurveWarning || audit.colorWarnings.length > 0) && (
              <div className="space-y-1.5 pt-1">
                {audit.highCurveWarning && (
                  <div className="rounded-[2px] bg-[#f8e6c8] border border-[#b07d2b] px-3 py-1.5 text-xs font-semibold text-[#5a3208] flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9e2a1e]" />
                    <span>{audit.highCurveWarning}</span>
                  </div>
                )}
                {audit.colorWarnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="rounded-[2px] bg-[#e3edf7] border border-[#2b5276] px-3 py-1.5 text-xs font-semibold text-[#1d3c5c] flex items-start gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#2b5276]" />
                    <span>Mana Base: {w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* SECTION 2: 1-CARD COMBO UPGRADES */}
          {topComboUpgrades.length > 0 && (
            <div className="parch-inset p-3.5 space-y-2.5">
              <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5 border-b border-[#a9874f]/60 pb-1.5">
                <Zap className="w-4 h-4 text-[#9e2a1e]" />
                1-CARD COMBO UPGRADES (UNLOCKS INSTANT SYNERGY)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {topComboUpgrades.map((combo) => {
                  const mc = combo.missingCardData?.[0];
                  if (!mc) return null;
                  const own = getOwnershipSummary(mc, collection);
                  const added = addedIds.has(mc.id);
                  return (
                    <div
                      key={combo.id}
                      className="flex items-center justify-between gap-2.5 p-2.5 rounded-[3px] bg-[#fbf3dc] border border-[#a9874f]"
                    >
                      <button
                        type="button"
                        onClick={() => onInspectCard(mc)}
                        className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                      >
                        {mc.imageSmall && (
                          <img
                            src={mc.imageSmall}
                            alt={mc.name}
                            className="w-10 h-14 rounded object-cover shrink-0 border border-[#5c4318]"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[#2a1606] truncate">{mc.name}</div>
                          <div className="text-[11px] text-[#5a4325] truncate">
                            Pairs with: <strong>{(combo.inDeckCards || []).join(' + ')}</strong>
                          </div>
                          <div className="text-[10px] font-semibold text-[#1d4a25] truncate">
                            → {combo.produces.slice(0, 2).join(', ')}
                          </div>
                          <div className="text-[10px] font-mono-num text-[#5a4325] flex items-center gap-1.5 mt-0.5">
                            <span>{formatUsd(mc.priceUsd)}</span>
                            {own.anyPrintingTotal > 0 && (
                              <span className="px-1 rounded bg-[#2f6e3a] text-white font-bold text-[9px]">
                                Owned
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={added}
                        onClick={async () => {
                          await onAddCardToDeck(mc);
                          setAddedIds((prev) => new Set(prev).add(mc.id));
                        }}
                        className="arena-btn-primary px-2.5 py-1.5 text-[10px] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-55"
                      >
                        {added ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {added ? 'Added' : 'Add'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* SECTION 3: $0 UPGRADES ALREADY IN YOUR COLLECTION */}
          {ownedRoleUpgrades.length > 0 && (
            <div className="parch-inset p-3.5 space-y-2.5">
              <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#1d4a25] flex items-center gap-1.5 border-b border-[#a9874f]/60 pb-1.5">
                <Layers className="w-4 h-4 text-[#2f6e3a]" />
                $0 UPGRADES YOU ALREADY OWN ({ownedRoleUpgrades.length})
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                {ownedRoleUpgrades.map(({ card, matchedRoles }) => {
                  const added = addedIds.has(card.id);
                  return (
                    <div
                      key={card.id}
                      className="rounded-[3px] bg-[#1f130a]/90 border border-[#6e5018] p-2 flex flex-col gap-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => onInspectCard(card)}
                        className="relative rounded overflow-hidden aspect-[488/680] bg-[#120b06] cursor-pointer"
                      >
                        {card.imageNormal && (
                          <img
                            src={card.imageNormal}
                            alt={card.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        )}
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a]/95 text-white text-[9px] font-arena font-bold uppercase">
                          {matchedRoles.join(' / ')}
                        </span>
                      </button>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#f0e4c6] truncate">{card.name}</div>
                        <div className="flex items-center justify-between text-[10px] font-mono-num text-[#a3f0ae]">
                          <span>Owned</span>
                          <span>{formatUsd(card.priceUsd)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={added}
                        onClick={async () => {
                          await onAddCardToDeck(card);
                          setAddedIds((prev) => new Set(prev).add(card.id));
                        }}
                        className="w-full arena-btn-primary py-1 text-[10px] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-55"
                      >
                        {added ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {added ? 'ADDED TO WHAT-IF' : 'ADD TO WHAT-IF'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* SECTION 4: TAILORED COMMANDER UPGRADE BUCKETS (SCRYFALL EDHREC + SYNERGY) */}
          <div className="space-y-3.5">
            {loading ? (
              <div className="parch-inset py-12 flex flex-col items-center justify-center gap-2 text-[#5a4325]">
                <Loader2 className="w-7 h-7 animate-spin text-[#8a6518]" />
                <span className="font-arena text-xs font-bold uppercase tracking-wider">
                  Finding Optimal Upgrades for Your Commander...
                </span>
              </div>
            ) : error ? (
              <div className="parch-inset p-4 text-xs font-semibold text-[#9e2a1e]">{error}</div>
            ) : (
              buckets.map((bucket) => (
                <div key={bucket.id} className="parch-inset p-3.5 space-y-2.5">
                  <div className="border-b border-[#a9874f]/60 pb-1.5">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#8a6518]" />
                      {bucket.title}
                    </div>
                    <p className="text-xs text-[#5a4325] mt-0.5">{bucket.reason}</p>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {bucket.cards.map((card) => {
                      const own = getOwnershipSummary(card, collection);
                      const added = addedIds.has(card.id);
                      return (
                        <div
                          key={card.id}
                          className="rounded-[3px] bg-[#1f130a]/90 border border-[#6e5018] p-2 flex flex-col gap-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => onInspectCard(card)}
                            className="relative rounded overflow-hidden aspect-[488/680] bg-[#120b06] cursor-pointer"
                          >
                            {card.imageNormal && (
                              <img
                                src={card.imageNormal}
                                alt={card.name}
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            )}
                            {own.anyPrintingTotal > 0 && (
                              <span className="absolute top-1 right-1 px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a]/95 text-white text-[9px] font-bold">
                                Owned
                              </span>
                            )}
                          </button>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#f0e4c6] truncate" title={card.name}>
                              {card.name}
                            </div>
                            <div className="flex items-center justify-between text-[10px] font-mono-num mt-0.5">
                              <ManaCost cost={card.manaCost} size="sm" />
                              <span className="text-[#a3f0ae] font-bold">
                                {formatUsd(card.priceUsd ?? card.priceUsdFoil)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={added}
                            onClick={async () => {
                              await onAddCardToDeck(card);
                              setAddedIds((prev) => new Set(prev).add(card.id));
                            }}
                            className="w-full arena-btn-primary py-1 text-[10px] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-55"
                          >
                            {added ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                            {added ? 'ADDED' : '+ ADD TO WHAT-IF'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* SECTION 5: POTENTIAL CUTS (TOP-HEAVY CARDS TO MAKE ROOM) */}
          {audit.potentialCuts.length > 0 && (
            <div className="parch-inset p-3.5 space-y-2.5">
              <div className="border-b border-[#a9874f]/60 pb-1.5">
                <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#7a1b12] flex items-center gap-1.5">
                  <Scissors className="w-3.5 h-3.5" />
                  POTENTIAL CUTS TO LOWER YOUR CURVE ({audit.potentialCuts.length})
                </div>
                <p className="text-xs text-[#5a4325] mt-0.5">
                  Highest mana-value cards (5+ MV) in your What-If list that don&apos;t fill a low role — good candidates to swap out when adding upgrades.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {audit.potentialCuts.map((entry) => {
                  const isCut = cutIds.has(entry.card.id);
                  return (
                    <div
                      key={entry.card.id}
                      className="flex items-center justify-between gap-2 p-2 rounded-[3px] bg-[#fbf3dc] border border-[#a9874f]"
                    >
                      <button
                        type="button"
                        onClick={() => onInspectCard(entry.card)}
                        className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                      >
                        {entry.card.imageSmall && (
                          <img
                            src={entry.card.imageSmall}
                            alt={entry.card.name}
                            className="w-7 h-10 rounded object-cover shrink-0 border border-[#5c4318]"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[#2a1606] truncate">
                            {entry.card.name}
                          </div>
                          <div className="text-[10px] font-mono-num text-[#5a4325] flex items-center gap-1.5">
                            <span>MV {entry.card.cmc}</span>
                            <ManaCost cost={entry.card.manaCost} size="sm" />
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={isCut}
                        onClick={async () => {
                          await onRemoveEntryFromDeck(entry);
                          setCutIds((prev) => new Set(prev).add(entry.card.id));
                        }}
                        className="px-2.5 py-1 rounded-[2px] border border-[#9e2a1e] bg-[#f8d7d0] hover:bg-[#f2bfb5] text-[#7a1b12] font-arena text-[10px] font-bold cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {isCut ? 'Cut ✓' : 'Cut'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
