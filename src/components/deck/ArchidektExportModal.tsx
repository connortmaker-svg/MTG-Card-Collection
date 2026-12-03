import React, { useMemo, useState } from 'react';
import { X, Copy, Check, Download, ExternalLink, Upload } from 'lucide-react';
import type { CommanderDeck, DeckCardEntry } from '../../types';
import { getPrimaryCardType } from '../../utils/mtg';

interface ArchidektExportModalProps {
  open: boolean;
  deck: CommanderDeck;
  onClose: () => void;
}

function formatArchidektLine(
  entry: DeckCardEntry,
  opts: {
    includePrintings: boolean;
    includeFoil: boolean;
    includeCategories: boolean;
  }
): string {
  const parts: string[] = [];
  parts.push(`${Math.max(1, entry.quantity)}x`);
  parts.push((entry.card.name || '').trim());

  if (opts.includePrintings && entry.card.setCode) {
    const setLower = entry.card.setCode.toLowerCase();
    const num = (entry.card.collectorNumber || '').trim();
    parts.push(num ? `(${setLower}) ${num}` : `(${setLower})`);
  }

  if (opts.includeFoil && entry.isFoil) {
    parts.push('*F*');
  }

  if (entry.isCommander) {
    parts.push('[Commander{top}]');
  } else if (entry.isMaybeboard) {
    parts.push('[Maybeboard{noDeck}{noPrice}]');
  } else if (opts.includeCategories) {
    const cat = entry.category || getPrimaryCardType(entry.card.typeLine);
    if (cat) parts.push(`[${cat}]`);
  }

  return parts.join(' ');
}

export const ArchidektExportModal: React.FC<ArchidektExportModalProps> = ({
  open,
  deck,
  onClose,
}) => {
  const [includePrintings, setIncludePrintings] = useState(true);
  const [includeFoil, setIncludeFoil] = useState(true);
  const [includeCategories, setIncludeCategories] = useState(false);
  const [includeMaybeboard, setIncludeMaybeboard] = useState(false);
  const [copied, setCopied] = useState(false);
  const [openedNotice, setOpenedNotice] = useState(false);

  const maybeCount = useMemo(
    () => deck.cards.filter((c) => c.isMaybeboard).reduce((s, c) => s + c.quantity, 0),
    [deck.cards]
  );

  const { exportText, lineCount, cardCount } = useMemo(() => {
    const commanders = deck.cards
      .filter((c) => c.isCommander && !c.isMaybeboard)
      .sort((a, b) => (a.card.name || '').localeCompare(b.card.name || ''));
    const mainboard = deck.cards
      .filter((c) => !c.isCommander && !c.isMaybeboard)
      .sort(
        (a, b) =>
          (a.card.name || '').localeCompare(b.card.name || '') ||
          (a.card.setCode || '').localeCompare(b.card.setCode || '')
      );
    const maybeboard = includeMaybeboard
      ? deck.cards
          .filter((c) => c.isMaybeboard)
          .sort((a, b) => (a.card.name || '').localeCompare(b.card.name || ''))
      : [];

    const ordered = [...commanders, ...mainboard, ...maybeboard];
    const opts = { includePrintings, includeFoil, includeCategories };
    const lines = ordered.map((e) => formatArchidektLine(e, opts));
    const total = ordered.reduce((s, e) => s + Math.max(1, e.quantity), 0);

    return {
      exportText: lines.join('\n'),
      lineCount: lines.length,
      cardCount: total,
    };
  }, [deck.cards, includePrintings, includeFoil, includeCategories, includeMaybeboard]);

  if (!open) return null;

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  const handleCopy = async () => {
    if (!exportText) return;
    await copyToClipboard(exportText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!exportText) return;
    const blob = new Blob([exportText], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (deck.name || 'commander-deck')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    a.download = `${safeName || 'commander-deck'}-archidekt.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenArchidekt = async () => {
    if (!exportText) return;
    await copyToClipboard(exportText);
    setOpenedNotice(true);
    window.setTimeout(() => setOpenedNotice(false), 5000);
    window.open('https://archidekt.com/decks/new', '_blank', 'noopener,noreferrer');
  };

  const pasteKey = /Mac|iPhone|iPad/i.test(navigator.userAgent) ? '⌘V' : 'Ctrl+V';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-3xl max-h-[92vh] flex flex-col rounded-[3px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Upload className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <h2 className="font-arena text-base sm:text-lg font-bold text-[#f3dc8f] tracking-wider truncate">
              EXPORT TO ARCHIDEKT — {deck.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <p className="text-sm text-[#5a4325]">
            Formatted for Archidekt&apos;s text importer (with{' '}
            <code className="font-mono-num text-[#2a1606] font-bold">[Commander&#123;top&#125;]</code>{' '}
            so your Commander is assigned automatically). Copy and paste into{' '}
            <strong>Archidekt → New Deck → Import</strong> or <strong>Extras → Import</strong>.
          </p>

          {/* Format Options */}
          <div className="parch-inset p-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#2a1c0d]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-1.5 cursor-pointer select-none font-semibold">
                <input
                  type="checkbox"
                  checked={includePrintings}
                  onChange={(e) => setIncludePrintings(e.target.checked)}
                  className="accent-[#7a5428]"
                />
                Exact Printings <span className="font-mono-num text-[#5a4325]">(set) #</span>
              </label>

              <label className="flex items-center gap-1.5 cursor-pointer select-none font-semibold">
                <input
                  type="checkbox"
                  checked={includeFoil}
                  onChange={(e) => setIncludeFoil(e.target.checked)}
                  className="accent-[#7a5428]"
                />
                Foil Tags <span className="font-mono-num text-[#5a4325]">*F*</span>
              </label>

              <label className="flex items-center gap-1.5 cursor-pointer select-none font-semibold">
                <input
                  type="checkbox"
                  checked={includeCategories}
                  onChange={(e) => setIncludeCategories(e.target.checked)}
                  className="accent-[#7a5428]"
                />
                Include Type Categories
              </label>

              {maybeCount > 0 && (
                <label className="flex items-center gap-1.5 cursor-pointer select-none font-semibold">
                  <input
                    type="checkbox"
                    checked={includeMaybeboard}
                    onChange={(e) => setIncludeMaybeboard(e.target.checked)}
                    className="accent-[#7a5428]"
                  />
                  Include Maybeboard ({maybeCount})
                </label>
              )}
            </div>

            <div className="font-mono-num font-bold text-[#2f6e3a]">
              {cardCount} cards ({lineCount} lines)
            </div>
          </div>

          {/* Ready-to-Paste Textarea */}
          <textarea
            readOnly
            rows={15}
            value={exportText}
            onFocus={(e) => e.currentTarget.select()}
            className="parch-input w-full p-3 text-xs font-mono-num leading-relaxed"
          />

          {openedNotice && (
            <div className="rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a] px-3 py-2 text-xs font-semibold text-[#1e4d26]">
              Copied {cardCount} cards to your clipboard &amp; opened Archidekt — paste with{' '}
              <strong>{pasteKey}</strong>!
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                disabled={!exportText}
                className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'COPIED!' : 'COPY FOR ARCHIDEKT'}
              </button>

              <button
                type="button"
                onClick={handleDownload}
                disabled={!exportText}
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                DOWNLOAD .TXT
              </button>

              <button
                type="button"
                onClick={handleOpenArchidekt}
                disabled={!exportText}
                className="arena-btn-cyan px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                COPY &amp; OPEN ARCHIDEKT
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
            >
              CLOSE
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
