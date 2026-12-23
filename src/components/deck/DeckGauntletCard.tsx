import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Flame,
  RotateCcw,
  ShieldAlert,
  Swords,
  Trash2,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import type { DeckCardEntry, GauntletSummary } from '../../types';
import { ColorIdentityPips } from '../common/ManaCost';

interface DeckGauntletCardProps {
  report: GauntletSummary;
  deckCards: DeckCardEntry[];
  onOpenGauntlet: () => void;
  onClearReport?: () => void;
}

export function computeDeckCardSignature(cards: DeckCardEntry[]): string {
  return cards
    .filter((c) => !c.isMaybeboard && c.quantity > 0)
    .map((c) => `${c.isCommander ? 'C:' : ''}${c.card.name.toLowerCase()}#${c.quantity}`)
    .sort()
    .join('|');
}

function winRateTextColor(wr: number): string {
  if (wr >= 70) return 'text-[#1b6b3a]';
  if (wr >= 55) return 'text-[#287a45]';
  if (wr >= 45) return 'text-[#8a5d10]';
  if (wr >= 30) return 'text-[#b45309]';
  return 'text-[#a3221d]';
}

function winRateBarColor(wr: number): string {
  if (wr >= 70) return 'bg-emerald-600';
  if (wr >= 55) return 'bg-green-600';
  if (wr >= 45) return 'bg-amber-500';
  if (wr >= 30) return 'bg-orange-500';
  return 'bg-red-600';
}

function powerPillClasses(score: number): string {
  if (score >= 88) return 'bg-[#3b1557] text-[#f3e8ff] border-[#c084fc]';
  if (score >= 73) return 'bg-[#1a402b] text-[#ecfdf5] border-[#4ade80]';
  if (score >= 54) return 'bg-[#1b3557] text-[#eff6ff] border-[#60a5fa]';
  if (score >= 36) return 'bg-[#4d3515] text-[#fffbeb] border-[#f59e0b]';
  return 'bg-[#4f1b1b] text-[#fef2f2] border-[#f87171]';
}

export const DeckGauntletCard: React.FC<DeckGauntletCardProps> = ({
  report,
  deckCards,
  onOpenGauntlet,
  onClearReport,
}) => {
  const [expanded, setExpanded] = useState(false);

  const isStale = useMemo(() => {
    if (!report.deckCardSignature) return false;
    return computeDeckCardSignature(deckCards) !== report.deckCardSignature;
  }, [report.deckCardSignature, deckCards]);

  const sortedArchetypes = useMemo(
    () => [...(report.archetypes || [])].sort((a, b) => b.winRate - a.winRate || b.wins - a.wins),
    [report.archetypes]
  );

  return (
    <div className="arena-panel-gold p-3.5 sm:p-4 space-y-3">
      {/* Top Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#b99655]/60">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 font-arena text-xs font-black uppercase tracking-wider text-[#3a2007]">
            <BarChart3 className="w-4 h-4 text-[#8a5d10]" />
            Simulated Power Gauntlet
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[2px] border text-[11px] font-arena font-bold ${powerPillClasses(report.powerScore)}`}
          >
            <Award className="w-3 h-3" />
            Power {report.powerScore}/100 · B{report.estimatedBracket}
          </span>
          <span className="text-[11px] text-[#5a4325] font-medium">
            {report.completedGames} battles
            {report.completedAt
              ? ` · ${new Date(report.completedAt).toLocaleDateString()}`
              : ''}
          </span>
          {isStale && (
            <span
              title="Cards were added or removed since this Gauntlet was run"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[2px] bg-amber-100 border border-amber-400 text-[10px] font-semibold text-amber-900"
            >
              <AlertTriangle className="w-3 h-3" />
              Deck edited since run
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="px-2.5 py-1 rounded-[2px] border border-[#a9874f] bg-[#f7edd2] hover:bg-[#ecdcb2] text-[11px] font-semibold text-[#3f2509] flex items-center gap-1 cursor-pointer"
          >
            <Swords className="w-3 h-3 text-[#8a5d10]" />
            <span>{expanded ? 'Hide Matchups' : `All ${sortedArchetypes.length} Matchups`}</span>
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={onOpenGauntlet}
            className="px-2.5 py-1 rounded-[2px] border border-[#6e5018] bg-[#3b250e] hover:bg-[#4e3214] text-[11px] font-arena font-bold text-[#f3dc8f] flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{isStale ? 'Re-Run' : 'Full Report'}</span>
          </button>
          {onClearReport && (
            <button
              type="button"
              onClick={onClearReport}
              title="Remove saved Gauntlet stats from this deck"
              className="p-1 rounded-[2px] border border-[#c5aa78] bg-[#f7edd2] hover:bg-[#f8d7d0] text-[#7a5428] hover:text-[#8f1d14] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Metrics Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        {/* Left: Core Win Rate + Telemetry */}
        <div className="lg:col-span-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
          <div className="rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-2.5">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#6d5432]">
              Win Rate (95% CI)
            </div>
            <div className="flex items-baseline gap-1.5 mt-0.5">
              <span className={`font-arena text-xl font-black ${winRateTextColor(report.effectiveWinRate)}`}>
                {report.effectiveWinRate.toFixed(1)}%
              </span>
              <span className="text-[11px] font-mono-num font-semibold text-[#4a3214]">
                {report.wins}W-{report.losses}L{report.draws > 0 ? `-${report.draws}D` : ''}
              </span>
            </div>
            <div className="text-[10px] text-[#7a603b]">
              CI: {report.ciLow.toFixed(0)}%–{report.ciHigh.toFixed(0)}% · {report.estimatedTier}
            </div>
          </div>

          <div className="rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-2.5">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#6d5432] flex items-center gap-1">
              <Flame className="w-3 h-3 text-[#b45309]" /> Win Speed
            </div>
            <div className="font-arena text-xl font-black text-[#2a1606] mt-0.5">
              {report.avgWinTurn != null ? `Turn ${report.avgWinTurn}` : '—'}
            </div>
            <div className="text-[10px] text-[#7a603b]">
              Fastest: {report.fastestWinTurn != null ? `T${report.fastestWinTurn}` : '—'} · Avg Game T{report.avgTurn}
            </div>
          </div>

          <div className="rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-2.5">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#6d5432] flex items-center gap-1">
              <Activity className="w-3 h-3 text-[#2b5276]" /> Play / Draw
            </div>
            <div className="font-arena text-base font-black text-[#2a1606] mt-0.5">
              {report.playWinRate != null ? `${report.playWinRate.toFixed(0)}%` : '—'}{' '}
              <span className="text-[#947d56] font-normal">/</span>{' '}
              {report.drawWinRate != null ? `${report.drawWinRate.toFixed(0)}%` : '—'}
            </div>
            <div className="text-[10px] text-[#7a603b]">
              {report.avgUserMulligans.toFixed(2)} avg mulls/game
            </div>
          </div>

          <div className="rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-2.5">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#6d5432] flex items-center gap-1">
              <Trophy className="w-3 h-3 text-[#8a5d10]" /> Win Margin
            </div>
            <div className="font-arena text-base font-black text-[#2a1606] mt-0.5">
              {report.avgLifeOnWin != null ? `${report.avgLifeOnWin} life` : '—'}
            </div>
            <div className="text-[10px] text-[#7a603b]">
              {report.commanderDamageWins} commander dmg win{report.commanderDamageWins === 1 ? '' : 's'}
            </div>
          </div>
        </div>

        {/* Middle: 5-Pillar Macro-Strategy Bars */}
        <div className="lg:col-span-4 rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-2.5 flex flex-col justify-between space-y-1.5">
          <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#6d5432]">
            Win Rate by Strategy Pillar
          </div>
          <div className="space-y-1.5">
            {(report.categories || []).map((cat) => (
              <div key={cat.id} className="space-y-0.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#2a1606] truncate pr-2">{cat.name}</span>
                  <span className={`font-arena font-bold shrink-0 ${winRateTextColor(cat.winRate)}`}>
                    {cat.gamesCompleted > 0 ? `${cat.winRate.toFixed(0)}%` : '—'}{' '}
                    <span className="font-mono-num text-[10px] font-normal text-[#7a603b]">
                      ({cat.wins}-{cat.losses})
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#e4d2a8] overflow-hidden">
                  <div
                    className={`h-full ${winRateBarColor(cat.winRate)}`}
                    style={{ width: `${cat.gamesCompleted > 0 ? Math.max(4, cat.winRate) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Strongest & Toughest Matchups */}
        <div className="lg:col-span-3 flex flex-col gap-2">
          <div className="flex-1 rounded-[3px] border border-emerald-300 bg-emerald-50/75 p-2 space-y-1">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-emerald-900 flex items-center gap-1">
              <TrendingUp className="w-3 h-3 text-emerald-700" />
              Best Matchups
            </div>
            <div className="flex flex-wrap gap-1">
              {(report.strengths || []).slice(0, 3).map((s) => (
                <span
                  key={s.id}
                  className="px-1.5 py-0.5 rounded-[2px] bg-white/85 border border-emerald-200 text-[10px] font-semibold text-emerald-950"
                >
                  {s.name.split(' & ')[0]} <strong className="text-emerald-800">{s.winRate.toFixed(0)}%</strong>
                </span>
              ))}
            </div>
          </div>

          <div className="flex-1 rounded-[3px] border border-red-300 bg-red-50/75 p-2 space-y-1">
            <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-red-900 flex items-center gap-1">
              <ShieldAlert className="w-3 h-3 text-red-700" />
              Toughest Matchups
            </div>
            <div className="flex flex-wrap gap-1">
              {(report.weaknesses || []).slice(0, 3).map((w) => (
                <span
                  key={w.id}
                  className="px-1.5 py-0.5 rounded-[2px] bg-white/85 border border-red-200 text-[10px] font-semibold text-red-950"
                >
                  {w.name.split(' & ')[0]} <strong className="text-red-800">{w.winRate.toFixed(0)}%</strong>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Expandable Inline 20-Archetype Grid */}
      {expanded && sortedArchetypes.length > 0 && (
        <div className="pt-2 border-t border-[#c5aa78] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {sortedArchetypes.map((arch) => (
            <div
              key={arch.id}
              title={`${arch.name} (${arch.commander}) — ${arch.description}`}
              className="rounded-[3px] border border-[#d4bd91] bg-[#fbf5e3] px-2.5 py-2 space-y-1"
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="font-semibold text-xs text-[#2a1606] truncate">{arch.name}</span>
                <span className={`font-arena text-xs font-bold shrink-0 ${winRateTextColor(arch.winRate)}`}>
                  {arch.winRate.toFixed(0)}%
                </span>
              </div>
              <div className="flex items-center justify-between gap-1 text-[10px] text-[#6d5432]">
                <span className="flex items-center gap-1 truncate">
                  <ColorIdentityPips colors={arch.colorIdentity} size="xs" />
                  <span className="truncate">{arch.commander}</span>
                </span>
                <span className="font-mono-num shrink-0 font-semibold">
                  {arch.wins}-{arch.losses}
                  {arch.draws > 0 ? `-${arch.draws}` : ''} · T{arch.avgTurn}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#e4d2a8] overflow-hidden">
                <div
                  className={`h-full ${winRateBarColor(arch.winRate)}`}
                  style={{ width: `${Math.max(4, arch.winRate)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
