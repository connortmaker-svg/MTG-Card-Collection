import React, { useState } from 'react';
import {
  BarChart3,
  Crown,
  Layers,
  Sparkles,
  Shield,
  Flame,
  BookOpen,
  Compass,
  CheckCircle2,
  AlertTriangle,
  Gauge,
  ChevronDown,
  ExternalLink,
} from 'lucide-react';
import type { CardData, CollectionEntry } from '../../types';
import {
  formatUsd,
  getOwnershipSummary,
  type DeckStats,
  type ManaCode,
  type ManaCurveBucket,
} from '../../utils/mtg';
import { ManaCost } from '../common/ManaCost';

const MANA_STAT_META: {
  code: ManaCode;
  name: string;
  spellLabel: string;
  barFill: string;
  barBorder: string;
  emblemBg: string;
  emblemBorder: string;
  glyphColor: string;
}[] = [
  {
    code: 'W',
    name: 'White',
    spellLabel: 'White Spells',
    barFill: '#efe3b4',
    barBorder: '#9a8238',
    emblemBg: '#fbf3d2',
    emblemBorder: '#8c7228',
    glyphColor: '#2a1c0d',
  },
  {
    code: 'U',
    name: 'Blue',
    spellLabel: 'Blue Spells',
    barFill: '#8dc2e3',
    barBorder: '#2b5276',
    emblemBg: '#b3d7ee',
    emblemBorder: '#2b5276',
    glyphColor: '#13283d',
  },
  {
    code: 'B',
    name: 'Black',
    spellLabel: 'Black Spells',
    barFill: '#7d6c87',
    barBorder: '#3f304a',
    emblemBg: '#a697b0',
    emblemBorder: '#43334f',
    glyphColor: '#1d1324',
  },
  {
    code: 'R',
    name: 'Red',
    spellLabel: 'Red Spells',
    barFill: '#df8c6e',
    barBorder: '#9e3522',
    emblemBg: '#eea990',
    emblemBorder: '#9e3522',
    glyphColor: '#361108',
  },
  {
    code: 'G',
    name: 'Green',
    spellLabel: 'Green Spells',
    barFill: '#6fa87c',
    barBorder: '#265933',
    emblemBg: '#99c9a4',
    emblemBorder: '#265933',
    glyphColor: '#122b18',
  },
  {
    code: 'C',
    name: 'Colorless',
    spellLabel: 'Colorless Spells',
    barFill: '#a7adb3',
    barBorder: '#5b626b',
    emblemBg: '#c8cdd2',
    emblemBorder: '#5b626b',
    glyphColor: '#1e2228',
  },
];

/** Crisp MTG-inspired vector mana glyph (Sun, Droplet, Skull, Flame, Tree, Diamond). */
const ManaGlyphIcon: React.FC<{ code: ManaCode; className?: string; color?: string }> = ({
  code,
  className = 'w-4 h-4',
  color = 'currentColor',
}) => {
  switch (code) {
    case 'W':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <circle cx="12" cy="12" r="4.6" />
          <path d="M12 1.8l1.3 4.1h-2.6L12 1.8zm0 20.4l-1.3-4.1h2.6L12 22.2zM1.8 12l4.1-1.3v2.6L1.8 12zm20.4 0l-4.1 1.3v-2.6l4.1 1.3zM4.8 4.8l3.8 2-1.8 1.8-2-3.8zm14.4 14.4l-3.8-2 1.8-1.8 2 3.8zm0-14.4l-2 3.8-1.8-1.8 3.8-2zM4.8 19.2l2-3.8 1.8 1.8-3.8 2z" />
        </svg>
      );
    case 'U':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <path d="M12 2.4C9.5 6.4 5.5 11 5.5 14.9A6.5 6.5 0 0 0 12 21.4a6.5 6.5 0 0 0 6.5-6.5C18.5 11 14.5 6.4 12 2.4zm-2.4 14.5a3.2 3.2 0 0 1-1.4-2.8c0-.5.4-.8.9-.6.4.2.5.6.6 1 .2 1 .8 1.7 1.6 2.1.4.2.5.7.2 1-.3.3-.8.3-1.2.1-.3-.2-.5-.5-.7-.8z" />
        </svg>
      );
    case 'B':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <path d="M12 2.8c-4.7 0-8.2 3.3-8.2 7.6 0 2.5 1.2 4.6 3.1 5.9v2.4c0 .9.7 1.6 1.6 1.6h1v-2h1.4v2h2.2v-2h1.4v2h1c.9 0 1.6-.7 1.6-1.6v-2.4c1.9-1.3 3.1-3.4 3.1-5.9 0-4.3-3.5-7.6-8.2-7.6zm-3 9.7a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm3 2.5l-1.1-1.9h2.2L12 15zm3-2.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" />
        </svg>
      );
    case 'R':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <path d="M13.6 2.3c.6 2.7-.7 4.6-2.2 6.2-1.2 1.3-2.1 2.5-2.1 4.1 0 1.4.8 2.5 2 2.9-.7-1.1-.4-2.5.6-3.4.8-.7 1.4-1.5 1.5-2.6 2.2 1.3 3.6 3.5 3.6 6 0 3.4-2.6 6.2-6 6.2-3.5 0-6.2-2.7-6.2-6.4 0-3.1 1.8-5.7 4-7.9 1.6-1.5 3.3-3.1 4.8-5.1z" />
        </svg>
      );
    case 'G':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <path d="M12 2.4c-2.3 0-4.2 1.4-4.8 3.4-2 .4-3.5 2.1-3.5 4.2 0 1.7 1 3.2 2.4 3.9-.2.5-.3 1-.3 1.5 0 2.1 1.7 3.8 3.8 3.8.5 0 1-.1 1.4-.3v2.7h2v-2.7c.4.2.9.3 1.4.3 2.1 0 3.8-1.7 3.8-3.8 0-.5-.1-1-.3-1.5 1.4-.7 2.4-2.2 2.4-3.9 0-2.1-1.5-3.8-3.5-4.2-.6-2-2.5-3.4-4.8-3.4z" />
        </svg>
      );
    case 'C':
    default:
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true">
          <path d="M12 2.2L15.4 8.6L21.8 12L15.4 15.4L12 21.8L8.6 15.4L2.2 12L8.6 8.6L12 2.2z" />
        </svg>
      );
  }
};

/** Horizontal segmented bar with angled dividers (Archidekt style, parchment themed). */
const ManaRatioBar: React.FC<{
  label: string;
  segments: {
    code: ManaCode;
    value: number;
    pct: number;
    cards: number;
    barFill: string;
    glyphColor: string;
    name: string;
  }[];
  unit: string;
}> = ({ label, segments, unit }) => {
  const nonZero = segments.filter((s) => s.value > 0);

  return (
    <div className="space-y-1">
      <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c]">
        {label}
      </div>
      <div className="h-7 w-full rounded-[3px] bg-[#e6d5ad] border border-[#8a682a] overflow-hidden p-[2px]">
        {nonZero.length === 0 ? (
          <div className="h-full w-full flex items-center justify-center text-[11px] italic text-[#7c623d]">
            No {label.toLowerCase()} data yet
          </div>
        ) : (
          <div className="h-full w-full flex items-stretch gap-[3px] px-[2px]">
            {nonZero.map((seg, idx) => {
              const isFirst = idx === 0;
              const isLast = idx === nonZero.length - 1;
              return (
                <div
                  key={seg.code}
                  title={`${seg.name}: ${seg.value} ${unit} (${seg.pct}%) across ${seg.cards} card${seg.cards === 1 ? '' : 's'}`}
                  className="relative h-full flex items-center justify-center transition-all"
                  style={{
                    width: `${seg.pct}%`,
                    minWidth: '18px',
                  }}
                >
                  <div
                    className="absolute inset-0 border border-black/25 shadow-inner"
                    style={{
                      backgroundColor: seg.barFill,
                      transform: 'skewX(-16deg)',
                      borderRadius: isFirst && isLast ? '2px' : isFirst ? '2px 1px 1px 2px' : isLast ? '1px 2px 2px 1px' : '1px',
                    }}
                  />
                  {seg.pct >= 6 && (
                    <span className="relative z-10 flex items-center justify-center">
                      <ManaGlyphIcon code={seg.code} className="w-3.5 h-3.5" color={seg.glyphColor} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/** Mini 0..8+ mana curve chart card (for Color or Card Type breakdown). */
const MiniCurveCard: React.FC<{
  title: string;
  buckets: ManaCurveBucket[];
  barColor: string;
  barBorder: string;
  icon: React.ReactNode;
}> = ({ title, buckets, barColor, barBorder, icon }) => {
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  const maxVal = Math.max(1, ...buckets.map((b) => b.count));

  return (
    <div
      className={`parch-inset p-2.5 flex flex-col justify-between gap-2 min-w-0 transition-opacity ${
        total === 0 ? 'opacity-50' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {icon}
          <span className="font-arena text-[11px] font-bold text-[#2a1606] truncate" title={title}>
            {title}
          </span>
        </div>
        {total > 0 && (
          <span className="font-mono-num text-[10px] font-bold text-[#5a4325] shrink-0">{total}</span>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-end justify-between gap-0.5 h-20 pt-3 px-0.5 border-b border-[#a9874f]">
          {buckets.map((b) => {
            const pct = b.count > 0 ? Math.max(14, Math.round((b.count / maxVal) * 100)) : 0;
            return (
              <div
                key={b.cmc}
                className="flex-1 flex flex-col items-center justify-end h-full gap-0.5 min-w-0"
                title={`${title} (MV ${b.cmc}): ${b.count}`}
              >
                <span className="text-[9px] leading-none font-mono-num font-bold text-[#2a1c0d] h-2.5 flex items-end">
                  {b.count > 0 ? b.count : ''}
                </span>
                <div className="w-full flex-1 flex items-end justify-center">
                  {b.count > 0 && (
                    <div
                      className="w-full max-w-[14px] rounded-t-[2px] border"
                      style={{
                        height: `${pct}%`,
                        backgroundColor: barColor,
                        borderColor: barBorder,
                      }}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-0.5 px-0.5">
          {buckets.map((b) => (
            <span
              key={b.cmc}
              className="flex-1 text-center text-[9px] font-mono-num font-bold text-[#5a4325]"
            >
              {b.cmc}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};

const TYPE_META: { key: string; label: string; color: string }[] = [
  { key: 'Creatures', label: 'Creatures', color: '#2f6e3a' },
  { key: 'Instants', label: 'Instants', color: '#2b5276' },
  { key: 'Sorceries', label: 'Sorceries', color: '#b54a24' },
  { key: 'Artifacts', label: 'Artifacts', color: '#6b7280' },
  { key: 'Enchantments', label: 'Enchantments', color: '#7c3f8a' },
  { key: 'Planeswalkers', label: 'Planeswalkers', color: '#b8861d' },
  { key: 'Battles', label: 'Battles', color: '#a3402c' },
  { key: 'Lands', label: 'Lands', color: '#7a5428' },
];

const BRACKET_STYLES: Record<1 | 2 | 3 | 4 | 5, { bg: string; border: string; text: string }> = {
  1: { bg: '#dcecd8', border: '#2f6e3a', text: '#1e4d26' },
  2: { bg: '#dce8f5', border: '#2b5276', text: '#1d3c5c' },
  3: { bg: '#f6e3b0', border: '#8a6518', text: '#5c3a08' },
  4: { bg: '#f7d6c4', border: '#b54a24', text: '#73290e' },
  5: { bg: '#f8d7d0', border: '#9e2a1e', text: '#6b160e' },
};

const SALT_STYLES: Record<'Mild' | 'Spicy' | 'Salty' | 'Extra Salty', { bg: string; border: string; text: string }> = {
  Mild: { bg: '#dcecd8', border: '#2f6e3a', text: '#1e4d26' },
  Spicy: { bg: '#f6e3b0', border: '#8a6518', text: '#5c3a08' },
  Salty: { bg: '#f7d6c4', border: '#b54a24', text: '#73290e' },
  'Extra Salty': { bg: '#f8d7d0', border: '#9e2a1e', text: '#6b160e' },
};

const BRACKET_GUIDE: { level: 1 | 2 | 3 | 4 | 5; name: string; criteria: string }[] = [
  { level: 1, name: 'Exhibition', criteria: 'Theme-first (9+ turns): 0 Game Changers, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-card combos, minimal disruption' },
  { level: 2, name: 'Core', criteria: 'Focused fair Magic (8+ turns): 0 Game Changers, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-card infinite combos' },
  { level: 3, name: 'Clash', criteria: 'Tuned (6+ turns): up to 3 Game Changers, 0 Permanent Fast Mana GC, 0 two-card infinite combos, 0 MLD, no chaining Extra Turns' },
  { level: 4, name: 'High-Power', criteria: 'High power (4+ turns): up to 6 Game Changers, up to 3 Permanent Fast Mana GC, 2-card infinite combos allowed, 0 MLD' },
  { level: 5, name: 'Unlimited / cEDH', criteria: 'Unrestricted / competitive meta: 7+ Game Changers, 4+ Permanent Fast Mana GC, Mass Land Denial, or cEDH efficiency' },
];

const WOTC_BRACKETS_URL = 'https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-december-14-2026';

function scryfallCardUrl(name: string): string {
  return `https://scryfall.com/search?q=%21${encodeURIComponent(`"${name}"`)}`;
}

interface DeckStatsTopBarProps {
  stats: DeckStats;
}

export const DeckStatsTopBar: React.FC<DeckStatsTopBarProps> = ({ stats }) => {
  const [bracketOpen, setBracketOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('mtg_deck_analytics_open');
      if (saved === '1') return true;
      if (saved === '0') return false;
      return typeof window !== 'undefined' ? window.innerWidth >= 1024 : true;
    } catch {
      return false;
    }
  });
  const toggleAnalytics = () => {
    setAnalyticsOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('mtg_deck_analytics_open', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const [curveGroupBy, setCurveGroupBy] = useState<'color' | 'type'>('color');
  const maxCurve = Math.max(1, ...stats.manaCurve.map((b) => b.count));
  const totalPips = Object.values(stats.manaPips).reduce((s, n) => s + n, 0);
  const totalSources = Object.values(stats.manaSources).reduce((s, n) => s + n, 0);

  const colorStats = MANA_STAT_META.map((m) => {
    const pips = stats.manaPips[m.code] || 0;
    const pipCards = stats.manaPipCards[m.code] || 0;
    const mana = stats.manaSources[m.code] || 0;
    const sourceCards = stats.manaSourceCards[m.code] || 0;
    const costPct = totalPips > 0 ? Math.round((pips / totalPips) * 100) : 0;
    const prodPct = totalSources > 0 ? Math.round((mana / totalSources) * 100) : 0;
    return {
      ...m,
      pips,
      pipCards,
      mana,
      sourceCards,
      costPct,
      prodPct,
    };
  });

  // Sort stacked bar segments by share descending (largest on left, matching Archidekt)
  const costBarSegments = [...colorStats]
    .sort((a, b) => b.pips - a.pips)
    .map((c) => ({
      code: c.code,
      value: c.pips,
      pct: c.costPct,
      cards: c.pipCards,
      barFill: c.barFill,
      glyphColor: c.glyphColor,
      name: c.name,
    }));

  const prodBarSegments = [...colorStats]
    .sort((a, b) => b.mana - a.mana)
    .map((c) => ({
      code: c.code,
      value: c.mana,
      pct: c.prodPct,
      cards: c.sourceCards,
      barFill: c.barFill,
      glyphColor: c.glyphColor,
      name: c.name,
    }));

  const ownPct =
    stats.totalCards > 0 ? Math.round((stats.ownedCardsCount / stats.totalCards) * 100) : 0;

  const bStyle = BRACKET_STYLES[stats.bracket.level];
  const sStyle = SALT_STYLES[stats.saltRating];

  const roleItems = [
    { label: 'Ramp', count: stats.roles.ramp, icon: <Sparkles className="w-3.5 h-3.5 text-[#2f6e3a]" />, color: '#2f6e3a' },
    { label: 'Draw', count: stats.roles.draw, icon: <BookOpen className="w-3.5 h-3.5 text-[#2b5276]" />, color: '#2b5276' },
    { label: 'Removal', count: stats.roles.removal, icon: <Flame className="w-3.5 h-3.5 text-[#b54a24]" />, color: '#b54a24' },
    { label: 'Wipes', count: stats.roles.wipes, icon: <Shield className="w-3.5 h-3.5 text-[#9e2a1e]" />, color: '#9e2a1e' },
    { label: 'Counters', count: stats.roles.counterspells, icon: <Compass className="w-3.5 h-3.5 text-[#2b5276]" />, color: '#2b5276' },
    { label: 'Tutors', count: stats.roles.tutors, icon: <Layers className="w-3.5 h-3.5 text-[#6b3a7d]" />, color: '#6b3a7d' },
  ];

  return (
    <section className="arena-panel p-4 space-y-4">
      {/* Row 1: Commander Legality + Bracket + Salt Score + Core KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
        {/* Commander Legality */}
        <div
          className="rounded-[3px] p-2.5 border flex flex-col justify-between min-w-0"
          style={{
            backgroundColor: stats.legality.isLegal ? '#dcecd8' : '#f8d7d0',
            borderColor: stats.legality.isLegal ? '#2f6e3a' : '#9e2a1e',
          }}
          title={
            stats.legality.isLegal
              ? 'Legal 100-card Commander deck'
              : stats.legality.issues.join(' • ')
          }
        >
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
            {stats.legality.isLegal ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 text-[#9e2a1e] shrink-0" />
            )}
            <span className="truncate">Legality</span>
          </div>
          <div
            className={`font-arena text-sm font-black mt-1 leading-tight ${
              stats.legality.isLegal ? 'text-[#1e4d26]' : 'text-[#7a1d14]'
            }`}
          >
            {stats.legality.isLegal ? 'LEGAL' : 'NOT LEGAL'}
          </div>
          <div className="text-[11px] text-[#4a3518] truncate mt-0.5">
            {stats.legality.isLegal ? '100-card EDH' : stats.legality.issues[0]}
          </div>
        </div>

        {/* Estimated Commander Bracket (Clickable Pull-Down) */}
        <button
          type="button"
          onClick={() => setBracketOpen((v) => !v)}
          aria-expanded={bracketOpen}
          className="rounded-[3px] p-2.5 border flex flex-col justify-between min-w-0 text-left cursor-pointer transition-all hover:brightness-95"
          style={{
            backgroundColor: bStyle.bg,
            borderColor: bStyle.border,
          }}
          title="Click to see why this Commander Bracket was chosen"
        >
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center justify-between gap-1 w-full">
            <span className="flex items-center gap-1 min-w-0">
              <Gauge className="w-3.5 h-3.5 shrink-0" style={{ color: bStyle.text }} />
              <span className="truncate">Est. Bracket</span>
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 transition-transform ${bracketOpen ? 'rotate-180' : ''}`}
              style={{ color: bStyle.text }}
            />
          </div>
          <div className="font-arena text-sm font-black mt-1 leading-tight" style={{ color: bStyle.text }}>
            Bracket {stats.bracket.level}
          </div>
          <div className="text-[11px] font-semibold truncate mt-0.5 w-full" style={{ color: bStyle.text }}>
            {stats.bracket.name}
            {stats.bracket.gameChangers.length > 0 ? ` • ${stats.bracket.gameChangers.length} GC` : ' • Why?'}
          </div>
        </button>

        {/* Salt Score */}
        <div
          className="rounded-[3px] p-2.5 border flex flex-col justify-between min-w-0"
          style={{
            backgroundColor: sStyle.bg,
            borderColor: sStyle.border,
          }}
          title={
            stats.topSaltyCards.length > 0
              ? `Top salty cards: ${stats.topSaltyCards.map((c) => `${c.name} (${c.score})`).join(', ')}`
              : 'Low-salt casual list'
          }
        >
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
            <Flame className="w-3.5 h-3.5 shrink-0" style={{ color: sStyle.text }} />
            <span className="truncate">Salt Score</span>
          </div>
          <div className="font-mono-num text-base font-black mt-0.5 leading-tight" style={{ color: sStyle.text }}>
            {stats.saltScore.toFixed(2)}
          </div>
          <div className="text-[11px] font-semibold truncate mt-0.5" style={{ color: sStyle.text }}>
            {stats.saltRating}
          </div>
        </div>

        {/* Deck Size */}
        <div className="parch-inset p-2.5 flex flex-col justify-between min-w-0">
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] truncate">
            Deck Size
          </div>
          <div className={`text-base font-mono-num font-bold mt-0.5 ${stats.totalCards === 100 ? 'text-[#2f6e3a]' : 'text-[#8a5a10]'}`}>
            {stats.totalCards} <span className="text-xs font-normal text-[#5a4325]">/ 100</span>
          </div>
          <div className="text-[11px] text-[#5a4325] truncate">
            {stats.commanderCount} Cmdr • {stats.mainboardCount} Main
          </div>
        </div>

        {/* Avg Mana Value */}
        <div className="parch-inset p-2.5 flex flex-col justify-between min-w-0">
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] truncate">
            Avg Mana Value
          </div>
          <div className="text-base font-mono-num font-bold text-[#2b5276] mt-0.5">
            {stats.avgCmc.toFixed(2)}
          </div>
          <div className="text-[11px] text-[#5a4325] font-mono-num truncate">
            {stats.avgCmcWithLands.toFixed(2)} w/ Lands
          </div>
        </div>

        {/* Lands / Spells */}
        <div className="parch-inset p-2.5 flex flex-col justify-between min-w-0">
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] truncate">
            Lands / Spells
          </div>
          <div className="text-base font-mono-num font-bold text-[#2a1c0d] mt-0.5">
            {stats.landCount} <span className="text-xs font-normal text-[#5a4325]">/ {stats.nonLandCount}</span>
          </div>
          <div className="text-[11px] text-[#5a4325] truncate">
            Peak {stats.highestCmc} MV
          </div>
        </div>

        {/* Owned */}
        <div className="parch-inset p-2.5 flex flex-col justify-between min-w-0">
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] truncate">
            Owned ({ownPct}%)
          </div>
          <div className="text-base font-mono-num font-bold text-[#2f6e3a] mt-0.5">
            {stats.ownedCardsCount}
            {stats.missingCardsCount > 0 && (
              <span className="text-xs font-semibold text-[#9e2a1e] ml-1">
                (-{stats.missingCardsCount})
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#5a4325] truncate">
            {stats.missingCardsCount > 0 ? `${stats.missingCardsCount} missing` : 'Complete'}
          </div>
        </div>

        {/* Est. Value */}
        <div className="parch-inset p-2.5 flex flex-col justify-between min-w-0">
          <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] truncate">
            Est. Value
          </div>
          <div className="text-base font-mono-num font-bold text-[#2f6e3a] mt-0.5">
            {formatUsd(stats.estimatedValue)}
          </div>
          <div className="text-[11px] font-mono-num truncate text-[#9e2a1e]">
            {stats.missingCardsCount > 0 ? `Miss: ${formatUsd(stats.missingValue)}` : 'Card Kingdom Mkt'}
          </div>
        </div>
      </div>

      {/* Expandable Commander Bracket Explanation Pull-Down */}
      {bracketOpen && (
        <div
          className="rounded-[3px] border p-4 space-y-3.5 bg-[#fbf3dc]"
          style={{ borderColor: bStyle.border }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#a9874f]/60 pb-2.5">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="px-2 py-0.5 rounded-[2px] text-[11px] font-arena font-black uppercase border"
                  style={{
                    backgroundColor: bStyle.bg,
                    borderColor: bStyle.border,
                    color: bStyle.text,
                  }}
                >
                  Bracket {stats.bracket.level} — {stats.bracket.name}
                </span>
                <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                  WHY THIS BRACKET WAS CHOSEN
                </span>
                <a
                  href={WOTC_BRACKETS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2b5276] hover:underline"
                >
                  Official WotC Rules
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <p className="text-sm text-[#2a1c0d] leading-snug">
                {stats.bracket.summaryExplanation}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBracketOpen(false)}
              className="text-xs font-semibold text-[#5a4325] hover:text-[#2a1606] hover:underline cursor-pointer shrink-0"
            >
              Hide Details
            </button>
          </div>

          {/* Detected Bracket Triggers in This Deck (with links to live open lists) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {[
              {
                label: 'Game Changers',
                listUrl: 'https://scryfall.com/search?q=is%3Agamechanger',
                listSource: 'Scryfall list',
                count: stats.bracket.gameChangers.length,
                items: stats.bracket.gameChangers.map((name) => ({
                  label: stats.bracket.fastManaGameChangers?.includes(name)
                    ? `${name} (Fast Mana)`
                    : name,
                  url: scryfallCardUrl(name),
                })),
                empty: 'None detected',
              },
              {
                label: 'Extra Turns',
                listUrl: 'https://scryfall.com/search?q=otag%3Aextra-turn+f%3Acommander',
                listSource: 'Scryfall list',
                count: stats.bracket.extraTurnsCount,
                items: stats.bracket.extraTurnCards.map((name) => ({
                  label: name,
                  url: scryfallCardUrl(name),
                })),
                empty: 'None detected',
              },
              {
                label: 'Mass Land Denial',
                listUrl: 'https://scryfall.com/search?q=otag%3Amass-land-denial+f%3Acommander',
                listSource: 'Scryfall list',
                count: stats.bracket.mldCount,
                items: stats.bracket.mldCards.map((name) => ({
                  label: name,
                  url: scryfallCardUrl(name),
                })),
                empty: 'None detected',
              },
              {
                label: 'Two-Card Combos',
                listUrl: 'https://commanderspellbook.com/search/?q=cards%3D2',
                listSource: 'Spellbook list',
                count: stats.bracket.twoCardCombosCount,
                items: stats.bracket.twoCardCombos.map((combo) => ({
                  label: combo.cards.join(' + '),
                  url: combo.url,
                })),
                empty: 'None verified',
              },
              {
                label: 'Non-Land Tutors',
                listUrl: 'https://scryfall.com/search?q=otag%3Atutor+-otag%3Atutor-land+f%3Acommander',
                listSource: 'Scryfall list',
                count: stats.bracket.tutorsCount,
                items: stats.bracket.tutorCards.map((name) => ({
                  label: name,
                  url: scryfallCardUrl(name),
                })),
                empty: 'None detected',
              },
            ].map((sig) => (
              <div
                key={sig.label}
                className={`rounded-[2px] border p-2.5 flex flex-col justify-between gap-1.5 ${
                  sig.count > 0
                    ? 'bg-[#f6e3b0]/70 border-[#8a6518]'
                    : 'bg-[#f2e5c3]/50 border-[#a9874f]/60'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <a
                      href={sig.listUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`View full ${sig.label} list (${sig.listSource})`}
                      className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#2b5276] hover:underline flex items-center gap-1 min-w-0"
                    >
                      <span className="truncate">{sig.label}</span>
                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                    </a>
                    <span
                      className={`font-mono-num text-xs font-black shrink-0 ${
                        sig.count > 0 ? 'text-[#7a1d14]' : 'text-[#5a4325]'
                      }`}
                    >
                      {sig.count}
                    </span>
                  </div>
                  {sig.items.length > 0 ? (
                    <ul className="text-[11px] text-[#2a1c0d] space-y-0.5 max-h-24 overflow-y-auto pr-1">
                      {sig.items.map((item, idx) => (
                        <li key={`${item.label}-${idx}`} className="truncate">
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={item.label}
                            className="font-semibold text-[#2a1c0d] hover:text-[#2b5276] hover:underline"
                          >
                            • {item.label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="text-[11px] italic text-[#7c623d]">{sig.empty}</div>
                  )}
                </div>
                <a
                  href={sig.listUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[10px] font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1 pt-1 border-t border-[#a9874f]/35"
                >
                  View full {sig.listSource}
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
            ))}
          </div>

          {/* Verified Combo Explanations (from Commander Spellbook) */}
          {stats.bracket.twoCardCombos.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  VERIFIED TWO-CARD COMBO EXPLANATIONS (COMMANDER SPELLBOOK)
                </span>
                <a
                  href="https://commanderspellbook.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[10px] font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1"
                >
                  Commander Spellbook
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>
              <div className="space-y-2">
                {stats.bracket.twoCardCombos.map((combo) => {
                  const tagLabel =
                    combo.bracketTag === 'R' || combo.bracketTag === 'E'
                      ? 'Early-Game (Bracket 4+)'
                      : combo.bracketTag === 'S'
                        ? 'Two-Card Infinite (Bracket 4+)'
                        : 'Casual / Precon Synergy';
                  const tagStyle =
                    combo.bracketTag === 'R' || combo.bracketTag === 'E' || combo.bracketTag === 'S'
                      ? 'bg-[#f8d7d0] border-[#9e2a1e] text-[#7a1d14]'
                      : 'bg-[#dcecd8] border-[#2f6e3a] text-[#1e4d26]';
                  return (
                    <div
                      key={combo.id || combo.cards.join('+')}
                      className="rounded-[2px] border border-[#a9874f] bg-[#f4e7c6]/80 p-3 space-y-1.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="font-arena text-xs text-[#2a1606]">
                            {combo.cards.join(' + ')}
                          </strong>
                          <span
                            className={`px-1.5 py-0.5 rounded-[2px] border text-[10px] font-bold ${tagStyle}`}
                          >
                            {tagLabel}
                          </span>
                        </div>
                        <a
                          href={combo.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1"
                        >
                          View Combo
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                      {combo.produces.length > 0 && (
                        <div className="text-[11px] text-[#5a4325]">
                          <strong>Result:</strong> {combo.produces.join(', ')}
                        </div>
                      )}
                      {combo.description && (
                        <p className="text-[11px] text-[#2a1c0d] whitespace-pre-line leading-relaxed">
                          {combo.description}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 1–5 Bracket Reference Scale */}
          <div className="space-y-1 pt-1">
            <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
              COMMANDER BRACKET THRESHOLDS (1–5)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-1.5">
              {BRACKET_GUIDE.map((b) => {
                const active = b.level === stats.bracket.level;
                const st = BRACKET_STYLES[b.level];
                return (
                  <div
                    key={b.level}
                    className={`rounded-[2px] border px-2.5 py-2 text-[11px] leading-snug ${
                      active ? 'ring-2 ring-[#5a4012] shadow-sm' : 'opacity-75'
                    }`}
                    style={{
                      backgroundColor: active ? st.bg : '#f4e7c6',
                      borderColor: active ? st.border : '#c4a872',
                    }}
                  >
                    <div className="font-arena text-[10px] font-black uppercase" style={{ color: st.text }}>
                      {active ? '▶ ' : ''}B{b.level}: {b.name}
                    </div>
                    <div className="text-[#3d2b14] mt-0.5">{b.criteria}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Bracket / Salt / Legality Details Strip */}
      {(stats.bracket.reasons.length > 0 || stats.topSaltyCards.length > 0 || !stats.legality.isLegal) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-[#4a3518] bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-3 py-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span>
              <strong className="font-arena text-[11px] text-[#2a1606]">BRACKET {stats.bracket.level}:</strong>{' '}
              {stats.bracket.reasons.join(' • ')}
            </span>
            {stats.topSaltyCards.length > 0 && (
              <span>
                <strong className="font-arena text-[11px] text-[#7a1d14]">SALTIEST:</strong>{' '}
                {stats.topSaltyCards
                  .slice(0, 4)
                  .map((c) => `${c.name} (${c.score})`)
                  .join(', ')}
              </span>
            )}
            {!stats.legality.isLegal && (
              <span className="text-[#9e2a1e] font-semibold">
                <strong className="font-arena text-[11px]">ISSUES:</strong>{' '}
                {stats.legality.issues.join(' • ')}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBracketOpen((v) => !v)}
            className="text-[11px] font-arena font-bold text-[#2b5276] hover:underline flex items-center gap-0.5 cursor-pointer shrink-0"
          >
            <span>{bracketOpen ? 'Hide Bracket Breakdown' : 'Why Bracket ' + stats.bracket.level + '?'}</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${bracketOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
      )}

      {/* Collapsible Detailed Analytics Toggle (keeps cards immediately visible!) */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={toggleAnalytics}
          aria-expanded={analyticsOpen}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-[3px] bg-[#fbf3dc]/90 hover:bg-[#fff7df] border border-[#a9874f] text-left transition-colors cursor-pointer"
        >
          <span className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#7a5428] shrink-0" />
            <span>Detailed Analytics (Mana Curve, Color Pips, Types &amp; Roles)</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-arena font-bold text-[#2b5276] shrink-0">
            <span>{analyticsOpen ? 'Hide' : 'Show'}</span>
            <ChevronDown
              className={`w-4 h-4 transition-transform ${analyticsOpen ? 'rotate-180' : ''}`}
            />
          </span>
        </button>
      </div>

      {/* Row 2: Archidekt-Style Deck Stats (Cost & Production Bars -> 6 Color Cards -> Overall Curve -> Curve By) */}
      {analyticsOpen && (
      <>
      <div className="space-y-4 pt-1">
        {/* Top Stacked Mana Bars: Cost & Production */}
        <div className="space-y-2.5">
          <ManaRatioBar label="Cost" segments={costBarSegments} unit="pips" />
          <ManaRatioBar label="Production" segments={prodBarSegments} unit="mana" />
        </div>

        {/* 6-Column Per-Color Cost & Production Breakdown Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {colorStats.map((c) => {
            const isInactive = c.pips === 0 && c.mana === 0;
            return (
              <div
                key={c.code}
                className={`parch-inset p-3 flex flex-col items-center gap-2.5 min-w-0 transition-opacity ${
                  isInactive ? 'opacity-50' : ''
                }`}
              >
                {/* Large Mana Emblem */}
                <div
                  className="w-11 h-11 rounded-full border-2 shadow-sm flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: c.emblemBg,
                    borderColor: c.emblemBorder,
                  }}
                  title={c.name}
                >
                  <ManaGlyphIcon code={c.code} className="w-6 h-6" color={c.glyphColor} />
                </div>

                {/* Cost Bar + Pips / Cards */}
                <div className="w-full space-y-1">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                    Cost
                  </div>
                  <div className="h-6 w-full rounded-[3px] bg-[#e6d5ad] border border-[#a9874f] relative overflow-hidden flex items-center justify-center">
                    {c.costPct > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 rounded-r-[2px] border-r border-black/20 transition-all"
                        style={{
                          width: `${c.costPct}%`,
                          backgroundColor: c.barFill,
                        }}
                      />
                    )}
                    <span className="relative z-10 px-1.5 py-0.5 rounded-[2px] bg-[#fbf3dc]/92 border border-[#a9874f]/80 font-mono-num text-[11px] font-bold text-[#2a1c0d] leading-none">
                      {c.costPct}%
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-num text-[#5a4325] text-center truncate">
                    {c.pips} pips - {c.pipCards} {c.pipCards === 1 ? 'card' : 'cards'}
                  </div>
                </div>

                {/* Production Bar + Mana / Cards */}
                <div className="w-full space-y-1">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                    Production
                  </div>
                  <div className="h-6 w-full rounded-[3px] bg-[#e6d5ad] border border-[#a9874f] relative overflow-hidden flex items-center justify-center">
                    {c.prodPct > 0 && (
                      <div
                        className="absolute inset-y-0 left-0 rounded-r-[2px] border-r border-black/20 transition-all"
                        style={{
                          width: `${c.prodPct}%`,
                          backgroundColor: c.barFill,
                        }}
                      />
                    )}
                    <span className="relative z-10 px-1.5 py-0.5 rounded-[2px] bg-[#fbf3dc]/92 border border-[#a9874f]/80 font-mono-num text-[11px] font-bold text-[#2a1c0d] leading-none">
                      {c.prodPct}%
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-num text-[#5a4325] text-center truncate">
                    {c.mana} mana - {c.sourceCards} {c.sourceCards === 1 ? 'card' : 'cards'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Full-Width Overall Mana Curve (0..8+) */}
        <div className="parch-inset p-3.5 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="font-arena text-sm font-bold text-[#2a1606] leading-tight">
                Avg Mana Value:{' '}
                <span className="font-mono-num text-[#2b5276]">{stats.avgCmc.toFixed(2)}</span>
              </div>
              <div className="text-xs font-mono-num text-[#5a4325] mt-0.5">
                Total Mana Value: {stats.totalManaValue.toFixed(2)}
              </div>
            </div>
            <div className="text-[11px] font-mono-num text-[#5a4325] bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2.5 py-1">
              Peak: <strong className="text-[#2a1c0d]">{stats.highestCmc} MV</strong> •{' '}
              <strong className="text-[#2a1c0d]">{stats.nonLandCount}</strong> Spells /{' '}
              <strong className="text-[#2a1c0d]">{stats.landCount}</strong> Lands
            </div>
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-end justify-between gap-2 sm:gap-4 h-32 pt-4 px-2 sm:px-6 border-b border-[#a9874f]">
              {stats.manaCurve.map((bucket) => {
                const heightPct =
                  bucket.count > 0 ? Math.max(10, Math.round((bucket.count / maxCurve) * 100)) : 0;
                return (
                  <div
                    key={bucket.cmc}
                    className="flex-1 flex flex-col items-center justify-end h-full gap-1 min-w-0"
                    title={`Mana Value ${bucket.cmc}: ${bucket.count} spell${bucket.count === 1 ? '' : 's'}`}
                  >
                    <span className="text-[11px] font-mono-num font-bold text-[#2a1c0d] leading-none h-3.5 flex items-end">
                      {bucket.count > 0 ? bucket.count : ''}
                    </span>
                    <div className="w-full flex-1 flex items-end justify-center">
                      {bucket.count > 0 && (
                        <div
                          className="w-full max-w-[44px] rounded-t-[3px] border border-[#70440c] shadow-xs transition-all"
                          style={{
                            height: `${heightPct}%`,
                            background: 'linear-gradient(180deg, #e89b2d 0%, #c66f14 100%)',
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-2 sm:gap-4 px-2 sm:px-6">
              {stats.manaCurve.map((bucket) => (
                <span
                  key={bucket.cmc}
                  className="flex-1 text-center text-xs font-mono-num font-bold text-[#4a2c0c]"
                >
                  {bucket.cmc}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Mana Curve By Dropdown + 6-Column Mini Curve Cards */}
        <div className="space-y-2.5">
          <div className="space-y-1">
            <label
              htmlFor="deck-mana-curve-by"
              className="block font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c]"
            >
              Mana curve by
            </label>
            <select
              id="deck-mana-curve-by"
              value={curveGroupBy}
              onChange={(e) => setCurveGroupBy(e.target.value as 'color' | 'type')}
              className="parch-input w-full px-3 py-1.5 text-sm font-semibold cursor-pointer"
            >
              <option value="color">Color</option>
              <option value="type">Card Type</option>
            </select>
          </div>

          {curveGroupBy === 'color' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {MANA_STAT_META.map((m) => (
                <MiniCurveCard
                  key={m.code}
                  title={m.spellLabel}
                  buckets={stats.manaCurveByColor[m.code]}
                  barColor={m.barFill}
                  barBorder={m.barBorder}
                  icon={
                    <span
                      className="w-4 h-4 rounded-full border flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: m.emblemBg,
                        borderColor: m.emblemBorder,
                      }}
                    >
                      <ManaGlyphIcon code={m.code} className="w-2.5 h-2.5" color={m.glyphColor} />
                    </span>
                  }
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {TYPE_META.filter((tm) => stats.manaCurveByType[tm.key]).map((tm) => (
                <MiniCurveCard
                  key={tm.key}
                  title={tm.label}
                  buckets={stats.manaCurveByType[tm.key]}
                  barColor={tm.color}
                  barBorder="#2a1c0d"
                  icon={
                    <span
                      className="w-3 h-3 rounded-full border border-black/30 shrink-0"
                      style={{ backgroundColor: tm.color }}
                    />
                  }
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Row 3: Compact Card Types + Commander Roles Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {/* Card Type Breakdown */}
        <div className="parch-inset p-3 space-y-2 min-w-0">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#4a2c0c] flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-[#7a5428]" />
            CARD TYPES
          </div>
          <div className="h-2.5 rounded-full overflow-hidden flex bg-[#d8c49a] border border-[#8a682a]">
            {TYPE_META.map((tm) => {
              const cnt = stats.typeCounts[tm.key] || 0;
              if (cnt <= 0 || stats.totalCards <= 0) return null;
              return (
                <div
                  key={tm.key}
                  title={`${tm.label}: ${cnt}`}
                  style={{
                    width: `${(cnt / stats.totalCards) * 100}%`,
                    backgroundColor: tm.color,
                  }}
                />
              );
            })}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {TYPE_META.filter((tm) => (stats.typeCounts[tm.key] || 0) > 0).map((tm) => (
              <div key={tm.key} className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/30"
                  style={{ backgroundColor: tm.color }}
                />
                <span className="text-[#2a1c0d]">{tm.label}</span>
                <span className="font-mono-num font-bold text-[#2a1c0d]">
                  {stats.typeCounts[tm.key]}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Commander Roles */}
        <div className="parch-inset p-3 space-y-2 min-w-0">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#4a2c0c]">
            COMMANDER ROLES (EST.)
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            {roleItems.map((r) => (
              <div
                key={r.label}
                className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2 py-1.5 flex items-center justify-between gap-1 text-xs"
              >
                <span className="flex items-center gap-1 text-[#2a1c0d] truncate">
                  {r.icon}
                  <span className="truncate">{r.label}</span>
                </span>
                <span className="font-mono-num font-bold shrink-0" style={{ color: r.count > 0 ? r.color : '#8a7454' }}>
                  {r.count}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      </>
      )}
    </section>
  );
};

interface DeckCardPreviewPanelProps {
  previewCard: CardData | null;
  commanderCard: CardData | null;
  collection: Record<string, CollectionEntry>;
  onInspectCard: (card: CardData) => void;
}

/**
 * Always-visible, non-scrolling Card Preview pinned to the side of the Deck Grid.
 * Scales cleanly to fit any viewport height/aspect ratio without internal scrolling.
 */
export const DeckCardPreviewPanel: React.FC<DeckCardPreviewPanelProps> = ({
  previewCard,
  commanderCard,
  collection,
  onInspectCard,
}) => {
  const shownCard = previewCard || commanderCard;
  const shownOwn = shownCard ? getOwnershipSummary(shownCard, collection) : null;

  return (
    <aside className="arena-panel-gold p-3.5 space-y-2.5 overflow-hidden">
      <div className="flex items-center justify-between text-[11px] font-arena font-bold uppercase tracking-widest text-[#4a2c0c] border-b border-[#6e5018]/35 pb-1.5">
        <span className="flex items-center gap-1.5">
          {previewCard ? (
            <>CARD PREVIEW</>
          ) : (
            <>
              <Crown className="w-3.5 h-3.5 text-[#8a6518]" /> COMMANDER
            </>
          )}
        </span>
        {shownCard && (
          <span className="text-[#5a4325] font-mono-num font-semibold text-[11px] truncate">
            {shownCard.setCode} #{shownCard.collectorNumber}
          </span>
        )}
      </div>

      {shownCard ? (
        <>
          <div
            onClick={() => onInspectCard(shownCard)}
            className="mx-auto w-full max-w-[290px] max-h-[calc(100vh-14rem)] aspect-[488/680] rounded-lg overflow-hidden bg-[#1a1008] border-2 border-[#5c4318] shadow-[0_4px_12px_rgba(0,0,0,.5)] cursor-pointer hover:border-[#c9a24a] transition-colors flex items-center justify-center"
          >
            {shownCard.imageLarge || shownCard.imageNormal ? (
              <img
                src={shownCard.imageLarge || shownCard.imageNormal}
                alt={shownCard.name}
                className="w-full h-full object-contain"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center p-4 text-center text-sm text-[#f0e4c6]">
                {shownCard.name}
              </div>
            )}
          </div>

          <div className="space-y-1 pt-0.5">
            <div className="flex items-center justify-between gap-2">
              <div className="font-arena text-sm font-bold text-[#2a1606] truncate" title={shownCard.name}>
                {shownCard.name}
              </div>
              <ManaCost cost={shownCard.manaCost} size="xs" />
            </div>
            <div className="flex items-center justify-between text-xs text-[#5a4325]">
              <span>
                Owned: <strong className="text-[#2f6e3a]">{shownOwn?.anyPrintingTotal || 0}</strong>
                {shownOwn && shownOwn.exactTotal > 0 ? ` (${shownOwn.exactTotal} art)` : ''}
              </span>
              <span className="text-[#2f6e3a] font-mono-num font-bold">
                {formatUsd(shownCard.priceUsd ?? shownCard.priceUsdFoil)}
              </span>
            </div>
          </div>
        </>
      ) : (
        <div className="mx-auto w-full max-w-[290px] max-h-[calc(100vh-14rem)] aspect-[488/680] rounded-lg bg-[#e6d5ad] border border-dashed border-[#8a682a] flex flex-col items-center justify-center p-6 text-center gap-2 text-[#5a4325]">
          <Crown className="w-8 h-8 text-[#8a6518]/60" />
          <span className="text-sm italic">Hover any card in your deck to preview it here.</span>
        </div>
      )}
    </aside>
  );
};
