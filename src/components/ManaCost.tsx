import React from 'react';

const SYMBOL_STYLES: Record<string, { bg: string; color: string; border: string; label?: string }> = {
  W: { bg: '#f8f3dc', color: '#2b2416', border: '#e5d396' },
  U: { bg: '#1c77d2', color: '#f0f8ff', border: '#66b8ff' },
  B: { bg: '#30253a', color: '#e6d6f5', border: '#8f6ea8' },
  R: { bg: '#cf3e2c', color: '#fff3ef', border: '#ff7d66' },
  G: { bg: '#1e824c', color: '#ebfff4', border: '#55d891' },
  C: { bg: '#95a0ad', color: '#141920', border: '#d2dae3', label: '◇' },
  T: { bg: '#c4bdb0', color: '#1b1814', border: '#e2dbd0', label: '↻' },
  Q: { bg: '#22262e', color: '#f1ece1', border: '#8d97a6', label: '↺' },
  E: { bg: '#273142', color: '#7dd3fc', border: '#38bdf8', label: '⚡' },
  S: { bg: '#b8dcf0', color: '#132a3b', border: '#e0f4ff', label: '❄' },
};

export const ManaSymbol: React.FC<{ symbol: string; size?: 'xs' | 'sm' | 'md' | 'lg' }> = ({
  symbol,
  size = 'sm',
}) => {
  const clean = symbol.replace(/[{}]/g, '').toUpperCase();
  const dims =
    size === 'xs'
      ? 'w-3.5 h-3.5 text-[9px]'
      : size === 'sm'
        ? 'w-4 h-4 text-[10px]'
        : size === 'md'
          ? 'w-5 h-5 text-[11px]'
          : 'w-6 h-6 text-xs';

  // Hybrid mana like W/U or 2/G or B/P
  if (clean.includes('/')) {
    const [a, b] = clean.split('/');
    const styleA = SYMBOL_STYLES[a] || { bg: '#b7bdc7', color: '#171b22', border: '#dce1e8' };
    const styleB = SYMBOL_STYLES[b] || { bg: '#95a0ad', color: '#171b22', border: '#dce1e8' };
    const isPhyrexian = b === 'P';
    return (
      <span
        title={`{${clean}}`}
        className={`inline-flex items-center justify-center rounded-full font-bold leading-none select-none shadow-sm shrink-0 ${dims}`}
        style={{
          background: isPhyrexian
            ? styleA.bg
            : `linear-gradient(135deg, ${styleA.bg} 50%, ${styleB.bg} 50%)`,
          color: styleA.color,
          border: `1px solid ${styleA.border}`,
        }}
      >
        {isPhyrexian ? 'Φ' : `${a}/${b}`}
      </span>
    );
  }

  const preset = SYMBOL_STYLES[clean];
  if (preset) {
    return (
      <span
        title={`{${clean}}`}
        className={`inline-flex items-center justify-center rounded-full font-bold leading-none select-none shadow-sm shrink-0 ${dims}`}
        style={{
          backgroundColor: preset.bg,
          color: preset.color,
          border: `1px solid ${preset.border}`,
        }}
      >
        {preset.label || clean}
      </span>
    );
  }

  // Generic numeric / X / Y
  return (
    <span
      title={`{${clean}}`}
      className={`inline-flex items-center justify-center rounded-full font-bold leading-none select-none shadow-sm shrink-0 ${dims}`}
      style={{
        backgroundColor: '#b9bfc7',
        color: '#171b22',
        border: '1px solid #e1e6ec',
      }}
    >
      {clean}
    </span>
  );
};

export const ManaCost: React.FC<{ cost?: string; size?: 'xs' | 'sm' | 'md' | 'lg' }> = ({
  cost,
  size = 'sm',
}) => {
  if (!cost) return null;
  const parts = cost.split(' // ');
  return (
    <span className="inline-flex items-center gap-0.5 flex-wrap">
      {parts.map((part, pIdx) => {
        const matches = part.match(/\{[^}]+\}/g) || [];
        return (
          <React.Fragment key={pIdx}>
            {pIdx > 0 && <span className="mx-1 text-[#98a3b8] text-xs font-semibold">//</span>}
            {matches.map((sym, idx) => (
              <ManaSymbol key={`${pIdx}-${idx}`} symbol={sym} size={size} />
            ))}
          </React.Fragment>
        );
      })}
    </span>
  );
};

export const ColorIdentityPips: React.FC<{ colors: string[]; size?: 'xs' | 'sm' | 'md' }> = ({
  colors,
  size = 'sm',
}) => {
  const list = colors && colors.length > 0 ? colors : ['C'];
  return (
    <span className="inline-flex items-center gap-1">
      {list.map((c) => (
        <ManaSymbol key={c} symbol={c} size={size} />
      ))}
    </span>
  );
};

export const OracleText: React.FC<{ text?: string }> = ({ text }) => {
  if (!text) return <p className="text-[15px] text-[#5a4325] italic">No rules text.</p>;
  const lines = text.split('\n');
  return (
    <div className="space-y-2 text-[15.5px] leading-relaxed text-[#2a1c0d]">
      {lines.map((line, i) => {
        if (line.trim() === '//') {
          return <div key={i} className="arena-divider my-2" />;
        }
        const tokens = line.split(/(\{[^}]+\})/g);
        return (
          <p key={i}>
            {tokens.map((tok, j) =>
              tok.startsWith('{') && tok.endsWith('}') ? (
                <span key={j} className="inline-block align-middle mx-0.5 -mt-0.5">
                  <ManaSymbol symbol={tok} size="xs" />
                </span>
              ) : (
                <React.Fragment key={j}>{tok}</React.Fragment>
              )
            )}
          </p>
        );
      })}
    </div>
  );
};
