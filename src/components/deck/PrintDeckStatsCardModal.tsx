import React, { useMemo, useRef, useState } from 'react';
import { Download, Printer, Scissors, X } from 'lucide-react';
import type { CommanderDeck } from '../../types';
import { formatUsd, type DeckStats } from '../../utils/mtg';
import {
  buildPrintableDeckCardData,
  buildPrintableDeckStatsDocument,
  type PrintStatsCardOptions,
} from '../../utils/printDeckStatsCard';

interface PrintDeckStatsCardModalProps {
  open: boolean;
  deck: CommanderDeck;
  deckStats: DeckStats;
  onClose: () => void;
}

export const PrintDeckStatsCardModal: React.FC<PrintDeckStatsCardModalProps> = ({
  open,
  deck,
  deckStats,
  onClose,
}) => {
  const [options, setOptions] = useState<PrintStatsCardOptions>({
    theme: 'parchment',
    size: 'standard',
    showCutGuides: true,
    showCommanderArt: true,
    showValue: false,
    showNotableCards: true,
    copies: 1,
    customNote: '',
  });
  const [printing, setPrinting] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const cardData = useMemo(
    () => buildPrintableDeckCardData(deck, deckStats),
    [deck, deckStats]
  );

  const printableHtml = useMemo(
    () => buildPrintableDeckStatsDocument(cardData, options),
    [cardData, options]
  );

  if (!open) return null;

  const handlePrint = () => {
    setPrinting(true);
    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      iframeRef.current = iframe;

      const doc = iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        document.body.removeChild(iframe);
        setPrinting(false);
        return;
      }

      doc.open();
      doc.write(printableHtml);
      doc.close();

      const triggerPrint = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } finally {
          window.setTimeout(() => {
            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
            if (iframeRef.current === iframe) iframeRef.current = null;
            setPrinting(false);
          }, 800);
        }
      };

      // Give background art image (if any) a brief moment to settle before opening the print dialog
      window.setTimeout(triggerPrint, 280);
    } catch {
      setPrinting(false);
    }
  };

  const handleDownloadHtml = () => {
    const blob = new Blob([printableHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (deck.name || 'commander-deck')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    a.href = url;
    a.download = `${safeName || 'deck'}-stats-card.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isInkSaver = options.theme === 'ink-saver';
  const notableText =
    cardData.gameChangers.length > 0
      ? `GC: ${cardData.gameChangers.slice(0, 3).join(', ')}${cardData.gameChangers.length > 3 ? ` +${cardData.gameChangers.length - 3}` : ''}`
      : cardData.topSaltyCards.length > 0
        ? `Spicy: ${cardData.topSaltyCards.slice(0, 2).map((s) => s.name).join(', ')}`
        : '';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-b from-[#3b2413] to-[#231409] px-5 py-3.5 border-b border-[#8a682a] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Printer className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-base sm:text-lg font-black text-[#f3dc8f] tracking-wider truncate">
                PRINT DECK STATS CARD (2.5&quot; × 3.5&quot;)
              </h2>
              <div className="text-xs text-[#e0cba0] truncate">
                Sleeve-sized Rule 0 &amp; stats card for <strong>{deck.name}</strong>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#f0e4c6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content: Live Card Preview (Left) + Print Options (Right) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          {/* Live Scaled Card Preview */}
          <div className="md:col-span-6 flex flex-col items-center justify-center gap-2.5">
            <div className="text-[11px] font-arena font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1.5">
              <Scissors className="w-3.5 h-3.5" />
              Live Preview — Prints at Exact{' '}
              {options.size === 'inner-sleeve' ? '2.44" × 3.44"' : '2.5" × 3.5"'}
            </div>

            {/* Aspect-ratio 2.5 : 3.5 true-scale interactive preview (300px × 420px on screen) */}
            <div
              className={`relative p-2.5 ${
                options.showCutGuides ? 'border border-dashed border-[#8a7a5c]/70 rounded-[4px]' : ''
              }`}
            >
              <div
                className={`w-[300px] h-[420px] rounded-[13px] p-[9px] shadow-2xl flex flex-col overflow-hidden ${
                  isInkSaver
                    ? 'bg-white border-2 border-[#222]'
                    : 'bg-[#1b1209] border border-[#0d0804]'
                }`}
              >
                <div
                  className={`flex-1 flex flex-col rounded-[8px] overflow-hidden ${
                    isInkSaver
                      ? 'bg-white border border-[#444]'
                      : 'bg-[#f5ebd1] border border-[#9c7933]'
                  }`}
                >
                  {/* Card Header */}
                  <div
                    className={`px-2.5 py-2 border-b ${
                      isInkSaver
                        ? 'bg-[#f3f3f3] text-[#111] border-[#333]'
                        : 'bg-[#2f1d0e] text-[#f6e19b] border-[#8a682a]'
                    }`}
                    style={
                      options.showCommanderArt && cardData.commanderArt && !isInkSaver
                        ? {
                            backgroundImage: `linear-gradient(180deg, rgba(28,16,7,0.72), rgba(28,16,7,0.88)), url('${cardData.commanderArt}')`,
                            backgroundSize: 'cover',
                            backgroundPosition: 'center 22%',
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="font-arena text-[13px] font-black truncate leading-tight">
                        {cardData.deckName}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {(cardData.colorIdentity.length > 0 ? cardData.colorIdentity : ['C']).map(
                          (col) => {
                            const row = cardData.manaRows.find((r) => r.code === col);
                            return (
                              <span
                                key={col}
                                className="w-4 h-4 rounded-full border text-[9px] font-black flex items-center justify-center"
                                style={{
                                  backgroundColor: row?.bg || '#d4d8dc',
                                  color: row?.fg || '#23272c',
                                  borderColor: row?.border || '#666e77',
                                }}
                              >
                                {col}
                              </span>
                            );
                          }
                        )}
                      </div>
                    </div>
                    <div className="text-[10px] opacity-90 truncate mt-0.5">
                      ★ {cardData.commanderLine}
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="flex-1 p-2 flex flex-col gap-1.5 text-[#1f140a]">
                    {/* Top 3 Rule 0 KPI Boxes */}
                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        {
                          label: 'BRACKET',
                          val: `B${cardData.bracketLevel}`,
                          sub: cardData.bracketName,
                        },
                        {
                          label: 'SALT',
                          val: cardData.saltScore.toFixed(1),
                          sub: cardData.saltRating,
                        },
                        {
                          label: 'AVG MV',
                          val: cardData.avgCmc.toFixed(2),
                          sub: `${cardData.landCount} Lands`,
                        },
                      ].map((k) => (
                        <div
                          key={k.label}
                          className={`rounded-[4px] py-1 px-1 text-center border ${
                            isInkSaver
                              ? 'bg-[#fafafa] border-[#999]'
                              : 'bg-[#fcf6e5] border-[#b29356]'
                          }`}
                        >
                          <div className="text-[7.5px] font-extrabold tracking-wider opacity-75">
                            {k.label}
                          </div>
                          <div className="text-[14px] font-black leading-tight">{k.val}</div>
                          <div className="text-[8px] truncate opacity-80">{k.sub}</div>
                        </div>
                      ))}
                    </div>

                    {/* Rule 0 Flags Strip */}
                    <div
                      className={`flex items-center justify-between px-1.5 py-0.5 rounded-[3px] border text-[8.5px] ${
                        isInkSaver
                          ? 'bg-[#f5f5f5] border-[#bbb] text-[#111]'
                          : 'bg-[#efe2be] border-[#c4aa74] text-[#3d2a12]'
                      }`}
                    >
                      <span className={cardData.gameChangersCount > 0 ? 'font-bold text-[#8f1d14]' : ''}>
                        <strong>GC:</strong> {cardData.gameChangersCount}
                      </span>
                      <span className={cardData.twoCardCombosCount > 0 ? 'font-bold text-[#8f1d14]' : ''}>
                        <strong>2-Card:</strong> {cardData.twoCardCombosCount}
                      </span>
                      <span>
                        <strong>Tutors:</strong> {cardData.tutorsCount}
                      </span>
                      <span className={cardData.extraTurnsCount > 0 ? 'font-bold text-[#8f1d14]' : ''}>
                        <strong>X-Turn:</strong> {cardData.extraTurnsCount}
                      </span>
                      <span className={cardData.mldCount > 0 ? 'font-bold text-[#8f1d14]' : ''}>
                        <strong>MLD:</strong> {cardData.mldCount}
                      </span>
                    </div>

                    {/* Mana Curve */}
                    <div
                      className={`rounded-[4px] px-2 py-1 border ${
                        isInkSaver
                          ? 'bg-white border-[#999]'
                          : 'bg-[#fcf6e5] border-[#bfa368]'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[8px] font-extrabold tracking-wider opacity-80 mb-1">
                        <span>MANA CURVE</span>
                        <span className="font-mono-num">{cardData.nonLandCount} Spells</span>
                      </div>
                      <div className="grid grid-cols-8 gap-1 items-end h-[54px]">
                        {cardData.curve.map((b) => {
                          const pct =
                            b.count > 0
                              ? Math.max(14, Math.round((b.count / cardData.maxCurveCount) * 100))
                              : 0;
                          return (
                            <div
                              key={b.label}
                              className="flex flex-col items-center h-full justify-end"
                            >
                              <div className="text-[8px] font-bold h-2.5 leading-none">
                                {b.count > 0 ? b.count : ''}
                              </div>
                              <div
                                className={`flex-1 w-full flex items-end border-b px-[1px] ${
                                  isInkSaver ? 'border-[#444]' : 'border-[#9c7d42]'
                                }`}
                              >
                                {b.count > 0 && (
                                  <div
                                    className="w-full rounded-t-[2px]"
                                    style={{
                                      height: `${pct}%`,
                                      background: isInkSaver
                                        ? '#333'
                                        : 'linear-gradient(180deg, #b88a2e, #6e4c14)',
                                    }}
                                  />
                                )}
                              </div>
                              <div className="text-[8px] font-bold mt-0.5 opacity-80">
                                {b.label}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Mana Cost vs Production */}
                    <div
                      className={`rounded-[4px] px-2 py-1 border space-y-1 ${
                        isInkSaver
                          ? 'bg-white border-[#999]'
                          : 'bg-[#fcf6e5] border-[#bfa368]'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[8px] font-extrabold tracking-wider opacity-80">
                        <span>MANA COST vs PRODUCTION</span>
                        <span className="font-mono-num">Cost% / Prod%</span>
                      </div>

                      {[
                        { tag: 'COST', key: 'pipPct' as const },
                        { tag: 'PROD', key: 'sourcePct' as const },
                      ].map((rowDef) => (
                        <div key={rowDef.tag} className="flex items-center gap-1.5">
                          <span className="w-7 text-[7.5px] font-extrabold opacity-75 shrink-0">
                            {rowDef.tag}
                          </span>
                          <div
                            className={`flex-1 h-3 rounded-[2px] overflow-hidden flex border ${
                              isInkSaver
                                ? 'border-[#666] bg-[#f0f0f0]'
                                : 'border-[#9c7d42] bg-[#ece0c2]'
                            }`}
                          >
                            {cardData.manaRows
                              .filter((r) => r[rowDef.key] > 0)
                              .map((r) => (
                                <div
                                  key={r.code}
                                  className="h-full flex items-center justify-center text-[7.5px] font-black border-r border-black/20 last:border-r-0"
                                  style={{
                                    width: `${r[rowDef.key]}%`,
                                    backgroundColor: r.bg,
                                    color: r.fg,
                                  }}
                                >
                                  {r[rowDef.key] >= 14 ? r.label : ''}
                                </div>
                              ))}
                          </div>
                        </div>
                      ))}

                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
                        {cardData.manaRows.map((r) => (
                          <span
                            key={r.code}
                            className="inline-flex items-center gap-0.5 text-[8px] font-mono-num"
                          >
                            <span
                              className="w-3 h-3 rounded-full border text-[7px] font-black inline-flex items-center justify-center"
                              style={{
                                backgroundColor: r.bg,
                                color: r.fg,
                                borderColor: r.border,
                              }}
                            >
                              {r.label}
                            </span>
                            {r.pipPct}%/{r.sourcePct}%
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Types & Roles 2-Column Split */}
                    <div className="grid grid-cols-2 gap-1.5 flex-1">
                      <div
                        className={`rounded-[4px] px-1.5 py-1 border ${
                          isInkSaver
                            ? 'bg-white border-[#999]'
                            : 'bg-[#fcf6e5] border-[#bfa368]'
                        }`}
                      >
                        <div className="text-[7.5px] font-extrabold tracking-wider opacity-75 border-b border-black/15 pb-0.5 mb-0.5">
                          TYPES
                        </div>
                        {cardData.typeSummary.map((t) => (
                          <div key={t.label} className="flex justify-between text-[8.5px] leading-tight">
                            <span>{t.label}</span>
                            <strong>{t.count}</strong>
                          </div>
                        ))}
                      </div>

                      <div
                        className={`rounded-[4px] px-1.5 py-1 border ${
                          isInkSaver
                            ? 'bg-white border-[#999]'
                            : 'bg-[#fcf6e5] border-[#bfa368]'
                        }`}
                      >
                        <div className="text-[7.5px] font-extrabold tracking-wider opacity-75 border-b border-black/15 pb-0.5 mb-0.5">
                          ROLES
                        </div>
                        {[
                          { label: 'Ramp', val: cardData.roles.ramp },
                          { label: 'Draw', val: cardData.roles.draw },
                          { label: 'Removal', val: cardData.roles.removal },
                          { label: 'Wipes', val: cardData.roles.wipes },
                          { label: 'Counters', val: cardData.roles.counterspells },
                        ].map((r) => (
                          <div key={r.label} className="flex justify-between text-[8.5px] leading-tight">
                            <span>{r.label}</span>
                            <strong>{r.val}</strong>
                          </div>
                        ))}
                      </div>
                    </div>

                    {options.showNotableCards && notableText && (
                      <div
                        className={`rounded-[3px] px-1.5 py-0.5 border text-[8px] truncate ${
                          isInkSaver
                            ? 'bg-[#f5f5f5] border-[#bbb] text-[#222]'
                            : 'bg-[#f7e6cf] border-[#c69a68] text-[#5b2217]'
                        }`}
                      >
                        {notableText}
                      </div>
                    )}
                  </div>

                  {/* Card Footer */}
                  <div
                    className={`px-2 py-1 border-t ${
                      isInkSaver
                        ? 'bg-[#f3f3f3] border-[#555] text-[#111]'
                        : 'bg-[#ead9ae] border-[#9c7933] text-[#362009]'
                    }`}
                  >
                    <div className="text-[8.5px] font-bold truncate">
                      {options.customNote.trim() ||
                        (cardData.themes.length > 0
                          ? cardData.themes.join(' • ')
                          : 'Commander Deck Stats')}
                    </div>
                    <div className="flex justify-between text-[7.5px] opacity-80">
                      <span>
                        {cardData.totalCards} Cards{cardData.isLegal ? ' • Legal' : ''}
                        {options.showValue ? ` • ${formatUsd(cardData.estimatedValue)}` : ''}
                      </span>
                      <span>{cardData.printedDate}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Print Options Panel */}
          <div className="md:col-span-6 space-y-4">
            <div className="parch-inset p-3.5 space-y-3">
              <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                Paper Style
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions((o) => ({ ...o, theme: 'parchment' }))}
                  className={`p-2.5 rounded-[3px] border text-left cursor-pointer transition-colors ${
                    options.theme === 'parchment'
                      ? 'bg-[#f6e3b0] border-[#6e5018] ring-2 ring-[#c9a24a]'
                      : 'bg-[#fbf3dc] border-[#a9874f] hover:bg-[#f2e2b8]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#2a1606]">Classic Parchment</div>
                  <div className="text-[11px] text-[#5a4325]">Color MTG card frame</div>
                </button>
                <button
                  type="button"
                  onClick={() => setOptions((o) => ({ ...o, theme: 'ink-saver' }))}
                  className={`p-2.5 rounded-[3px] border text-left cursor-pointer transition-colors ${
                    options.theme === 'ink-saver'
                      ? 'bg-[#dce8f5] border-[#2b5276] ring-2 ring-[#2b5276]'
                      : 'bg-[#fbf3dc] border-[#a9874f] hover:bg-[#f2e2b8]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#2a1606]">Clean White</div>
                  <div className="text-[11px] text-[#5a4325]">Ink-saver / B&amp;W friendly</div>
                </button>
              </div>
            </div>

            <div className="parch-inset p-3.5 space-y-3">
              <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                Card Dimensions &amp; Copies
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOptions((o) => ({ ...o, size: 'standard' }))}
                  className={`p-2 rounded-[3px] border text-left cursor-pointer ${
                    options.size === 'standard'
                      ? 'bg-[#f6e3b0] border-[#6e5018] ring-1 ring-[#6e5018]'
                      : 'bg-[#fbf3dc] border-[#a9874f]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#2a1606]">Standard Card</div>
                  <div className="text-[11px] font-mono-num text-[#5a4325]">2.5&quot; × 3.5&quot;</div>
                </button>
                <button
                  type="button"
                  onClick={() => setOptions((o) => ({ ...o, size: 'inner-sleeve' }))}
                  className={`p-2 rounded-[3px] border text-left cursor-pointer ${
                    options.size === 'inner-sleeve'
                      ? 'bg-[#f6e3b0] border-[#6e5018] ring-1 ring-[#6e5018]'
                      : 'bg-[#fbf3dc] border-[#a9874f]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold text-[#2a1606]">Snug Sleeve Fit</div>
                  <div className="text-[11px] font-mono-num text-[#5a4325]">2.44&quot; × 3.44&quot;</div>
                </button>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-semibold text-[#2a1606]">Copies on page:</span>
                <div className="inline-flex rounded-[2px] border border-[#8a682a] overflow-hidden">
                  {([1, 2] as const).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setOptions((o) => ({ ...o, copies: n }))}
                      className={`px-3 py-1 text-xs font-bold cursor-pointer ${
                        options.copies === n
                          ? 'bg-[#2a1606] text-[#f3dc8f]'
                          : 'bg-[#fbf3dc] text-[#4a2c0c]'
                      }`}
                    >
                      {n === 1 ? '1 Card' : '2 Side-by-Side'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="parch-inset p-3.5 space-y-2.5">
              <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                Include on Card
              </div>
              <label className="flex items-center gap-2 text-xs text-[#2a1606] cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.showCutGuides}
                  onChange={(e) => setOptions((o) => ({ ...o, showCutGuides: e.target.checked }))}
                  className="accent-[#7a5428] w-4 h-4"
                />
                Cut lines &amp; corner crop marks
              </label>
              <label className="flex items-center gap-2 text-xs text-[#2a1606] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isInkSaver}
                  checked={options.showCommanderArt && !isInkSaver}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, showCommanderArt: e.target.checked }))
                  }
                  className="accent-[#7a5428] w-4 h-4"
                />
                <span className={isInkSaver ? 'opacity-50' : ''}>Commander art banner</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-[#2a1606] cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.showNotableCards}
                  onChange={(e) =>
                    setOptions((o) => ({ ...o, showNotableCards: e.target.checked }))
                  }
                  className="accent-[#7a5428] w-4 h-4"
                />
                Game Changers / top salty cards strip
              </label>
              <label className="flex items-center gap-2 text-xs text-[#2a1606] cursor-pointer">
                <input
                  type="checkbox"
                  checked={options.showValue}
                  onChange={(e) => setOptions((o) => ({ ...o, showValue: e.target.checked }))}
                  className="accent-[#7a5428] w-4 h-4"
                />
                Estimated market value ({formatUsd(cardData.estimatedValue)})
              </label>

              <div className="pt-1 space-y-1">
                <label className="text-[11px] font-semibold text-[#5a4325]">
                  Optional Rule 0 Note (replaces theme line)
                </label>
                <input
                  type="text"
                  maxLength={54}
                  value={options.customNote}
                  onChange={(e) => setOptions((o) => ({ ...o, customNote: e.target.value }))}
                  placeholder='e.g. "Casual combat — no infinites, wins turn 8+"'
                  className="parch-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="rounded-[3px] bg-[#dce8f5] border border-[#2b5276]/70 px-3 py-2 text-[11px] text-[#1d3c5c]">
              <strong>Printing tip:</strong> In the print dialog, set Scale to{' '}
              <strong>100% (Actual Size)</strong> and enable <strong>Background graphics</strong> so
              the card prints at exact sleeve size.
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-[#e8d5a7] border-t border-[#8a682a] px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadHtml}
            className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download Printable File
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={printing}
              onClick={handlePrint}
              className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              {printing ? 'Opening Print Dialog...' : 'Print Card'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
