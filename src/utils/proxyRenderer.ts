// High-resolution CardConjurer-style MTG Proxy Card Renderer (HTML5 2D Canvas).
// Renders authentic 745x1040 (or 817x1112 with 1/8" MPC print bleed) Magic cards
// with vector mana symbols, color/multicolor frames, legendary crowns, borderless/extended/
// showcase/retro/textless styles, Godzilla-style alias bars, loyalty shields, P/T boxes,
// holofoil stamps, and interactive art pan/zoom/exposure adjustments.

import type { CardData } from '../types';

export type ProxyFrameStyle =
  | 'modern'
  | 'borderless'
  | 'extended'
  | 'showcase'
  | 'retro'
  | 'textless';

export type ProxyColorTheme =
  | 'auto'
  | 'W'
  | 'U'
  | 'B'
  | 'R'
  | 'G'
  | 'M'
  | 'A'
  | 'L'
  | 'C';

export type ProxyBorderStyle = 'black' | 'white' | 'gold' | 'silver' | 'borderless';

export type ProxyRarity = 'common' | 'uncommon' | 'rare' | 'mythic';

export interface ProxyDesignConfig {
  // Card identity & text
  name: string;
  nickname: string; // Optional Godzilla-style alias printed above real name
  manaCost: string;
  typeLine: string;
  oracleText: string;
  flavorText: string;
  power: string;
  toughness: string;
  loyalty: string;
  artist: string;
  setCode: string;
  collectorNumber: string;

  // Frame & style
  frameStyle: ProxyFrameStyle;
  colorTheme: ProxyColorTheme;
  secondaryColor: ProxyColorTheme | 'none';
  borderStyle: ProxyBorderStyle;
  rarity: ProxyRarity;
  isLegendary: boolean;
  showHoloStamp: boolean;
  showProxyNotice: boolean;
  includeBleed: boolean; // +36px 1/8" print bleed around all edges
  foilOverlay: boolean;

  // Typography
  rulesFontScale: number; // 0.75..1.25
  titleFontScale: number; // 0.8..1.2

  // Artwork transform
  artZoom: number; // 0.5..2.8
  artOffsetX: number; // -400..400 px
  artOffsetY: number; // -400..400 px
  artBrightness: number; // 60..140 (%)
  artContrast: number; // 60..140 (%)
  artVignette: number; // 0..100 (%)
}

export const CARD_WIDTH = 745;
export const CARD_HEIGHT = 1040;
export const BLEED_PX = 36;

export interface FramePalette {
  outer: string;
  outerDark: string;
  pinline: string;
  pinlineLight: string;
  plateBg: string;
  plateBorder: string;
  textBoxBg: string;
  textBoxBgAlpha: string;
  ptBg: string;
  ptBorder: string;
  textColor: string;
  darkPlateText: string;
}

const PALETTES: Record<Exclude<ProxyColorTheme, 'auto'>, FramePalette> = {
  W: {
    outer: '#e8e0cc',
    outerDark: '#c9bc9c',
    pinline: '#f2e8cc',
    pinlineLight: '#fffaf0',
    plateBg: '#f6f1e3',
    plateBorder: '#b8aa88',
    textBoxBg: '#faf6ec',
    textBoxBgAlpha: 'rgba(250, 246, 236, 0.84)',
    ptBg: '#f2ebd7',
    ptBorder: '#a99a74',
    textColor: '#17130d',
    darkPlateText: '#f7f2e4',
  },
  U: {
    outer: '#1e5b8a',
    outerDark: '#123b5c',
    pinline: '#3a8bc4',
    pinlineLight: '#7cc2f0',
    plateBg: '#d8e9f5',
    plateBorder: '#2c6c9c',
    textBoxBg: '#e8f1f8',
    textBoxBgAlpha: 'rgba(232, 241, 248, 0.85)',
    ptBg: '#c5dfef',
    ptBorder: '#245e8a',
    textColor: '#101820',
    darkPlateText: '#e9f4fc',
  },
  B: {
    outer: '#2d282c',
    outerDark: '#191518',
    pinline: '#5c5259',
    pinlineLight: '#8e808a',
    plateBg: '#d4cdd2',
    plateBorder: '#4d444b',
    textBoxBg: '#e4dfe2',
    textBoxBgAlpha: 'rgba(228, 223, 226, 0.85)',
    ptBg: '#c4bcc2',
    ptBorder: '#3f383d',
    textColor: '#141114',
    darkPlateText: '#ebe5e9',
  },
  R: {
    outer: '#a63421',
    outerDark: '#6e1f12',
    pinline: '#d65238',
    pinlineLight: '#f28a72',
    plateBg: '#f4dad2',
    plateBorder: '#a33b27',
    textBoxBg: '#f9eae5',
    textBoxBgAlpha: 'rgba(249, 234, 229, 0.85)',
    ptBg: '#edc8bd',
    ptBorder: '#8c2d1b',
    textColor: '#1c100d',
    darkPlateText: '#fcece8',
  },
  G: {
    outer: '#1f5e39',
    outerDark: '#133d24',
    pinline: '#358c56',
    pinlineLight: '#6cc48c',
    plateBg: '#d7eadc',
    plateBorder: '#286b42',
    textBoxBg: '#e9f3eb',
    textBoxBgAlpha: 'rgba(233, 243, 235, 0.85)',
    ptBg: '#c4e0cc',
    ptBorder: '#1f5935',
    textColor: '#0f1c14',
    darkPlateText: '#eaf7ee',
  },
  M: {
    outer: '#b89444',
    outerDark: '#7a5d1f',
    pinline: '#d6b25e',
    pinlineLight: '#f5dc93',
    plateBg: '#efe2be',
    plateBorder: '#9e7c2e',
    textBoxBg: '#f6edd5',
    textBoxBgAlpha: 'rgba(246, 237, 213, 0.86)',
    ptBg: '#e6d39c',
    ptBorder: '#8c6b21',
    textColor: '#1c1508',
    darkPlateText: '#fbf2d6',
  },
  A: {
    outer: '#7d8c96',
    outerDark: '#4f5c66',
    pinline: '#a7b6c0',
    pinlineLight: '#d3dfe6',
    plateBg: '#dfe6eb',
    plateBorder: '#6f7e8a',
    textBoxBg: '#edf1f4',
    textBoxBgAlpha: 'rgba(237, 241, 244, 0.86)',
    ptBg: '#cfd9e0',
    ptBorder: '#5f6d78',
    textColor: '#14191c',
    darkPlateText: '#eef4f7',
  },
  L: {
    outer: '#8a7357',
    outerDark: '#594732',
    pinline: '#b59a78',
    pinlineLight: '#dbc3a2',
    plateBg: '#e6dac8',
    plateBorder: '#7d654a',
    textBoxBg: '#f2eadc',
    textBoxBgAlpha: 'rgba(242, 234, 220, 0.85)',
    ptBg: '#d9c9b2',
    ptBorder: '#6b553d',
    textColor: '#1c160e',
    darkPlateText: '#f5ede0',
  },
  C: {
    outer: '#6e7278',
    outerDark: '#3f4247',
    pinline: '#9ba0a8',
    pinlineLight: '#cdd2da',
    plateBg: '#e2e4e8',
    plateBorder: '#666a70',
    textBoxBg: '#eef0f3',
    textBoxBgAlpha: 'rgba(238, 240, 243, 0.85)',
    ptBg: '#d4d7dc',
    ptBorder: '#5a5e64',
    textColor: '#141518',
    darkPlateText: '#f0f2f5',
  },
};

export function createDefaultProxyConfig(card?: CardData | null): ProxyDesignConfig {
  if (!card) {
    return {
      name: 'Custom Proxy Card',
      nickname: '',
      manaCost: '{2}{U}{R}',
      typeLine: 'Legendary Creature — Wizard',
      oracleText:
        'Flying, haste\nWhenever you cast an instant or sorcery spell, draw a card.\n{T}: Add {U} or {R}.',
      flavorText: '"Crafted with imagination, played with pride."',
      power: '3',
      toughness: '3',
      loyalty: '',
      artist: 'Custom Artwork',
      setCode: 'PRX',
      collectorNumber: '001',
      frameStyle: 'borderless',
      colorTheme: 'auto',
      secondaryColor: 'none',
      borderStyle: 'black',
      rarity: 'mythic',
      isLegendary: true,
      showHoloStamp: true,
      showProxyNotice: true,
      includeBleed: false,
      foilOverlay: false,
      rulesFontScale: 1,
      titleFontScale: 1,
      artZoom: 1,
      artOffsetX: 0,
      artOffsetY: 0,
      artBrightness: 100,
      artContrast: 100,
      artVignette: 25,
    };
  }

  const rarityNorm = (card.rarity || 'rare').toLowerCase();
  const rarity: ProxyRarity =
    rarityNorm === 'common' || rarityNorm === 'uncommon' || rarityNorm === 'mythic'
      ? rarityNorm
      : 'rare';
  const isLegendary = /\blegendary\b/i.test(card.typeLine || '');

  return {
    name: card.name || 'Untitled Card',
    nickname: '',
    manaCost: card.manaCost || '',
    typeLine: card.typeLine || '',
    oracleText: card.oracleText || '',
    flavorText: card.flavorText || '',
    power: card.power != null ? String(card.power) : '',
    toughness: card.toughness != null ? String(card.toughness) : '',
    loyalty: card.loyalty != null ? String(card.loyalty) : '',
    artist: card.customArtName || card.artist || 'Custom Artwork',
    setCode: (card.setCode || 'PRX').toUpperCase().slice(0, 5),
    collectorNumber: card.collectorNumber || '001',
    frameStyle: 'borderless',
    colorTheme: 'auto',
    secondaryColor: 'none',
    borderStyle: 'black',
    rarity,
    isLegendary,
    showHoloStamp: rarity === 'rare' || rarity === 'mythic',
    showProxyNotice: true,
    includeBleed: false,
    foilOverlay: false,
    rulesFontScale: 1,
    titleFontScale: 1,
    artZoom: 1,
    artOffsetX: 0,
    artOffsetY: 0,
    artBrightness: 100,
    artContrast: 100,
    artVignette: 22,
  };
}

function detectColorsFromConfig(cfg: ProxyDesignConfig): {
  primary: Exclude<ProxyColorTheme, 'auto'>;
  secondary: Exclude<ProxyColorTheme, 'auto'> | null;
} {
  if (cfg.colorTheme !== 'auto') {
    const sec =
      cfg.secondaryColor !== 'none' && cfg.secondaryColor !== 'auto'
        ? cfg.secondaryColor
        : null;
    return { primary: cfg.colorTheme, secondary: sec };
  }

  const t = (cfg.typeLine || '').toLowerCase();
  if (/\bland\b/.test(t) && !/\bcreature\b/.test(t)) {
    const found: ('W' | 'U' | 'B' | 'R' | 'G')[] = [];
    const txt = (cfg.oracleText || '') + ' ' + (cfg.typeLine || '');
    if (/\{W\}|\bplains\b/i.test(txt)) found.push('W');
    if (/\{U\}|\bisland\b/i.test(txt)) found.push('U');
    if (/\{B\}|\bswamp\b/i.test(txt)) found.push('B');
    if (/\{R\}|\bmountain\b/i.test(txt)) found.push('R');
    if (/\{G\}|\bforest\b/i.test(txt)) found.push('G');
    if (found.length === 1) return { primary: 'L', secondary: found[0] };
    if (found.length === 2) return { primary: found[0], secondary: found[1] };
    return { primary: 'L', secondary: null };
  }

  const mc = (cfg.manaCost || '').toUpperCase();
  const cols: ('W' | 'U' | 'B' | 'R' | 'G')[] = [];
  if (/W/.test(mc)) cols.push('W');
  if (/U/.test(mc)) cols.push('U');
  if (/B/.test(mc)) cols.push('B');
  if (/R/.test(mc)) cols.push('R');
  if (/G/.test(mc)) cols.push('G');

  if (cols.length >= 2) {
    if (cols.length === 2) {
      return { primary: 'M', secondary: null };
    }
    return { primary: 'M', secondary: null };
  }
  if (cols.length === 1) {
    return { primary: cols[0], secondary: null };
  }
  if (/\bartifact\b/.test(t)) return { primary: 'A', secondary: null };
  return { primary: 'C', secondary: null };
}

function detectTwoPinlines(cfg: ProxyDesignConfig): [string, string] | null {
  if (cfg.colorTheme !== 'auto' && cfg.secondaryColor !== 'none' && cfg.secondaryColor !== 'auto') {
    return [PALETTES[cfg.colorTheme].pinline, PALETTES[cfg.secondaryColor].pinline];
  }
  if (cfg.colorTheme === 'auto') {
    const mc = (cfg.manaCost || '').toUpperCase();
    const cols: ('W' | 'U' | 'B' | 'R' | 'G')[] = [];
    if (/W/.test(mc)) cols.push('W');
    if (/U/.test(mc)) cols.push('U');
    if (/B/.test(mc)) cols.push('B');
    if (/R/.test(mc)) cols.push('R');
    if (/G/.test(mc)) cols.push('G');
    if (cols.length === 2) {
      return [PALETTES[cols[0]].pinline, PALETTES[cols[1]].pinline];
    }
  }
  return null;
}

function roundRectPath(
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

function parseManaTokens(manaStr: string): string[] {
  const out: string[] = [];
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(manaStr || '')) !== null) {
    out.push(m[1].trim().toUpperCase());
  }
  return out;
}

const MANA_FILL: Record<string, { bg: string; fg: string; label?: string }> = {
  W: { bg: '#f8f3dc', fg: '#2b2416', label: '☀' },
  U: { bg: '#a8d5f5', fg: '#0c2d48', label: '💧' },
  B: { bg: '#bab0b8', fg: '#171216', label: '☠' },
  R: { bg: '#f2a185', fg: '#3d1007', label: '🔥' },
  G: { bg: '#9fd4ad', fg: '#0e361c', label: '♣' },
  C: { bg: '#cfc9c4', fg: '#1e1c1a', label: '◇' },
  T: { bg: '#d4cec8', fg: '#1b1815', label: '↻' },
  Q: { bg: '#262321', fg: '#f2ede6', label: '↺' },
  S: { bg: '#d8eef7', fg: '#123d52', label: '❄' },
  E: { bg: '#d4cfc8', fg: '#1a1714', label: '⚡' },
};

function drawManaPip(
  ctx: CanvasRenderingContext2D,
  token: string,
  cx: number,
  cy: number,
  radius: number,
  withShadow = true
) {
  ctx.save();

  if (withShadow) {
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = Math.max(2, radius * 0.25);
    ctx.shadowOffsetX = -radius * 0.08;
    ctx.shadowOffsetY = radius * 0.14;
  }

  // Hybrid mana e.g. W/U or 2/W or G/P
  const parts = token.split('/');
  if (parts.length === 2 && parts[1] !== 'P') {
    const left = MANA_FILL[parts[0]] || { bg: '#d4cec8', fg: '#1c1916' };
    const right = MANA_FILL[parts[1]] || { bg: '#d4cec8', fg: '#1c1916' };

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = left.bg;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

    ctx.fillStyle = right.bg;
    ctx.beginPath();
    ctx.moveTo(cx + radius, cy - radius);
    ctx.lineTo(cx + radius, cy + radius);
    ctx.lineTo(cx - radius, cy + radius);
    ctx.closePath();
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.font = `800 ${Math.round(radius * 0.92)}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = left.fg;
    ctx.fillText(parts[0], cx - radius * 0.36, cy - radius * 0.26);
    ctx.fillStyle = right.fg;
    ctx.fillText(parts[1], cx + radius * 0.36, cy + radius * 0.32);

    ctx.restore();
    // Crisp rim
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = Math.max(1, radius * 0.09);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const isPhyrexian = parts.length === 2 && parts[1] === 'P';
  const key = isPhyrexian ? parts[0] : token;
  const info = MANA_FILL[key] || { bg: '#d4cec8', fg: '#181512' };

  // Circle fill
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = info.bg;
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.lineWidth = Math.max(1, radius * 0.09);
  ctx.stroke();

  // Vector glyph for W/U/B/R/G/C/T/Phyrexian/Generic
  ctx.fillStyle = info.fg;
  ctx.strokeStyle = info.fg;

  if (isPhyrexian) {
    // Phyrexian Phi symbol (Φ)
    ctx.lineWidth = Math.max(1.5, radius * 0.16);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.44, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius * 0.72);
    ctx.lineTo(cx, cy + radius * 0.72);
    ctx.stroke();
  } else if (key === 'W') {
    // Crisp vector Sunburst
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.34, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * radius * 0.46, cy + Math.sin(a) * radius * 0.46);
      ctx.lineTo(cx + Math.cos(a - 0.18) * radius * 0.44, cy + Math.sin(a - 0.18) * radius * 0.44);
      ctx.lineTo(cx + Math.cos(a) * radius * 0.78, cy + Math.sin(a) * radius * 0.78);
      ctx.lineTo(cx + Math.cos(a + 0.18) * radius * 0.44, cy + Math.sin(a + 0.18) * radius * 0.44);
      ctx.closePath();
      ctx.fill();
    }
  } else if (key === 'U') {
    // Crisp vector Water Droplet
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius * 0.72);
    ctx.bezierCurveTo(
      cx + radius * 0.56,
      cy - radius * 0.05,
      cx + radius * 0.56,
      cy + radius * 0.66,
      cx,
      cy + radius * 0.66
    );
    ctx.bezierCurveTo(
      cx - radius * 0.56,
      cy + radius * 0.66,
      cx - radius * 0.56,
      cy - radius * 0.05,
      cx,
      cy - radius * 0.72
    );
    ctx.closePath();
    ctx.fill();
    // Highlight glint
    ctx.fillStyle = info.bg;
    ctx.beginPath();
    ctx.ellipse(cx - radius * 0.14, cy + radius * 0.24, radius * 0.08, radius * 0.19, -0.35, 0, Math.PI * 2);
    ctx.fill();
  } else if (key === 'B') {
    // Crisp vector Skull
    ctx.beginPath();
    ctx.arc(cx, cy - radius * 0.14, radius * 0.48, Math.PI * 0.9, Math.PI * 2.1);
    ctx.lineTo(cx + radius * 0.32, cy + radius * 0.54);
    ctx.lineTo(cx - radius * 0.32, cy + radius * 0.54);
    ctx.closePath();
    ctx.fill();
    // Eye sockets & teeth
    ctx.fillStyle = info.bg;
    ctx.beginPath();
    ctx.arc(cx - radius * 0.18, cy - radius * 0.1, radius * 0.13, 0, Math.PI * 2);
    ctx.arc(cx + radius * 0.18, cy - radius * 0.1, radius * 0.13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(cx - radius * 0.04, cy + radius * 0.12, radius * 0.08, radius * 0.14);
    ctx.fillRect(cx - radius * 0.16, cy + radius * 0.36, radius * 0.07, radius * 0.18);
    ctx.fillRect(cx + radius * 0.09, cy + radius * 0.36, radius * 0.07, radius * 0.18);
  } else if (key === 'R') {
    // Crisp vector Flame
    ctx.beginPath();
    ctx.moveTo(cx + radius * 0.06, cy - radius * 0.72);
    ctx.bezierCurveTo(
      cx + radius * 0.62,
      cy - radius * 0.22,
      cx + radius * 0.62,
      cy + radius * 0.62,
      cx,
      cy + radius * 0.68
    );
    ctx.bezierCurveTo(
      cx - radius * 0.64,
      cy + radius * 0.62,
      cx - radius * 0.56,
      cy - radius * 0.12,
      cx - radius * 0.18,
      cy - radius * 0.38
    );
    ctx.bezierCurveTo(
      cx - radius * 0.16,
      cy - radius * 0.06,
      cx - radius * 0.02,
      cy - radius * 0.34,
      cx + radius * 0.06,
      cy - radius * 0.72
    );
    ctx.closePath();
    ctx.fill();
  } else if (key === 'G') {
    // Crisp vector Tree
    ctx.beginPath();
    ctx.arc(cx, cy - radius * 0.28, radius * 0.34, 0, Math.PI * 2);
    ctx.arc(cx - radius * 0.28, cy - radius * 0.04, radius * 0.28, 0, Math.PI * 2);
    ctx.arc(cx + radius * 0.28, cy - radius * 0.04, radius * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(cx - radius * 0.13, cy + radius * 0.08, radius * 0.26, radius * 0.54);
    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.32, cy + radius * 0.62);
    ctx.lineTo(cx + radius * 0.32, cy + radius * 0.62);
    ctx.lineTo(cx + radius * 0.14, cy + radius * 0.44);
    ctx.lineTo(cx - radius * 0.14, cy + radius * 0.44);
    ctx.closePath();
    ctx.fill();
  } else if (key === 'C') {
    // Colorless Diamond
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius * 0.68);
    ctx.quadraticCurveTo(cx + radius * 0.14, cy - radius * 0.14, cx + radius * 0.68, cy);
    ctx.quadraticCurveTo(cx + radius * 0.14, cy + radius * 0.14, cx, cy + radius * 0.68);
    ctx.quadraticCurveTo(cx - radius * 0.14, cy + radius * 0.14, cx - radius * 0.68, cy);
    ctx.quadraticCurveTo(cx - radius * 0.14, cy - radius * 0.14, cx, cy - radius * 0.68);
    ctx.closePath();
    ctx.fill();
  } else if (key === 'T') {
    // Curved Tap Arrow
    ctx.lineWidth = Math.max(1.8, radius * 0.2);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy + radius * 0.05, radius * 0.44, Math.PI * 1.15, Math.PI * 0.15, false);
    ctx.stroke();
    // Arrowhead
    const ax = cx + Math.cos(Math.PI * 0.15) * radius * 0.44;
    const ay = cy + radius * 0.05 + Math.sin(Math.PI * 0.15) * radius * 0.44;
    ctx.beginPath();
    ctx.moveTo(ax + radius * 0.12, ay + radius * 0.26);
    ctx.lineTo(ax - radius * 0.24, ay + radius * 0.04);
    ctx.lineTo(ax + radius * 0.22, ay - radius * 0.12);
    ctx.closePath();
    ctx.fill();
  } else {
    // Generic number / X / other
    const txt = key.length > 2 ? key.slice(0, 2) : key;
    const fontScale = txt.length >= 2 ? 1.08 : 1.32;
    ctx.font = `800 ${Math.round(radius * fontScale)}px Georgia, "Times New Roman", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, cx, cy + radius * 0.05);
  }

  ctx.restore();
}

function drawArtInRect(
  ctx: CanvasRenderingContext2D,
  artImg: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  cfg: ProxyDesignConfig,
  palette: FramePalette
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  if (artImg && artImg.naturalWidth > 0 && artImg.naturalHeight > 0) {
    // Cover-fit image inside target rect, then apply user zoom & pan
    const imgRatio = artImg.naturalWidth / artImg.naturalHeight;
    const boxRatio = w / h;
    let drawW = w;
    let drawH = h;
    if (imgRatio > boxRatio) {
      drawH = h;
      drawW = h * imgRatio;
    } else {
      drawW = w;
      drawH = w / imgRatio;
    }
    const zoom = Math.max(0.4, Math.min(3.5, cfg.artZoom || 1));
    drawW *= zoom;
    drawH *= zoom;
    const drawX = x + (w - drawW) / 2 + (cfg.artOffsetX || 0);
    const drawY = y + (h - drawH) / 2 + (cfg.artOffsetY || 0);

    const bri = Math.max(50, Math.min(160, cfg.artBrightness || 100));
    const con = Math.max(50, Math.min(160, cfg.artContrast || 100));
    ctx.filter = `brightness(${bri}%) contrast(${con}%)`;
    ctx.drawImage(artImg, drawX, drawY, drawW, drawH);
    ctx.filter = 'none';
  } else {
    // Rich placeholder gradient backdrop when no art uploaded yet
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, palette.outerDark);
    grad.addColorStop(0.5, palette.outer);
    grad.addColorStop(1, '#120e0a');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);

    // Subtle geometric sunburst lines
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 2;
    const cx = x + w / 2;
    const cy = y + h * 0.44;
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * w, cy + Math.sin(a) * h);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(255,255,255,0.42)';
    ctx.font = '700 22px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Upload Custom Artwork', cx, cy - 12);
    ctx.font = '500 15px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillText('Drag & Drop image or pick official art', cx, cy + 18);
  }

  // Optional edge vignette
  if ((cfg.artVignette || 0) > 0) {
    const vigAlpha = Math.min(0.85, (cfg.artVignette / 100) * 0.72);
    const radGrad = ctx.createRadialGradient(
      x + w / 2,
      y + h * 0.42,
      Math.min(w, h) * 0.25,
      x + w / 2,
      y + h * 0.5,
      Math.max(w, h) * 0.72
    );
    radGrad.addColorStop(0, 'rgba(0,0,0,0)');
    radGrad.addColorStop(1, `rgba(0,0,0,${vigAlpha})`);
    ctx.fillStyle = radGrad;
    ctx.fillRect(x, y, w, h);
  }

  ctx.restore();
}

interface RichSegment {
  type: 'text' | 'mana' | 'space';
  value: string;
  italic: boolean;
}

function tokenizeLine(raw: string, baseItalic: boolean): RichSegment[] {
  const segs: RichSegment[] = [];
  let inParens = false;
  const parts = raw.split(/(\{[^}]+\}|\s+)/g).filter((p) => p.length > 0);
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      segs.push({ type: 'space', value: ' ', italic: baseItalic || inParens });
      continue;
    }
    const manaMatch = /^\{([^}]+)\}$/.exec(part);
    if (manaMatch) {
      segs.push({
        type: 'mana',
        value: manaMatch[1].trim().toUpperCase(),
        italic: baseItalic || inParens,
      });
      continue;
    }
    // Track parenthetical reminder text (e.g. "(Flying creatures can't be blocked...)")
    const opens = part.includes('(');
    const closes = part.includes(')');
    if (opens) inParens = true;
    segs.push({ type: 'text', value: part, italic: baseItalic || inParens });
    if (closes) inParens = false;
  }
  return segs;
}

interface LayoutLine {
  segments: RichSegment[];
  isFlavor: boolean;
  isSpacer?: boolean;
  loyaltyBadge?: string | null;
}

function layoutRichText(
  ctx: CanvasRenderingContext2D,
  oracleText: string,
  flavorText: string,
  maxWidth: number,
  fontSize: number
): LayoutLine[] {
  const lines: LayoutLine[] = [];
  const pipSize = fontSize * 0.96;

  const measureSeg = (s: RichSegment) => {
    if (s.type === 'mana') return pipSize + 2;
    ctx.font = `${s.italic ? 'italic ' : ''}${fontSize}px Georgia, "Times New Roman", serif`;
    return ctx.measureText(s.value).width;
  };

  const oracleParagraphs = (oracleText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  oracleParagraphs.forEach((para, pIdx) => {
    // Detect Planeswalker loyalty prefix like "+1:" or "-3:" or "0:"
    let loyaltyBadge: string | null = null;
    let body = para;
    const pwMatch = /^([+−-]?\d+|0|[+−-]?X):\s*(.+)$/.exec(para);
    if (pwMatch) {
      loyaltyBadge = pwMatch[1].replace('-', '−');
      body = pwMatch[2];
    }

    const effectiveMaxW = loyaltyBadge ? maxWidth - fontSize * 2.5 : maxWidth;
    const tokens = tokenizeLine(body, false);
    let current: RichSegment[] = [];
    let currentW = 0;
    let firstLine = true;

    for (const seg of tokens) {
      if (seg.type === 'space' && current.length === 0) continue;
      const w = measureSeg(seg);
      if (current.length > 0 && currentW + w > effectiveMaxW) {
        // Trim trailing space
        while (current.length > 0 && current[current.length - 1].type === 'space') {
          current.pop();
        }
        lines.push({
          segments: current,
          isFlavor: false,
          loyaltyBadge: firstLine ? loyaltyBadge : null,
        });
        firstLine = false;
        current = seg.type === 'space' ? [] : [seg];
        currentW = seg.type === 'space' ? 0 : w;
      } else {
        current.push(seg);
        currentW += w;
      }
    }
    if (current.length > 0) {
      while (current.length > 0 && current[current.length - 1].type === 'space') {
        current.pop();
      }
      lines.push({
        segments: current,
        isFlavor: false,
        loyaltyBadge: firstLine ? loyaltyBadge : null,
      });
    }
    if (pIdx < oracleParagraphs.length - 1) {
      lines.push({ segments: [], isFlavor: false, isSpacer: true });
    }
  });

  const cleanFlavor = (flavorText || '').trim();
  if (cleanFlavor) {
    if (lines.length > 0) {
      lines.push({ segments: [], isFlavor: true, isSpacer: true });
    }
    const flavorParas = cleanFlavor.replace(/\r\n/g, '\n').split('\n');
    for (const fp of flavorParas) {
      const tokens = tokenizeLine(fp.trim(), true);
      let current: RichSegment[] = [];
      let currentW = 0;
      for (const seg of tokens) {
        if (seg.type === 'space' && current.length === 0) continue;
        const w = measureSeg(seg);
        if (current.length > 0 && currentW + w > maxWidth) {
          while (current.length > 0 && current[current.length - 1].type === 'space') {
            current.pop();
          }
          lines.push({ segments: current, isFlavor: true });
          current = seg.type === 'space' ? [] : [seg];
          currentW = seg.type === 'space' ? 0 : w;
        } else {
          current.push(seg);
          currentW += w;
        }
      }
      if (current.length > 0) {
        lines.push({ segments: current, isFlavor: true });
      }
    }
  }

  return lines;
}

function drawRulesBoxContent(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cfg: ProxyDesignConfig,
  textColor: string
) {
  const padX = 22;
  const padY = 16;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;

  const baseSize = Math.round(25 * Math.max(0.7, Math.min(1.3, cfg.rulesFontScale || 1)));
  let fontSize = baseSize;
  let laidOut: LayoutLine[] = [];
  let totalHeight = 0;

  while (fontSize >= 13) {
    laidOut = layoutRichText(ctx, cfg.oracleText, cfg.flavorText, innerW, fontSize);
    const lineH = fontSize * 1.24;
    const spacerH = fontSize * 0.48;
    totalHeight = laidOut.reduce((sum, l) => sum + (l.isSpacer ? spacerH : lineH), 0);
    if (totalHeight <= innerH) break;
    fontSize -= 1;
  }

  const lineH = fontSize * 1.24;
  const spacerH = fontSize * 0.48;
  const pipRadius = fontSize * 0.43;

  // Vertically center nicely inside the text box
  let cursorY = y + padY + Math.max(0, (innerH - totalHeight) / 2);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 4, y + 4, w - 8, h - 8);
  ctx.clip();

  let drewFlavorDivider = false;
  for (const line of laidOut) {
    if (line.isSpacer) {
      if (line.isFlavor && !drewFlavorDivider) {
        drewFlavorDivider = true;
        ctx.strokeStyle = 'rgba(0,0,0,0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + padX + 24, cursorY + spacerH * 0.5);
        ctx.lineTo(x + w - padX - 24, cursorY + spacerH * 0.5);
        ctx.stroke();
      }
      cursorY += spacerH;
      continue;
    }

    let cursorX = x + padX;
    const textMidY = cursorY + lineH * 0.52;

    if (line.loyaltyBadge) {
      // Draw mini loyalty cost shield on the left
      const bw = fontSize * 1.95;
      const bh = fontSize * 1.15;
      roundRectPath(ctx, cursorX, textMidY - bh / 2, bw, bh, 5);
      ctx.fillStyle = '#1d1b1a';
      ctx.fill();
      ctx.strokeStyle = '#c8b896';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(fontSize * 0.8)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(line.loyaltyBadge, cursorX + bw / 2, textMidY + 1);
      cursorX += bw + 10;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (const seg of line.segments) {
      if (seg.type === 'mana') {
        drawManaPip(ctx, seg.value, cursorX + pipRadius + 1, textMidY, pipRadius, false);
        cursorX += pipRadius * 2 + 3;
      } else {
        ctx.font = `${seg.italic ? 'italic ' : ''}${fontSize}px Georgia, "Times New Roman", serif`;
        ctx.fillStyle = line.isFlavor ? 'rgba(25,20,14,0.82)' : textColor;
        ctx.fillText(seg.value, cursorX, textMidY);
        cursorX += ctx.measureText(seg.value).width;
      }
    }

    cursorY += lineH;
  }

  ctx.restore();
}

function drawSetSymbol(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  rarity: ProxyRarity
) {
  ctx.save();
  // Iconic diamond-hex Planeswalker/Proxy emblem colored by rarity
  const grad = ctx.createLinearGradient(cx - size, cy - size, cx + size, cy + size);
  if (rarity === 'mythic') {
    grad.addColorStop(0, '#ffae42');
    grad.addColorStop(0.5, '#d9480f');
    grad.addColorStop(1, '#7a1c04');
  } else if (rarity === 'rare') {
    grad.addColorStop(0, '#fff0a8');
    grad.addColorStop(0.5, '#d4a238');
    grad.addColorStop(1, '#7a5611');
  } else if (rarity === 'uncommon') {
    grad.addColorStop(0, '#f2f7fa');
    grad.addColorStop(0.5, '#9cb0bd');
    grad.addColorStop(1, '#4c5e69');
  } else {
    grad.addColorStop(0, '#44413e');
    grad.addColorStop(1, '#12100f');
  }

  ctx.beginPath();
  ctx.moveTo(cx, cy - size);
  ctx.lineTo(cx + size * 0.86, cy - size * 0.25);
  ctx.lineTo(cx + size * 0.55, cy + size);
  ctx.lineTo(cx - size * 0.55, cy + size);
  ctx.lineTo(cx - size * 0.86, cy - size * 0.25);
  ctx.closePath();

  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = rarity === 'common' ? '#d4cfc8' : '#120f0c';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Inner sparkle cut
  ctx.beginPath();
  ctx.moveTo(cx, cy - size * 0.52);
  ctx.lineTo(cx + size * 0.34, cy);
  ctx.lineTo(cx, cy + size * 0.52);
  ctx.lineTo(cx - size * 0.34, cy);
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function drawLegendaryCrown(
  ctx: CanvasRenderingContext2D,
  w: number,
  palette: FramePalette,
  twoPinlines: [string, string] | null
) {
  ctx.save();
  const crownGrad = ctx.createLinearGradient(44, 0, w - 44, 0);
  if (twoPinlines) {
    crownGrad.addColorStop(0, twoPinlines[0]);
    crownGrad.addColorStop(0.5, palette.pinlineLight);
    crownGrad.addColorStop(1, twoPinlines[1]);
  } else {
    crownGrad.addColorStop(0, palette.outerDark);
    crownGrad.addColorStop(0.25, palette.pinlineLight);
    crownGrad.addColorStop(0.5, palette.pinline);
    crownGrad.addColorStop(0.75, palette.pinlineLight);
    crownGrad.addColorStop(1, palette.outerDark);
  }

  // Ornate pointed top crown band
  ctx.beginPath();
  ctx.moveTo(36, 98);
  ctx.lineTo(36, 48);
  ctx.lineTo(54, 34);
  ctx.lineTo(96, 44);
  ctx.lineTo(132, 30);
  ctx.lineTo(w / 2, 40);
  ctx.lineTo(w - 132, 30);
  ctx.lineTo(w - 96, 44);
  ctx.lineTo(w - 54, 34);
  ctx.lineTo(w - 36, 48);
  ctx.lineTo(w - 36, 98);
  ctx.lineTo(w - 50, 98);
  ctx.lineTo(w - 50, 56);
  ctx.lineTo(50, 56);
  ctx.lineTo(50, 98);
  ctx.closePath();

  ctx.fillStyle = crownGrad;
  ctx.fill();
  ctx.strokeStyle = '#120e0a';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.restore();
}

function drawHoloStamp(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
  ctx.save();
  // Outer bevel
  ctx.beginPath();
  ctx.ellipse(cx, cy, 32, 16, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#14110e';
  ctx.fill();

  const grad = ctx.createLinearGradient(cx - 28, cy - 12, cx + 28, cy + 12);
  grad.addColorStop(0, '#c8d6e5');
  grad.addColorStop(0.25, '#f6e58d');
  grad.addColorStop(0.5, '#7ed6df');
  grad.addColorStop(0.75, '#e0aaff');
  grad.addColorStop(1, '#f8c291');

  ctx.beginPath();
  ctx.ellipse(cx, cy, 27, 12.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Mini planeswalker crest hint inside stamp
  ctx.strokeStyle = 'rgba(20,16,12,0.45)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 8);
  ctx.lineTo(cx, cy + 8);
  ctx.moveTo(cx - 8, cy - 6);
  ctx.lineTo(cx - 5, cy + 7);
  ctx.moveTo(cx + 8, cy - 6);
  ctx.lineTo(cx + 5, cy + 7);
  ctx.stroke();
  ctx.restore();
}

function drawFoilSheen(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0.0, 'rgba(255, 80, 140, 0.08)');
  grad.addColorStop(0.22, 'rgba(255, 220, 80, 0.16)');
  grad.addColorStop(0.45, 'rgba(80, 240, 190, 0.14)');
  grad.addColorStop(0.68, 'rgba(100, 160, 255, 0.18)');
  grad.addColorStop(0.88, 'rgba(210, 110, 255, 0.12)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.05)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Diagonal specular glint
  const glint = ctx.createLinearGradient(w * 0.15, 0, w * 0.72, h * 0.65);
  glint.addColorStop(0, 'rgba(255,255,255,0)');
  glint.addColorStop(0.47, 'rgba(255,255,255,0)');
  glint.addColorStop(0.5, 'rgba(255,255,255,0.22)');
  glint.addColorStop(0.53, 'rgba(255,255,255,0)');
  glint.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glint;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

export function renderProxyCardToCanvas(
  canvas: HTMLCanvasElement,
  cfg: ProxyDesignConfig,
  artImg: HTMLImageElement | null
) {
  const bleed = cfg.includeBleed ? BLEED_PX : 0;
  const totalW = CARD_WIDTH + bleed * 2;
  const totalH = CARD_HEIGHT + bleed * 2;

  if (canvas.width !== totalW || canvas.height !== totalH) {
    canvas.width = totalW;
    canvas.height = totalH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.clearRect(0, 0, totalW, totalH);

  const { primary } = detectColorsFromConfig(cfg);
  const palette = PALETTES[primary];
  const twoPinlines = detectTwoPinlines(cfg);

  const borderFill =
    cfg.borderStyle === 'white'
      ? '#f3f1ea'
      : cfg.borderStyle === 'gold'
        ? '#c79e3b'
        : cfg.borderStyle === 'silver'
          ? '#a8b0b8'
          : '#0e0d0c';

  const isFullArtArt =
    cfg.frameStyle === 'borderless' ||
    cfg.frameStyle === 'textless' ||
    cfg.borderStyle === 'borderless';
  const isExtended = cfg.frameStyle === 'extended';
  const isShowcase = cfg.frameStyle === 'showcase';
  const isRetro = cfg.frameStyle === 'retro';
  const isTextless = cfg.frameStyle === 'textless';

  // 1. Outer Bleed / Card Base
  if (bleed > 0) {
    if (isFullArtArt && artImg) {
      drawArtInRect(ctx, artImg, 0, 0, totalW, totalH, cfg, palette);
    } else {
      ctx.fillStyle = borderFill;
      ctx.fillRect(0, 0, totalW, totalH);
    }
  }

  ctx.translate(bleed, bleed);

  const W = CARD_WIDTH;
  const H = CARD_HEIGHT;

  // Clip rounded MTG card corners when not exporting with print bleed
  if (bleed === 0) {
    roundRectPath(ctx, 0, 0, W, H, 32);
    ctx.clip();
  }

  // Fill card border base
  ctx.fillStyle = borderFill;
  ctx.fillRect(0, 0, W, H);

  // 2. Frame Background & Artwork Layer
  if (isFullArtArt) {
    // Full-bleed edge-to-edge artwork
    drawArtInRect(ctx, artImg, 0, 0, W, H, cfg, palette);

    // Subtle dark gradient at bottom so footer & floating plates stay razor-sharp
    const botGrad = ctx.createLinearGradient(0, H * 0.52, 0, H);
    botGrad.addColorStop(0, 'rgba(0,0,0,0)');
    botGrad.addColorStop(0.55, 'rgba(8,7,6,0.35)');
    botGrad.addColorStop(1, 'rgba(8,7,6,0.88)');
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, H * 0.52, W, H * 0.48);

    // Subtle top gradient behind title bar
    const topGrad = ctx.createLinearGradient(0, 0, 0, 145);
    topGrad.addColorStop(0, 'rgba(8,7,6,0.62)');
    topGrad.addColorStop(1, 'rgba(8,7,6,0)');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, W, 145);
  } else {
    // Colored Frame Texture Slab inside black/white/gold border
    const frameX = 28;
    const frameY = 28;
    const frameW = W - 56;
    const frameH = H - 96;

    roundRectPath(ctx, frameX, frameY, frameW, frameH, 16);
    const frameGrad = ctx.createLinearGradient(frameX, frameY, frameX + frameW, frameY + frameH);
    if (twoPinlines) {
      frameGrad.addColorStop(0, twoPinlines[0]);
      frameGrad.addColorStop(0.5, palette.outer);
      frameGrad.addColorStop(1, twoPinlines[1]);
    } else if (isShowcase) {
      frameGrad.addColorStop(0, '#4a3514');
      frameGrad.addColorStop(0.5, '#2b1e0a');
      frameGrad.addColorStop(1, '#5e4318');
    } else {
      frameGrad.addColorStop(0, palette.outer);
      frameGrad.addColorStop(0.55, palette.outerDark);
      frameGrad.addColorStop(1, palette.outer);
    }
    ctx.fillStyle = frameGrad;
    ctx.fill();

    // Subtle brushed grain overlay for classic/modern feel
    ctx.save();
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    for (let gy = frameY; gy < frameY + frameH; gy += 6) {
      ctx.fillRect(frameX, gy, frameW, 1);
    }
    ctx.restore();

    // Showcase double gold inner filigree trim
    if (isShowcase) {
      roundRectPath(ctx, frameX + 8, frameY + 8, frameW - 16, frameH - 16, 12);
      ctx.strokeStyle = '#e6c26e';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Artwork Window
    const artX = isExtended ? 0 : isRetro ? 58 : 48;
    const artY = isRetro ? 116 : 112;
    const artW = isExtended ? W : W - artX * 2;
    const artH = isRetro ? 464 : 472;

    drawArtInRect(ctx, artImg, artX, artY, artW, artH, cfg, palette);

    if (!isExtended) {
      ctx.strokeStyle = isShowcase ? '#e6c26e' : isRetro ? '#261f18' : '#120e0a';
      ctx.lineWidth = isRetro ? 4 : 3;
      ctx.strokeRect(artX, artY, artW, artH);
    }
  }

  // 3. Legendary Crown (if toggled)
  if (cfg.isLegendary && !isRetro) {
    drawLegendaryCrown(ctx, W, palette, twoPinlines);
  }

  // 4. Title Bar & Mana Cost
  const hasNickname = cfg.nickname.trim().length > 0;
  const plateX = 44;
  const plateY = 48;
  const plateW = W - 88;
  const plateH = 56;

  // Pinline stroke helper
  const pinlineStroke = () => {
    if (twoPinlines) {
      const g = ctx.createLinearGradient(plateX, 0, plateX + plateW, 0);
      g.addColorStop(0, twoPinlines[0]);
      g.addColorStop(1, twoPinlines[1]);
      return g;
    }
    return isShowcase ? '#e6c26e' : palette.pinline;
  };

  roundRectPath(ctx, plateX, plateY, plateW, plateH, isRetro ? 4 : 26);
  ctx.fillStyle = isFullArtArt
    ? 'rgba(18, 16, 14, 0.72)'
    : isShowcase
      ? 'rgba(24, 17, 8, 0.88)'
      : palette.plateBg;
  ctx.fill();
  ctx.strokeStyle = pinlineStroke();
  ctx.lineWidth = 3;
  ctx.stroke();

  // Inner dark highlight border
  roundRectPath(ctx, plateX + 2, plateY + 2, plateW - 4, plateH - 4, isRetro ? 3 : 24);
  ctx.strokeStyle = isFullArtArt || isShowcase ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Mana Cost Pips (right-aligned inside title bar)
  const manaTokens = parseManaTokens(cfg.manaCost);
  const pipR = 16;
  const pipGap = 35;
  let manaLeftX = plateX + plateW - 18;
  if (manaTokens.length > 0) {
    for (let i = manaTokens.length - 1; i >= 0; i--) {
      const cx = manaLeftX - pipR;
      drawManaPip(ctx, manaTokens[i], cx, plateY + plateH / 2, pipR, true);
      manaLeftX -= pipGap;
    }
  }

  // Card Title Text (auto-shrinks to fit available width before mana cost)
  const titleText = hasNickname ? cfg.nickname.trim() : cfg.name.trim() || 'Untitled Card';
  const maxTitleW = Math.max(120, manaLeftX - (plateX + 22) - 8);
  let titleSize = Math.round(31 * Math.max(0.75, Math.min(1.25, cfg.titleFontScale || 1)));
  ctx.font = `700 ${titleSize}px Georgia, "Times New Roman", serif`;
  while (titleSize > 16 && ctx.measureText(titleText).width > maxTitleW) {
    titleSize -= 1;
    ctx.font = `700 ${titleSize}px Georgia, "Times New Roman", serif`;
  }
  ctx.fillStyle = isFullArtArt || isShowcase ? palette.darkPlateText : palette.textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleText, plateX + 20, plateY + plateH / 2 + 1);

  // Optional Godzilla-style real card name subtitle bar underneath nickname
  if (hasNickname) {
    const subW = Math.min(plateW - 80, 440);
    const subX = plateX + 34;
    const subY = plateY + plateH - 2;
    const subH = 30;
    roundRectPath(ctx, subX, subY, subW, subH, 10);
    ctx.fillStyle = 'rgba(18, 15, 12, 0.84)';
    ctx.fill();
    ctx.strokeStyle = pinlineStroke();
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#f2e6cb';
    ctx.font = 'italic 600 17px Georgia, serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(cfg.name.trim() || 'Original Card Name', subX + 16, subY + subH / 2 + 1);
  }

  // 5. Type Line Bar & Rules Box (omitted for Textless mode)
  if (!isTextless) {
    const typeY = isFullArtArt ? 592 : 590;
    const typeH = 48;

    // Rules Box Frame first so Type Bar overlaps cleanly
    const boxX = 48;
    const boxY = typeY + typeH - 4;
    const boxW = W - 96;
    const boxH = 316;

    roundRectPath(ctx, boxX, boxY, boxW, boxH, isRetro ? 4 : 10);
    ctx.fillStyle = isFullArtArt
      ? palette.textBoxBgAlpha
      : isShowcase
        ? 'rgba(246, 238, 218, 0.94)'
        : palette.textBoxBg;
    ctx.fill();
    ctx.strokeStyle = pinlineStroke();
    ctx.lineWidth = 3;
    ctx.stroke();

    // Inner subtle border on text box
    roundRectPath(ctx, boxX + 3, boxY + 3, boxW - 6, boxH - 6, isRetro ? 2 : 8);
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Rules + Flavor Text Content
    drawRulesBoxContent(ctx, boxX, boxY, boxW, boxH, cfg, palette.textColor);

    // Type Line Plate
    roundRectPath(ctx, plateX, typeY, plateW, typeH, isRetro ? 4 : 22);
    ctx.fillStyle = isFullArtArt
      ? 'rgba(18, 16, 14, 0.78)'
      : isShowcase
        ? 'rgba(24, 17, 8, 0.90)'
        : palette.plateBg;
    ctx.fill();
    ctx.strokeStyle = pinlineStroke();
    ctx.lineWidth = 3;
    ctx.stroke();

    // Set Symbol on right of Type Bar
    drawSetSymbol(ctx, plateX + plateW - 30, typeY + typeH / 2, 14, cfg.rarity);

    // Type Line Text
    const typeText = cfg.typeLine.trim() || 'Creature';
    const maxTypeW = plateW - 76;
    let typeSize = 23;
    ctx.font = `700 ${typeSize}px Georgia, "Times New Roman", serif`;
    while (typeSize > 14 && ctx.measureText(typeText).width > maxTypeW) {
      typeSize -= 1;
      ctx.font = `700 ${typeSize}px Georgia, "Times New Roman", serif`;
    }
    ctx.fillStyle = isFullArtArt || isShowcase ? palette.darkPlateText : palette.textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(typeText, plateX + 20, typeY + typeH / 2 + 1);
  }

  // 6. Power / Toughness Box OR Planeswalker Loyalty Shield
  const hasPT = cfg.power.trim().length > 0 || cfg.toughness.trim().length > 0;
  const hasLoyalty = cfg.loyalty.trim().length > 0;

  if (hasPT) {
    const ptW = 128;
    const ptH = 54;
    const ptX = W - 40 - ptW;
    const ptY = H - 108;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    roundRectPath(ctx, ptX, ptY, ptW, ptH, 14);
    ctx.fillStyle = isFullArtArt ? 'rgba(20,18,15,0.88)' : palette.ptBg;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = pinlineStroke();
    ctx.lineWidth = 3.5;
    ctx.stroke();

    const ptLabel = `${cfg.power.trim() || '0'}/${cfg.toughness.trim() || '0'}`;
    ctx.fillStyle = isFullArtArt ? '#f8f2e2' : palette.textColor;
    ctx.font = '800 32px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ptLabel, ptX + ptW / 2, ptY + ptH / 2 + 1);
    ctx.restore();
  } else if (hasLoyalty) {
    const lx = W - 88;
    const ly = H - 82;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(lx, ly - 32);
    ctx.lineTo(lx + 42, ly - 16);
    ctx.lineTo(lx + 34, ly + 20);
    ctx.lineTo(lx, ly + 36);
    ctx.lineTo(lx - 34, ly + 20);
    ctx.lineTo(lx - 42, ly - 16);
    ctx.closePath();
    ctx.fillStyle = '#141210';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#d6b25e';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cfg.loyalty.trim(), lx, ly + 3);
    ctx.restore();
  }

  // 7. Holofoil Stamp (Rare / Mythic)
  if (cfg.showHoloStamp && !isRetro) {
    drawHoloStamp(ctx, W / 2, H - 86);
  }

  // 8. Collector Footer (Set Code · Number · Artist · Proxy Notice)
  const footerTextColor =
    cfg.borderStyle === 'white' && !isFullArtArt ? '#221e18' : '#e6dfd1';
  ctx.fillStyle = footerTextColor;
  ctx.font = '700 14px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  const rarityLetter = cfg.rarity[0].toUpperCase();
  const numStr = (cfg.collectorNumber || '001').padStart(3, '0');
  const setStr = (cfg.setCode || 'PRX').toUpperCase();
  ctx.fillText(`${numStr}  ${rarityLetter}`, 44, H - 46);
  ctx.fillText(`${setStr} • EN   ✎ ${cfg.artist.trim() || 'Custom Artwork'}`, 44, H - 27);

  if (cfg.showProxyNotice) {
    ctx.textAlign = 'right';
    ctx.font = '600 13px system-ui, -apple-system, sans-serif';
    ctx.fillStyle =
      cfg.borderStyle === 'white' && !isFullArtArt
        ? 'rgba(34,30,24,0.72)'
        : 'rgba(230,223,209,0.78)';
    ctx.fillText('CUSTOM PROXY · NOT FOR SALE', W - 44, H - 30);
  }

  // 9. Optional Foil Sheen Overlay
  if (cfg.foilOverlay) {
    drawFoilSheen(ctx, W, H);
  }

  ctx.restore();
}
