import type { CommanderDeck } from '../types';
import { formatUsd, type DeckStats, type ManaCode } from './mtg';
import { extractCommanderSignals } from './commanderDeckbuilder';

export type StatsCardTheme = 'parchment' | 'ink-saver';
export type StatsCardSize = 'standard' | 'inner-sleeve';

export interface PrintStatsCardOptions {
  theme: StatsCardTheme;
  size: StatsCardSize;
  showCutGuides: boolean;
  showCommanderArt: boolean;
  showValue: boolean;
  showNotableCards: boolean;
  copies: 1 | 2;
  customNote: string;
}

export interface PrintableManaColorRow {
  code: ManaCode;
  label: string;
  bg: string;
  fg: string;
  border: string;
  pips: number;
  pipPct: number;
  sources: number;
  sourcePct: number;
}

export interface PrintableCurveBucket {
  label: string;
  count: number;
}

export interface PrintableDeckCardData {
  deckName: string;
  commanderLine: string;
  commanderArt: string;
  colorIdentity: string[];
  totalCards: number;
  isLegal: boolean;
  bracketLevel: number;
  bracketName: string;
  saltScore: number;
  saltRating: string;
  avgCmc: number;
  landCount: number;
  nonLandCount: number;
  gameChangersCount: number;
  gameChangers: string[];
  twoCardCombosCount: number;
  tutorsCount: number;
  extraTurnsCount: number;
  mldCount: number;
  curve: PrintableCurveBucket[];
  maxCurveCount: number;
  manaRows: PrintableManaColorRow[];
  typeSummary: { label: string; count: number }[];
  roles: {
    ramp: number;
    draw: number;
    removal: number;
    wipes: number;
    counterspells: number;
    tutors: number;
  };
  themes: string[];
  topSaltyCards: { name: string; score: number }[];
  estimatedValue: number;
  printedDate: string;
}

const MANA_PRINT_META: Record<
  ManaCode,
  { label: string; bg: string; fg: string; border: string }
> = {
  W: { label: 'W', bg: '#f6ecc8', fg: '#332508', border: '#a3893c' },
  U: { label: 'U', bg: '#9fd0ee', fg: '#0f2b44', border: '#2b5d8a' },
  B: { label: 'B', bg: '#b2a3bd', fg: '#201329', border: '#4e3b5c' },
  R: { label: 'R', bg: '#f0a68c', fg: '#441206', border: '#a83b24' },
  G: { label: 'G', bg: '#95c9a1', fg: '#0f3018', border: '#276638' },
  C: { label: 'C', bg: '#d4d8dc', fg: '#23272c', border: '#666e77' },
};

const MANA_ORDER: ManaCode[] = ['W', 'U', 'B', 'R', 'G', 'C'];

export function buildPrintableDeckCardData(
  deck: CommanderDeck,
  stats: DeckStats
): PrintableDeckCardData {
  const commanders = deck.cards.filter((c) => !c.isMaybeboard && c.isCommander);
  const commanderLine =
    commanders.length > 0
      ? commanders.map((c) => c.card.name).join(' & ')
      : 'No Commander Assigned';

  const commanderArt =
    deck.coverArt || commanders[0]?.card.artCrop || deck.cards[0]?.card.artCrop || '';

  // Detect strategy/theme tags from commander(s)
  const themeLabels: string[] = [];
  const seenThemes = new Set<string>();
  for (const cmd of commanders) {
    const sigs = extractCommanderSignals(cmd.card);
    for (const t of sigs.tags) {
      if (!seenThemes.has(t.label.toLowerCase())) {
        seenThemes.add(t.label.toLowerCase());
        themeLabels.push(t.label);
      }
    }
  }

  // Build 8 crisp mana curve buckets (0, 1, 2, 3, 4, 5, 6, 7+) so bars stay wide & readable on 2.5" card
  const rawCurve = stats.manaCurve || [];
  const bucketCount = (label: string) =>
    rawCurve.find((b) => b.cmc === label)?.count || 0;
  const curve: PrintableCurveBucket[] = [
    { label: '0', count: bucketCount('0') },
    { label: '1', count: bucketCount('1') },
    { label: '2', count: bucketCount('2') },
    { label: '3', count: bucketCount('3') },
    { label: '4', count: bucketCount('4') },
    { label: '5', count: bucketCount('5') },
    { label: '6', count: bucketCount('6') },
    { label: '7+', count: bucketCount('7') + bucketCount('8+') },
  ];
  const maxCurveCount = Math.max(1, ...curve.map((b) => b.count));

  // Build mana cost (pips %) vs mana production (sources %) rows
  const totalPips = MANA_ORDER.reduce((s, c) => s + (stats.manaPips[c] || 0), 0);
  const totalSources = MANA_ORDER.reduce((s, c) => s + (stats.manaSources[c] || 0), 0);
  const idSet = new Set(stats.colorIdentity.map((c) => c.toUpperCase()));

  const manaRows: PrintableManaColorRow[] = [];
  for (const code of MANA_ORDER) {
    const pips = stats.manaPips[code] || 0;
    const sources = stats.manaSources[code] || 0;
    const inIdentity = code === 'C' ? pips > 0 || sources > 0 : idSet.has(code);
    if (!inIdentity && pips === 0 && sources === 0) continue;
    const meta = MANA_PRINT_META[code];
    manaRows.push({
      code,
      label: meta.label,
      bg: meta.bg,
      fg: meta.fg,
      border: meta.border,
      pips,
      pipPct: totalPips > 0 ? Math.round((pips / totalPips) * 100) : 0,
      sources,
      sourcePct: totalSources > 0 ? Math.round((sources / totalSources) * 100) : 0,
    });
  }

  const tc = stats.typeCounts || {};
  const typeSummary = [
    { label: 'Creatures', count: tc['Creatures'] || 0 },
    { label: 'Inst/Sorc', count: (tc['Instants'] || 0) + (tc['Sorceries'] || 0) },
    { label: 'Art/Ench', count: (tc['Artifacts'] || 0) + (tc['Enchantments'] || 0) },
    { label: 'Planeswalk', count: tc['Planeswalkers'] || 0 },
    { label: 'Lands', count: stats.landCount || 0 },
  ].filter((t) => t.count > 0 || t.label === 'Lands' || t.label === 'Creatures');

  const now = new Date();
  const printedDate = `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;

  return {
    deckName: deck.name,
    commanderLine,
    commanderArt,
    colorIdentity: stats.colorIdentity,
    totalCards: stats.totalCards,
    isLegal: stats.legality.isLegal,
    bracketLevel: stats.bracket.level,
    bracketName: stats.bracket.name,
    saltScore: stats.saltScore,
    saltRating: stats.saltRating,
    avgCmc: stats.avgCmc,
    landCount: stats.landCount,
    nonLandCount: stats.nonLandCount,
    gameChangersCount: stats.bracket.gameChangers.length,
    gameChangers: stats.bracket.gameChangers,
    twoCardCombosCount: stats.bracket.twoCardCombosCount,
    tutorsCount: stats.bracket.tutorsCount,
    extraTurnsCount: stats.bracket.extraTurnsCount,
    mldCount: stats.bracket.mldCount,
    curve,
    maxCurveCount,
    manaRows,
    typeSummary,
    roles: { ...stats.roles },
    themes: themeLabels.slice(0, 3),
    topSaltyCards: stats.topSaltyCards.slice(0, 3),
    estimatedValue: stats.estimatedValue,
    printedDate,
  };
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSingleCardHtml(
  data: PrintableDeckCardData,
  options: PrintStatsCardOptions
): string {
  const isInkSaver = options.theme === 'ink-saver';
  const widthIn = options.size === 'inner-sleeve' ? '2.44in' : '2.5in';
  const heightIn = options.size === 'inner-sleeve' ? '3.44in' : '3.5in';

  const pipsHtml =
    data.colorIdentity.length > 0
      ? data.colorIdentity
          .map((c) => {
            const m = MANA_PRINT_META[(c.toUpperCase() as ManaCode) || 'C'] || MANA_PRINT_META.C;
            return `<span class="pip" style="background:${m.bg};color:${m.fg};border-color:${m.border}">${escapeHtml(m.label)}</span>`;
          })
          .join('')
      : `<span class="pip" style="background:#d4d8dc;color:#23272c;border-color:#666e77">C</span>`;

  const curveBarsHtml = data.curve
    .map((b) => {
      const pct = b.count > 0 ? Math.max(12, Math.round((b.count / data.maxCurveCount) * 100)) : 0;
      return `
        <div class="curve-col">
          <div class="curve-num">${b.count > 0 ? b.count : ''}</div>
          <div class="curve-track">
            ${b.count > 0 ? `<div class="curve-fill" style="height:${pct}%"></div>` : ''}
          </div>
          <div class="curve-lbl">${escapeHtml(b.label)}</div>
        </div>`;
    })
    .join('');

  const costSegments = data.manaRows
    .filter((r) => r.pipPct > 0)
    .map(
      (r) =>
        `<div class="mana-seg" style="width:${r.pipPct}%;background:${r.bg};color:${r.fg};border-color:${r.border}">${r.pipPct >= 14 ? escapeHtml(r.label) : ''}</div>`
    )
    .join('');

  const prodSegments = data.manaRows
    .filter((r) => r.sourcePct > 0)
    .map(
      (r) =>
        `<div class="mana-seg" style="width:${r.sourcePct}%;background:${r.bg};color:${r.fg};border-color:${r.border}">${r.sourcePct >= 14 ? escapeHtml(r.label) : ''}</div>`
    )
    .join('');

  const manaTableHtml = data.manaRows
    .map(
      (r) => `
      <div class="mana-chip">
        <span class="pip-xs" style="background:${r.bg};color:${r.fg};border-color:${r.border}">${escapeHtml(r.label)}</span>
        <span class="mono">${r.pipPct}%/${r.sourcePct}%</span>
      </div>`
    )
    .join('');

  const flags = [
    { label: 'GC', val: data.gameChangersCount, warn: data.gameChangersCount > 0 },
    { label: '2-Card', val: data.twoCardCombosCount, warn: data.twoCardCombosCount > 0 },
    { label: 'Tutors', val: data.tutorsCount, warn: false },
    { label: 'X-Turns', val: data.extraTurnsCount, warn: data.extraTurnsCount > 0 },
    { label: 'MLD', val: data.mldCount, warn: data.mldCount > 0 },
  ];

  const flagsHtml = flags
    .map(
      (f) =>
        `<span class="flag ${f.warn ? 'flag-warn' : ''}"><strong>${f.label}:</strong> ${f.val}</span>`
    )
    .join('');

  const typesHtml = data.typeSummary
    .map(
      (t) => `<div class="kv"><span>${escapeHtml(t.label)}</span><strong>${t.count}</strong></div>`
    )
    .join('');

  const rolesList = [
    { label: 'Ramp', count: data.roles.ramp },
    { label: 'Draw', count: data.roles.draw },
    { label: 'Removal', count: data.roles.removal },
    { label: 'Wipes', count: data.roles.wipes },
    { label: 'Counters', count: data.roles.counterspells },
  ];
  const rolesHtml = rolesList
    .map((r) => `<div class="kv"><span>${r.label}</span><strong>${r.count}</strong></div>`)
    .join('');

  const notableNames =
    data.gameChangers.length > 0
      ? `GC: ${data.gameChangers.slice(0, 3).join(', ')}${data.gameChangers.length > 3 ? ` +${data.gameChangers.length - 3}` : ''}`
      : data.topSaltyCards.length > 0
        ? `Spicy: ${data.topSaltyCards.slice(0, 2).map((s) => s.name).join(', ')}`
        : '';

  const themeLine =
    options.customNote.trim() ||
    (data.themes.length > 0 ? data.themes.join(' • ') : 'Commander Deck Stats');

  const artBgStyle =
    options.showCommanderArt && data.commanderArt && !isInkSaver
      ? `background-image: linear-gradient(180deg, rgba(28,16,7,0.72), rgba(28,16,7,0.88)), url('${escapeHtml(data.commanderArt)}'); background-size: cover; background-position: center 22%;`
      : '';

  return `
  <div class="card-slot ${options.showCutGuides ? 'with-guides' : ''}">
    ${
      options.showCutGuides
        ? `<span class="crop tl"></span><span class="crop tr"></span><span class="crop bl"></span><span class="crop br"></span>`
        : ''
    }
    <div class="mtg-card ${isInkSaver ? 'theme-ink' : 'theme-parchment'}" style="width:${widthIn};height:${heightIn};">
      <div class="card-frame">
        <!-- Header -->
        <div class="card-header" style="${artBgStyle}">
          <div class="header-top">
            <div class="deck-title">${escapeHtml(data.deckName)}</div>
            <div class="pips">${pipsHtml}</div>
          </div>
          <div class="commander-name">★ ${escapeHtml(data.commanderLine)}</div>
        </div>

        <!-- Body -->
        <div class="card-body">
          <!-- Rule 0 KPI Row -->
          <div class="kpi-grid">
            <div class="kpi-box">
              <div class="kpi-label">BRACKET</div>
              <div class="kpi-val">B${data.bracketLevel}</div>
              <div class="kpi-sub">${escapeHtml(data.bracketName)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">SALT</div>
              <div class="kpi-val">${data.saltScore.toFixed(1)}</div>
              <div class="kpi-sub">${escapeHtml(data.saltRating)}</div>
            </div>
            <div class="kpi-box">
              <div class="kpi-label">AVG MV</div>
              <div class="kpi-val">${data.avgCmc.toFixed(2)}</div>
              <div class="kpi-sub">${data.landCount} Lands</div>
            </div>
          </div>

          <!-- Rule 0 Flags -->
          <div class="flags-row">${flagsHtml}</div>

          <!-- Mana Curve -->
          <div class="section">
            <div class="sec-head">
              <span>MANA CURVE</span>
              <span class="mono">${data.nonLandCount} Spells</span>
            </div>
            <div class="curve-grid">${curveBarsHtml}</div>
          </div>

          <!-- Mana Cost vs Production -->
          <div class="section">
            <div class="sec-head">
              <span>MANA COST vs PRODUCTION</span>
              <span class="mono">Cost% / Prod%</span>
            </div>
            <div class="dual-bars">
              <div class="bar-line">
                <span class="bar-tag">COST</span>
                <div class="mana-bar">${costSegments || '<span class="empty-bar">—</span>'}</div>
              </div>
              <div class="bar-line">
                <span class="bar-tag">PROD</span>
                <div class="mana-bar">${prodSegments || '<span class="empty-bar">—</span>'}</div>
              </div>
            </div>
            <div class="mana-legend">${manaTableHtml}</div>
          </div>

          <!-- Types & Roles 2-Column Split -->
          <div class="split-grid">
            <div class="mini-panel">
              <div class="mini-title">TYPES</div>
              ${typesHtml}
            </div>
            <div class="mini-panel">
              <div class="mini-title">ROLES</div>
              ${rolesHtml}
            </div>
          </div>

          ${
            options.showNotableCards && notableNames
              ? `<div class="notable-line">${escapeHtml(notableNames)}</div>`
              : ''
          }
        </div>

        <!-- Footer -->
        <div class="card-footer">
          <div class="footer-theme">${escapeHtml(themeLine)}</div>
          <div class="footer-meta">
            <span>${data.totalCards} Cards${data.isLegal ? ' • Legal' : ''}${
              options.showValue ? ` • ${escapeHtml(formatUsd(data.estimatedValue))}` : ''
            }</span>
            <span>${escapeHtml(data.printedDate)}</span>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export function buildPrintableDeckStatsDocument(
  data: PrintableDeckCardData,
  options: PrintStatsCardOptions
): string {
  const cardsHtml = Array.from({ length: options.copies })
    .map(() => renderSingleCardHtml(data, options))
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(data.deckName)} — Deck Stats Card</title>
<style>
  @page {
    size: auto;
    margin: 0.35in;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #1f140a;
  }
  .sheet {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0.3in;
    padding: 0.1in;
  }
  .card-slot {
    position: relative;
    display: inline-block;
    padding: 6px;
  }
  .card-slot.with-guides .mtg-card {
    outline: 0.5pt dashed #888;
    outline-offset: 0.5pt;
  }
  .crop {
    position: absolute;
    width: 7px;
    height: 7px;
    border-color: #555;
    border-style: solid;
    pointer-events: none;
  }
  .crop.tl { top: 0; left: 0; border-width: 1pt 0 0 1pt; }
  .crop.tr { top: 0; right: 0; border-width: 1pt 1pt 0 0; }
  .crop.bl { bottom: 0; left: 0; border-width: 0 0 1pt 1pt; }
  .crop.br { bottom: 0; right: 0; border-width: 0 1pt 1pt 0; }

  .mtg-card {
    border-radius: 3mm;
    padding: 2.2mm;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .mtg-card.theme-parchment {
    background: #1b1209;
    border: 0.5pt solid #0d0804;
  }
  .mtg-card.theme-ink {
    background: #ffffff;
    border: 1.2pt solid #1f1f1f;
  }

  .card-frame {
    flex: 1;
    display: flex;
    flex-direction: column;
    border-radius: 1.8mm;
    overflow: hidden;
  }
  .theme-parchment .card-frame {
    background: #f5ebd1;
    border: 0.8pt solid #9c7933;
  }
  .theme-ink .card-frame {
    background: #ffffff;
    border: 0.6pt solid #444444;
  }

  .card-header {
    padding: 4.5pt 5.5pt 4pt;
    border-bottom: 0.8pt solid #8a682a;
  }
  .theme-parchment .card-header {
    background-color: #2f1d0e;
    color: #f6e19b;
  }
  .theme-ink .card-header {
    background: #f3f3f3;
    color: #111111;
    border-bottom-color: #333333;
  }
  .header-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4pt;
  }
  .deck-title {
    font-family: Georgia, "Times New Roman", serif;
    font-size: 8.6pt;
    font-weight: 800;
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .commander-name {
    font-size: 6.2pt;
    margin-top: 1.5pt;
    opacity: 0.92;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pips {
    display: flex;
    align-items: center;
    gap: 1.5pt;
    flex-shrink: 0;
  }
  .pip {
    width: 9.5pt;
    height: 9.5pt;
    border-radius: 50%;
    border: 0.6pt solid;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 5.8pt;
    font-weight: 800;
    line-height: 1;
  }
  .pip-xs {
    width: 7.5pt;
    height: 7.5pt;
    border-radius: 50%;
    border: 0.5pt solid;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 4.8pt;
    font-weight: 800;
    line-height: 1;
  }

  .card-body {
    flex: 1;
    padding: 4pt 5pt 3pt;
    display: flex;
    flex-direction: column;
    gap: 3.8pt;
  }

  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 3pt;
  }
  .kpi-box {
    border-radius: 1.2mm;
    padding: 2.5pt 2pt;
    text-align: center;
    border: 0.6pt solid #b29356;
  }
  .theme-parchment .kpi-box {
    background: #fcf6e5;
  }
  .theme-ink .kpi-box {
    background: #fafafa;
    border-color: #999;
  }
  .kpi-label {
    font-size: 4.8pt;
    font-weight: 800;
    letter-spacing: 0.4pt;
    color: #6b4e24;
  }
  .theme-ink .kpi-label { color: #555; }
  .kpi-val {
    font-size: 9.5pt;
    font-weight: 900;
    line-height: 1.05;
    margin-top: 0.5pt;
    color: #211206;
  }
  .theme-ink .kpi-val { color: #000; }
  .kpi-sub {
    font-size: 5pt;
    color: #5b4322;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theme-ink .kpi-sub { color: #444; }

  .flags-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 2pt;
    padding: 2pt 3pt;
    border-radius: 1mm;
    border: 0.5pt solid #c4aa74;
    background: #efe2be;
    font-size: 5.1pt;
  }
  .theme-ink .flags-row {
    background: #f5f5f5;
    border-color: #bbb;
  }
  .flag {
    color: #3d2a12;
  }
  .flag-warn {
    color: #8f1d14;
    font-weight: 700;
  }
  .theme-ink .flag { color: #222; }
  .theme-ink .flag-warn { color: #000; text-decoration: underline; }

  .section {
    border: 0.5pt solid #bfa368;
    border-radius: 1.2mm;
    padding: 2.8pt 3.5pt;
  }
  .theme-parchment .section {
    background: #fcf6e5;
  }
  .theme-ink .section {
    background: #ffffff;
    border-color: #999;
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 5pt;
    font-weight: 800;
    letter-spacing: 0.35pt;
    color: #5b3d16;
    margin-bottom: 2.5pt;
  }
  .theme-ink .sec-head { color: #222; }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  .curve-grid {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 2pt;
    align-items: end;
    height: 33pt;
  }
  .curve-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    height: 100%;
  }
  .curve-num {
    font-size: 4.8pt;
    font-weight: 700;
    height: 6pt;
    line-height: 6pt;
    color: #3d240b;
  }
  .theme-ink .curve-num { color: #111; }
  .curve-track {
    flex: 1;
    width: 100%;
    display: flex;
    align-items: flex-end;
    border-bottom: 0.6pt solid #9c7d42;
    padding: 0 1pt;
  }
  .theme-ink .curve-track { border-bottom-color: #444; }
  .curve-fill {
    width: 100%;
    border-radius: 1pt 1pt 0 0;
    background: linear-gradient(180deg, #b88a2e, #6e4c14);
  }
  .theme-ink .curve-fill {
    background: #333333;
  }
  .curve-lbl {
    font-size: 4.8pt;
    font-weight: 700;
    margin-top: 1pt;
    color: #5a4325;
  }
  .theme-ink .curve-lbl { color: #333; }

  .dual-bars {
    display: flex;
    flex-direction: column;
    gap: 2pt;
  }
  .bar-line {
    display: flex;
    align-items: center;
    gap: 3pt;
  }
  .bar-tag {
    width: 18pt;
    font-size: 4.6pt;
    font-weight: 800;
    color: #5a4325;
    flex-shrink: 0;
  }
  .theme-ink .bar-tag { color: #333; }
  .mana-bar {
    flex: 1;
    height: 8pt;
    border-radius: 1mm;
    overflow: hidden;
    display: flex;
    border: 0.5pt solid #9c7d42;
    background: #ece0c2;
  }
  .theme-ink .mana-bar {
    border-color: #666;
    background: #f0f0f0;
  }
  .mana-seg {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 4.8pt;
    font-weight: 800;
    border-right: 0.4pt solid rgba(0,0,0,0.2);
    overflow: hidden;
  }
  .mana-seg:last-child { border-right: none; }
  .empty-bar {
    width: 100%;
    text-align: center;
    font-size: 5pt;
    color: #888;
  }
  .mana-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 2.5pt 4pt;
    margin-top: 2.5pt;
  }
  .mana-chip {
    display: inline-flex;
    align-items: center;
    gap: 1.5pt;
    font-size: 4.9pt;
    color: #2a1606;
  }
  .theme-ink .mana-chip { color: #111; }

  .split-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3pt;
  }
  .mini-panel {
    border: 0.5pt solid #bfa368;
    border-radius: 1.2mm;
    padding: 2.5pt 3.5pt;
    background: #fcf6e5;
  }
  .theme-ink .mini-panel {
    background: #ffffff;
    border-color: #999;
  }
  .mini-title {
    font-size: 4.8pt;
    font-weight: 800;
    letter-spacing: 0.35pt;
    color: #5b3d16;
    border-bottom: 0.4pt solid #d4bc89;
    padding-bottom: 1pt;
    margin-bottom: 1.5pt;
  }
  .theme-ink .mini-title {
    color: #222;
    border-bottom-color: #ccc;
  }
  .kv {
    display: flex;
    justify-content: space-between;
    font-size: 5.3pt;
    line-height: 1.22;
  }

  .notable-line {
    font-size: 4.9pt;
    line-height: 1.2;
    color: #5b2217;
    background: #f7e6cf;
    border: 0.4pt solid #c69a68;
    border-radius: 1mm;
    padding: 1.8pt 3pt;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theme-ink .notable-line {
    color: #222;
    background: #f5f5f5;
    border-color: #bbb;
  }

  .card-footer {
    padding: 3pt 5pt;
    border-top: 0.7pt solid #9c7933;
    background: #ead9ae;
  }
  .theme-ink .card-footer {
    background: #f3f3f3;
    border-top-color: #555;
  }
  .footer-theme {
    font-size: 5.3pt;
    font-weight: 700;
    color: #362009;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theme-ink .footer-theme { color: #111; }
  .footer-meta {
    display: flex;
    justify-content: space-between;
    font-size: 4.8pt;
    color: #5a4325;
    margin-top: 0.8pt;
  }
  .theme-ink .footer-meta { color: #444; }

  .print-tip {
    margin-top: 0.25in;
    font-size: 8.5pt;
    color: #666;
  }
  @media print {
    .print-tip { display: none; }
  }
</style>
</head>
<body>
  <div class="sheet">${cardsHtml}</div>
  <div class="print-tip">
    Print at <strong>100% / Actual Size</strong> (disable "Fit to page") for exact standard MTG card dimensions (${widthLabel(options.size)}).
  </div>
</body>
</html>`;
}

function widthLabel(size: StatsCardSize): string {
  return size === 'inner-sleeve' ? '2.44" × 3.44" / 62 × 87.4mm' : '2.5" × 3.5" / 63.5 × 88.9mm';
}
