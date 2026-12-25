// Complete Commander Deck Visual Image Exporter (Canvas) & Printable Paper Sheet Generator.
// Works for ALL deck categories (Physical, What-If, Sandbox, Friends' Decks) and preserves
// custom proxy artwork alongside official Scryfall card art.

import type { CommanderDeck, DeckCardEntry } from '../types';
import {
  formatUsd,
  getDeckKind,
  getPrimaryCardType,
  isProxyCard,
  type DeckStats,
} from './mtg';

export type DeckExportGroupBy = 'type' | 'cmc' | 'flat';
export type DeckPrintLayout = 'checklist' | 'visual-compact' | 'visual-fullsize';
export type DeckPaperSize = 'letter' | 'a4';

export interface DeckImageExportOptions {
  groupBy: DeckExportGroupBy;
  columns: number; // 5 | 6 | 8 | 10
  showCaptions: boolean;
  expandMultiples: boolean;
  includeMaybeboard: boolean;
  format: 'png' | 'jpeg';
  quality: number; // 0.85..0.96 for jpeg
}

export interface DeckPrintSheetOptions {
  layout: DeckPrintLayout;
  groupBy: DeckExportGroupBy;
  paperSize: DeckPaperSize;
  showCheckboxes: boolean;
  showManaCost: boolean;
  showPrices: boolean;
  expandMultiples: boolean;
  includeMaybeboard: boolean;
}

export interface ExportCardGroup {
  title: string;
  totalCards: number;
  entries: DeckCardEntry[];
}

const TYPE_ORDER = [
  'Commander',
  'Creatures',
  'Planeswalkers',
  'Instants',
  'Sorceries',
  'Artifacts',
  'Enchantments',
  'Battles',
  'Lands',
  'Other',
];

function kindLabel(deck: CommanderDeck): string {
  const k = getDeckKind(deck);
  if (k === 'whatif') return 'What-If Deck';
  if (k === 'sandbox') return 'Sandbox Deck';
  if (k === 'friend') return deck.ownerName ? `Friend's Deck · ${deck.ownerName}` : "Friend's Deck";
  return 'Physical Deck';
}

export function buildExportGroups(
  deck: CommanderDeck,
  opts: { groupBy: DeckExportGroupBy; expandMultiples: boolean; includeMaybeboard: boolean }
): ExportCardGroup[] {
  const rawEntries = deck.cards.filter(
    (e) => e.quantity > 0 && (opts.includeMaybeboard || !e.isMaybeboard)
  );

  // Optionally expand multi-copy entries (e.g. 12 Forests -> 12 individual slots)
  const working: DeckCardEntry[] = opts.expandMultiples
    ? rawEntries.flatMap((e) =>
        Array.from({ length: Math.max(1, e.quantity) }, () => ({ ...e, quantity: 1 }))
      )
    : rawEntries;

  const commanders = working
    .filter((e) => e.isCommander && !e.isMaybeboard)
    .sort((a, b) => a.card.name.localeCompare(b.card.name));
  const main = working.filter((e) => !e.isCommander && !e.isMaybeboard);
  const maybe = opts.includeMaybeboard
    ? working.filter((e) => Boolean(e.isMaybeboard)).sort((a, b) => a.card.name.localeCompare(b.card.name))
    : [];

  const groups: ExportCardGroup[] = [];

  if (opts.groupBy === 'flat') {
    const allMain = [...commanders, ...main.sort((a, b) => a.card.name.localeCompare(b.card.name))];
    groups.push({
      title: 'Mainboard',
      totalCards: allMain.reduce((s, e) => s + e.quantity, 0),
      entries: allMain,
    });
  } else if (opts.groupBy === 'cmc') {
    if (commanders.length > 0) {
      groups.push({
        title: 'Commander',
        totalCards: commanders.reduce((s, e) => s + e.quantity, 0),
        entries: commanders,
      });
    }
    const lands: DeckCardEntry[] = [];
    const byCmc = new Map<number, DeckCardEntry[]>();
    for (const e of main) {
      if (getPrimaryCardType(e.card.typeLine) === 'Lands') {
        lands.push(e);
      } else {
        const mv = Math.min(7, Math.max(0, Math.floor(e.card.cmc || 0)));
        if (!byCmc.has(mv)) byCmc.set(mv, []);
        byCmc.get(mv)!.push(e);
      }
    }
    for (let mv = 0; mv <= 7; mv++) {
      const list = byCmc.get(mv);
      if (!list || list.length === 0) continue;
      list.sort((a, b) => a.card.name.localeCompare(b.card.name));
      groups.push({
        title: mv === 7 ? 'Mana Value 7+' : `Mana Value ${mv}`,
        totalCards: list.reduce((s, e) => s + e.quantity, 0),
        entries: list,
      });
    }
    if (lands.length > 0) {
      lands.sort((a, b) => a.card.name.localeCompare(b.card.name));
      groups.push({
        title: 'Lands',
        totalCards: lands.reduce((s, e) => s + e.quantity, 0),
        entries: lands,
      });
    }
  } else {
    // Group by Card Type
    const buckets = new Map<string, DeckCardEntry[]>();
    if (commanders.length > 0) buckets.set('Commander', commanders);
    for (const e of main) {
      const cat = getPrimaryCardType(e.card.typeLine);
      if (!buckets.has(cat)) buckets.set(cat, []);
      buckets.get(cat)!.push(e);
    }
    for (const cat of TYPE_ORDER) {
      const list = buckets.get(cat);
      if (!list || list.length === 0) continue;
      list.sort((a, b) => (a.card.cmc || 0) - (b.card.cmc || 0) || a.card.name.localeCompare(b.card.name));
      groups.push({
        title: cat,
        totalCards: list.reduce((s, e) => s + e.quantity, 0),
        entries: list,
      });
    }
  }

  if (maybe.length > 0) {
    groups.push({
      title: 'Maybeboard',
      totalCards: maybe.reduce((s, e) => s + e.quantity, 0),
      entries: maybe,
    });
  }

  return groups;
}

/** Resolves a card image URL into a CORS-safe same-origin URL when needed for Canvas export. */
function toCanvasSafeImageUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (clean.startsWith('/') || clean.startsWith('data:') || clean.startsWith('blob:')) {
    return clean;
  }
  try {
    const u = new URL(clean);
    if (u.hostname === 'cards.scryfall.io' || u.hostname === 'c1.scryfall.com') {
      return `/api/scryfall-image?url=${encodeURIComponent(clean)}`;
    }
  } catch {
    // fallback
  }
  return clean;
}

function loadCanvasImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const safeUrl = toCanvasSafeImageUrl(url);
    if (!safeUrl) {
      resolve(null);
      return;
    }
    const img = new Image();
    if (!safeUrl.startsWith('/') && !safeUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    const timer = window.setTimeout(() => resolve(null), 15000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = safeUrl;
  });
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

const PIP_COLORS: Record<string, { bg: string; fg: string }> = {
  W: { bg: '#f8f3dc', fg: '#2b2416' },
  U: { bg: '#9fd0f5', fg: '#0c2d48' },
  B: { bg: '#b8adb6', fg: '#171216' },
  R: { bg: '#f29e82', fg: '#3d1007' },
  G: { bg: '#9bd1aa', fg: '#0e361c' },
  C: { bg: '#cfc9c4', fg: '#1e1c1a' },
};

export async function renderFullDeckImage(
  deck: CommanderDeck,
  stats: DeckStats,
  opts: DeckImageExportOptions,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> {
  const groups = buildExportGroups(deck, {
    groupBy: opts.groupBy,
    expandMultiples: opts.expandMultiples,
    includeMaybeboard: opts.includeMaybeboard,
  });

  // Deduplicate image URLs to fetch (plus cover art for header backdrop)
  const uniqueUrls = new Set<string>();
  for (const g of groups) {
    for (const e of g.entries) {
      const u = e.card.imageNormal || e.card.imageLarge || e.card.imageSmall || '';
      if (u) uniqueUrls.add(u);
    }
  }
  const coverUrl =
    deck.coverArt ||
    deck.cards.find((c) => c.isCommander)?.card.artCrop ||
    deck.cards[0]?.card.artCrop ||
    '';
  if (coverUrl) uniqueUrls.add(coverUrl);

  const urlList = [...uniqueUrls];
  const imgMap = new Map<string, HTMLImageElement | null>();
  let loaded = 0;
  onProgress?.(0, urlList.length);

  // Controlled parallel image fetching (8 at a time so browser & Scryfall stay fast & happy)
  const CONCURRENCY = 8;
  let cursor = 0;
  async function worker() {
    while (cursor < urlList.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const u = urlList[idx];
      const img = await loadCanvasImage(u);
      imgMap.set(u, img);
      loaded++;
      onProgress?.(loaded, urlList.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urlList.length) }, () => worker()));

  if (signal?.aborted) {
    throw new Error('Cancelled');
  }

  // Layout Geometry
  const cols = Math.max(4, Math.min(10, opts.columns || 6));
  const padX = 48;
  const gapX = cols >= 8 ? 16 : 22;
  const gapY = cols >= 8 ? 18 : 24;
  const canvasW = 1920;
  const innerW = canvasW - padX * 2;
  const cardW = Math.floor((innerW - gapX * (cols - 1)) / cols);
  const cardH = Math.round(cardW * 1.396); // Exact MTG 2.5 : 3.5 ratio
  const captionH = opts.showCaptions ? 34 : 0;
  const cellH = cardH + captionH;

  const headerH = 228;
  const sectionHeaderH = 54;
  const sectionBottomGap = 32;
  const footerH = 72;

  let totalH = headerH + 30;
  for (const g of groups) {
    const rows = Math.ceil(g.entries.length / cols);
    totalH += sectionHeaderH + rows * cellH + Math.max(0, rows - 1) * gapY + sectionBottomGap;
  }
  totalH += footerH;

  // Browser canvas max height guard (most browsers cap at ~16384-32767px)
  const MAX_CANVAS_H = 16000;
  const scaleFactor = totalH > MAX_CANVAS_H ? MAX_CANVAS_H / totalH : 1;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(canvasW * scaleFactor);
  canvas.height = Math.round(totalH * scaleFactor);

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');

  ctx.scale(scaleFactor, scaleFactor);

  // 1. Rich Dark Parchment/Walnut Backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, 0, totalH);
  bgGrad.addColorStop(0, '#1e140b');
  bgGrad.addColorStop(0.5, '#171009');
  bgGrad.addColorStop(1, '#120b06');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, canvasW, totalH);

  // 2. Hero Header Banner with Commander Art Backdrop
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, canvasW, headerH);
  ctx.clip();

  const coverImg = coverUrl ? imgMap.get(coverUrl) : null;
  if (coverImg && coverImg.naturalWidth > 0) {
    const scale = Math.max(canvasW / coverImg.naturalWidth, headerH / coverImg.naturalHeight);
    const dw = coverImg.naturalWidth * scale;
    const dh = coverImg.naturalHeight * scale;
    ctx.globalAlpha = 0.34;
    ctx.drawImage(coverImg, (canvasW - dw) / 2, (headerH - dh) * 0.25, dw, dh);
    ctx.globalAlpha = 1;
  }
  const hdrGrad = ctx.createLinearGradient(0, 0, canvasW, headerH);
  hdrGrad.addColorStop(0, 'rgba(20, 12, 6, 0.92)');
  hdrGrad.addColorStop(0.55, 'rgba(26, 16, 8, 0.72)');
  hdrGrad.addColorStop(1, 'rgba(18, 11, 5, 0.94)');
  ctx.fillStyle = hdrGrad;
  ctx.fillRect(0, 0, canvasW, headerH);
  ctx.restore();

  // Gold bottom border under header
  ctx.fillStyle = '#c9a24a';
  ctx.fillRect(0, headerH - 3, canvasW, 3);

  // Deck Category Badge
  const badgeText = kindLabel(deck).toUpperCase();
  ctx.font = '800 16px system-ui, -apple-system, sans-serif';
  const badgeW = ctx.measureText(badgeText).width + 28;
  roundRect(ctx, padX, 28, badgeW, 30, 6);
  ctx.fillStyle = '#c9a24a';
  ctx.fill();
  ctx.fillStyle = '#1f130a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, padX + 14, 44);

  // Color Identity Pips right next to category badge
  const colors = stats.colorIdentity.length > 0 ? stats.colorIdentity : ['C'];
  let pipX = padX + badgeW + 18;
  for (const col of colors) {
    const pc = PIP_COLORS[col] || PIP_COLORS.C;
    ctx.beginPath();
    ctx.arc(pipX + 13, 43, 13, 0, Math.PI * 2);
    ctx.fillStyle = pc.bg;
    ctx.fill();
    ctx.strokeStyle = '#6e5018';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = pc.fg;
    ctx.font = '800 14px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(col, pipX + 13, 44);
    pipX += 32;
  }

  // Deck Title
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8e6b8';
  ctx.font = '900 46px Georgia, "Times New Roman", serif';
  ctx.fillText(deck.name.slice(0, 56), padX, 102);

  // Commander Subtitle
  const cmdNames = deck.cards
    .filter((c) => c.isCommander && !c.isMaybeboard)
    .map((c) => c.card.name)
    .join(' & ');
  ctx.fillStyle = '#d4bc8c';
  ctx.font = '600 22px Georgia, serif';
  ctx.fillText(cmdNames ? `Commander: ${cmdNames}` : 'Commander Deck', padX, 150);

  // Stats Pills Row at bottom of Header
  const statPills = [
    `${stats.totalCards} Cards`,
    `Bracket ${stats.bracket.level}`,
    `Avg MV ${stats.avgCmc.toFixed(2)}`,
    `Salt ${stats.saltScore.toFixed(1)}`,
    `Value ${formatUsd(stats.estimatedValue)}`,
  ];
  if (deck.gauntletReport) {
    statPills.push(
      `Gauntlet Power ${deck.gauntletReport.powerScore}/100 (${deck.gauntletReport.effectiveWinRate.toFixed(0)}% WR)`
    );
  }

  let pillX = padX;
  ctx.font = '700 16px system-ui, -apple-system, sans-serif';
  for (const sp of statPills) {
    const pw = ctx.measureText(sp).width + 26;
    roundRect(ctx, pillX, 176, pw, 32, 6);
    ctx.fillStyle = 'rgba(201, 162, 74, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(201, 162, 74, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#f5dfa0';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(sp, pillX + 13, 193);
    pillX += pw + 12;
  }

  // 3. Draw All Sections & Cards
  let curY = headerH + 30;
  for (const group of groups) {
    // Section Header Bar
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f3dc8f';
    ctx.font = '800 24px Georgia, serif';
    const secLabel = `${group.title.toUpperCase()} (${group.totalCards})`;
    ctx.fillText(secLabel, padX, curY + 20);
    const labelW = ctx.measureText(secLabel).width;

    // Gold divider line to right of section title
    ctx.strokeStyle = 'rgba(201, 162, 74, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX + labelW + 18, curY + 20);
    ctx.lineTo(canvasW - padX, curY + 20);
    ctx.stroke();

    curY += sectionHeaderH;

    group.entries.forEach((entry, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = padX + col * (cardW + gapX);
      const y = curY + row * (cellH + gapY);

      // Card drop shadow + rounded card frame
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 5;
      roundRect(ctx, x, y, cardW, cardH, Math.max(8, Math.round(cardW * 0.045)));
      ctx.fillStyle = '#0e0b09';
      ctx.fill();
      ctx.restore();

      // Clip rounded card image
      const url = entry.card.imageNormal || entry.card.imageLarge || entry.card.imageSmall || '';
      const img = url ? imgMap.get(url) : null;

      ctx.save();
      roundRect(ctx, x, y, cardW, cardH, Math.max(8, Math.round(cardW * 0.045)));
      ctx.clip();

      if (img && img.naturalWidth > 0) {
        ctx.drawImage(img, x, y, cardW, cardH);
      } else {
        // Fallback card text tile if offline/missing image
        ctx.fillStyle = '#2a1d11';
        ctx.fillRect(x, y, cardW, cardH);
        ctx.fillStyle = '#f3dc8f';
        ctx.font = `700 ${Math.max(13, Math.round(cardW * 0.08))}px Georgia, serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(entry.card.name.slice(0, 22), x + cardW / 2, y + cardH / 2);
      }

      // Subtle Commander Gold Border
      if (entry.isCommander) {
        roundRect(ctx, x + 2, y + 2, cardW - 4, cardH - 4, Math.max(6, Math.round(cardW * 0.04)));
        ctx.strokeStyle = '#f5d26b';
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.restore();

      // Multi-copy badge (top-right)
      if (entry.quantity > 1) {
        const qText = `×${entry.quantity}`;
        ctx.font = '800 18px system-ui, sans-serif';
        const qw = ctx.measureText(qText).width + 18;
        roundRect(ctx, x + cardW - qw - 8, y + 8, qw, 28, 6);
        ctx.fillStyle = 'rgba(20, 13, 6, 0.92)';
        ctx.fill();
        ctx.strokeStyle = '#f3dc8f';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#f8e6b8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(qText, x + cardW - qw / 2 - 8, y + 22);
      }

      // Proxy badge (top-left)
      if (isProxyCard(entry.card)) {
        const pText = 'PROXY';
        ctx.font = '800 12px system-ui, sans-serif';
        const pw = ctx.measureText(pText).width + 14;
        roundRect(ctx, x + 8, y + 8, pw, 22, 4);
        ctx.fillStyle = 'rgba(107, 33, 168, 0.92)';
        ctx.fill();
        ctx.strokeStyle = '#e9d5ff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#faf5ff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pText, x + 8 + pw / 2, y + 19);
      } else if (entry.isCommander) {
        const cText = 'CMDR';
        ctx.font = '800 12px system-ui, sans-serif';
        const cw = ctx.measureText(cText).width + 14;
        roundRect(ctx, x + 8, y + 8, cw, 22, 4);
        ctx.fillStyle = 'rgba(201, 162, 74, 0.95)';
        ctx.fill();
        ctx.fillStyle = '#1f130a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cText, x + 8 + cw / 2, y + 19);
      }

      // Optional Caption underneath card
      if (opts.showCaptions) {
        ctx.fillStyle = '#f0e4c6';
        ctx.font = `600 ${cols >= 8 ? 13 : 15}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const label =
          entry.quantity > 1 ? `${entry.quantity}x ${entry.card.name}` : entry.card.name;
        const maxChars = Math.max(12, Math.floor(cardW / (cols >= 8 ? 7.5 : 8.5)));
        const clipped = label.length > maxChars ? label.slice(0, maxChars - 1) + '…' : label;
        ctx.fillText(clipped, x + 2, y + cardH + 7);
      }
    });

    const rows = Math.ceil(group.entries.length / cols);
    curY += rows * cellH + Math.max(0, rows - 1) * gapY + sectionBottomGap;
  }

  // 4. Clean Footer
  ctx.fillStyle = 'rgba(201, 162, 74, 0.35)';
  ctx.fillRect(padX, totalH - footerH + 10, canvasW - padX * 2, 1.5);
  ctx.fillStyle = '#a89268';
  ctx.font = '600 16px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    `My MTG Collection · ${deck.name} (${stats.totalCards} cards)`,
    padX,
    totalH - footerH / 2 + 6
  );
  ctx.textAlign = 'right';
  ctx.fillText(
    `Exported ${new Date().toLocaleDateString()}`,
    canvasW - padX,
    totalH - footerH / 2 + 6
  );

  return { canvas, width: canvas.width, height: canvas.height };
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function openPrintableDeckSheet(
  deck: CommanderDeck,
  stats: DeckStats,
  opts: DeckPrintSheetOptions
): boolean {
  const groups = buildExportGroups(deck, {
    groupBy: opts.groupBy,
    expandMultiples:
      opts.layout === 'checklist' ? false : opts.expandMultiples,
    includeMaybeboard: opts.includeMaybeboard,
  });

  const win = window.open('', '_blank', 'width=1020,height=920');
  if (!win) return false;

  const pageCssSize = opts.paperSize === 'a4' ? 'A4 portrait' : 'letter portrait';
  const cmdNames = deck.cards
    .filter((c) => c.isCommander && !c.isMaybeboard)
    .map((c) => c.card.name)
    .join(' & ');

  let bodyHtml = '';

  if (opts.layout === 'checklist') {
    const sectionsHtml = groups
      .map(
        (g) => `
        <section class="group">
          <div class="group-hdr">${escapeHtml(g.title)} <span>(${g.totalCards})</span></div>
          ${g.entries
            .map((e) => {
              const price = isProxyCard(e.card)
                ? 'PROXY'
                : e.card.priceUsd != null
                  ? formatUsd(e.card.priceUsd * e.quantity)
                  : '';
              return `<div class="row">
                ${opts.showCheckboxes ? '<span class="chk"></span>' : ''}
                <span class="qty">${e.quantity}x</span>
                <span class="cname">${escapeHtml(e.card.name)}${
                  e.isCommander ? ' <em class="tag-cmdr">CMDR</em>' : ''
                }${isProxyCard(e.card) ? ' <em class="tag-prx">PROXY</em>' : ''}</span>
                ${opts.showManaCost ? `<span class="mc">${escapeHtml(e.card.manaCost || '')}</span>` : ''}
                ${opts.showPrices ? `<span class="pr">${escapeHtml(price)}</span>` : ''}
              </div>`;
            })
            .join('')}
        </section>`
      )
      .join('');

    const curveBuckets = Array.isArray(stats.manaCurve) ? stats.manaCurve : [];
    const curveMax = Math.max(1, ...curveBuckets.map((b) => b.count || 0));
    const curveHtml = curveBuckets
      .map((b) => {
        const cnt = b.count || 0;
        const h = Math.max(2, Math.round((cnt / curveMax) * 26));
        return `<div class="c-col"><span class="c-num">${cnt}</span><span class="c-bar" style="height:${h}px"></span><span class="c-lbl">${escapeHtml(b.cmc)}</span></div>`;
      })
      .join('');

    bodyHtml = `
      <div class="paper-sheet">
        <header class="hdr">
          <div>
            <div class="kicker">${escapeHtml(kindLabel(deck))} · ${escapeHtml(stats.colorIdentity.join('') || 'Colorless')}</div>
            <h1>${escapeHtml(deck.name)}</h1>
            <div class="sub">${cmdNames ? `Commander: ${escapeHtml(cmdNames)}` : 'Commander Deck'}</div>
          </div>
          <div class="stats-box">
            <div><strong>${stats.totalCards}</strong> Cards · <strong>Bracket ${stats.bracket.level}</strong></div>
            <div>Avg MV <strong>${stats.avgCmc.toFixed(2)}</strong> · Salt <strong>${stats.saltScore.toFixed(1)}</strong> · ${escapeHtml(formatUsd(stats.estimatedValue))}</div>
            ${
              deck.gauntletReport
                ? `<div>Gauntlet: <strong>Power ${deck.gauntletReport.powerScore}/100</strong> (${deck.gauntletReport.effectiveWinRate.toFixed(0)}% WR)</div>`
                : ''
            }
          </div>
          <div class="curve">${curveHtml}</div>
        </header>
        <div class="cols">${sectionsHtml}</div>
        <footer class="ftr">
          <span>My MTG Collection · Printed ${new Date().toLocaleDateString()}</span>
          <span>Creatures ${stats.typeCounts['Creatures'] || 0} · Instants ${stats.typeCounts['Instants'] || 0} · Sorceries ${stats.typeCounts['Sorceries'] || 0} · Artifacts ${stats.typeCounts['Artifacts'] || 0} · Enchantments ${stats.typeCounts['Enchantments'] || 0} · Lands ${stats.landCount}</span>
        </footer>
      </div>`;
  } else {
    // Visual Card Print Sheets (4x4 = 16/page compact OR 3x3 = 9/page exact 2.5" x 3.5" playable size)
    const flatCards = groups.flatMap((g) => g.entries);
    const perPage = opts.layout === 'visual-fullsize' ? 9 : 16;
    const pages: DeckCardEntry[][] = [];
    for (let i = 0; i < flatCards.length; i += perPage) {
      pages.push(flatCards.slice(i, i + perPage));
    }

    bodyHtml = pages
      .map(
        (slice, pageIdx) => `
      <div class="visual-page ${opts.layout}">
        ${
          opts.layout === 'visual-compact'
            ? `<div class="vp-hdr"><strong>${escapeHtml(deck.name)}</strong> — Page ${pageIdx + 1} of ${pages.length} (${stats.totalCards} cards)</div>`
            : ''
        }
        <div class="vgrid">
          ${slice
            .map((e) => {
              const src = e.card.imageNormal || e.card.imageLarge || e.card.imageSmall || '';
              return `<div class="vslot">
                <img src="${escapeHtml(src)}" alt="${escapeHtml(e.card.name)}" />
                ${e.quantity > 1 ? `<span class="vqty">×${e.quantity}</span>` : ''}
              </div>`;
            })
            .join('')}
        </div>
      </div>`
      )
      .join('');
  }

  win.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(deck.name)} — Printable Deck Sheet</title>
<style>
  @page { size: ${pageCssSize}; margin: ${opts.layout === 'visual-fullsize' ? '0.25in' : '0.4in'}; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #26221e; font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #1a1510; }
  .toolbar { display: flex; justify-content: center; align-items: center; gap: 12px; margin-bottom: 16px; color: #f6e3b3; font-size: 13px; }
  .toolbar button { padding: 8px 18px; font-weight: 700; cursor: pointer; border-radius: 4px; border: 1px solid #6e5018; background: #c9a24a; color: #1f130a; }
  .paper-sheet { max-width: 8in; margin: 0 auto; background: #fff; padding: 20px 24px; border-radius: 3px; box-shadow: 0 8px 30px rgba(0,0,0,0.45); }
  .hdr { display: flex; justify-content: space-between; align-items: flex-end; gap: 14px; border-bottom: 2px solid #222; padding-bottom: 10px; margin-bottom: 12px; }
  .kicker { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #666; font-weight: 700; }
  h1 { margin: 2px 0; font-size: 20px; font-family: Georgia, serif; }
  .sub { font-size: 12px; color: #444; font-weight: 600; }
  .stats-box { font-size: 11px; text-align: right; line-height: 1.45; color: #222; }
  .curve { display: flex; align-items: flex-end; gap: 4px; padding-left: 8px; border-left: 1px solid #ccc; }
  .c-col { display: flex; flex-direction: column; align-items: center; width: 14px; }
  .c-num { font-size: 8px; color: #555; }
  .c-bar { width: 10px; background: #333; border-radius: 1px 1px 0 0; }
  .c-lbl { font-size: 8px; font-weight: 700; color: #222; margin-top: 1px; }
  .cols { column-count: 3; column-gap: 16px; }
  .group { break-inside: avoid; margin-bottom: 10px; }
  .group-hdr { font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1.5px solid #222; padding-bottom: 2px; margin-bottom: 4px; }
  .group-hdr span { font-weight: 600; color: #555; }
  .row { display: flex; align-items: baseline; gap: 4px; font-size: 10.5px; line-height: 1.38; padding: 1px 0; border-bottom: 0.5px dotted #ddd; }
  .chk { display: inline-block; width: 9px; height: 9px; border: 1px solid #444; flex-shrink: 0; margin-right: 2px; align-self: center; }
  .qty { font-weight: 700; min-width: 18px; font-family: ui-monospace, monospace; font-size: 10px; }
  .cname { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mc { font-family: ui-monospace, monospace; font-size: 9px; color: #444; white-space: nowrap; }
  .pr { font-family: ui-monospace, monospace; font-size: 9px; color: #555; white-space: nowrap; }
  .tag-cmdr { font-style: normal; font-size: 8px; font-weight: 800; background: #f3dc8f; padding: 0 3px; border-radius: 2px; }
  .tag-prx { font-style: normal; font-size: 8px; font-weight: 800; background: #e9d5ff; color: #581c87; padding: 0 3px; border-radius: 2px; }
  .ftr { margin-top: 12px; padding-top: 6px; border-top: 1px solid #aaa; display: flex; justify-content: space-between; font-size: 9.5px; color: #555; }

  .visual-page { width: 8in; margin: 0 auto 20px; background: #fff; padding: 0.14in; page-break-after: always; box-shadow: 0 8px 30px rgba(0,0,0,0.45); }
  .vp-hdr { font-size: 11px; margin-bottom: 6px; padding-bottom: 4px; border-bottom: 1px solid #ccc; display: flex; justify-content: space-between; }
  .visual-compact .vgrid { display: grid; grid-template-columns: repeat(4, 1.82in); grid-auto-rows: 2.54in; gap: 0.08in; justify-content: center; }
  .visual-fullsize .vgrid { display: grid; grid-template-columns: repeat(3, 2.5in); grid-auto-rows: 3.5in; gap: 2px; justify-content: center; }
  .vslot { position: relative; width: 100%; height: 100%; overflow: hidden; border: 0.5px dashed #aaa; background: #000; }
  .vslot img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .vqty { position: absolute; top: 4px; right: 4px; background: rgba(0,0,0,0.85); color: #f6e3b3; font-size: 11px; font-weight: 800; padding: 1px 5px; border-radius: 3px; border: 1px solid #c9a24a; }

  @media print {
    body { background: #fff; padding: 0; }
    .toolbar { display: none; }
    .paper-sheet, .visual-page { box-shadow: none; margin: 0; max-width: none; width: auto; padding: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
    <span>Tip: Enable "Background graphics" in your browser print dialog for best colors.</span>
  </div>
  ${bodyHtml}
</body>
</html>`);
  win.document.close();
  return true;
}
