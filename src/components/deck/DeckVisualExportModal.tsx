import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  FileText,
  Grid,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import type { CommanderDeck } from '../../types';
import type { DeckStats } from '../../utils/mtg';
import {
  buildExportGroups,
  openPrintableDeckSheet,
  renderFullDeckImage,
  type DeckExportGroupBy,
  type DeckImageExportOptions,
  type DeckPaperSize,
  type DeckPrintLayout,
  type DeckPrintSheetOptions,
} from '../../utils/deckVisualExport';

interface DeckVisualExportModalProps {
  open: boolean;
  deck: CommanderDeck;
  deckStats: DeckStats;
  onClose: () => void;
}

export const DeckVisualExportModal: React.FC<DeckVisualExportModalProps> = ({
  open,
  deck,
  deckStats,
  onClose,
}) => {
  const [mode, setMode] = useState<'image' | 'paper'>('image');

  // Scrollable Image Options
  const [imgOpts, setImgOpts] = useState<DeckImageExportOptions>({
    groupBy: 'type',
    columns: 6,
    showCaptions: true,
    expandMultiples: false,
    includeMaybeboard: false,
    format: 'jpeg',
    quality: 0.92,
  });

  // Paper Sheet Options
  const [printOpts, setPrintOpts] = useState<DeckPrintSheetOptions>({
    layout: 'checklist',
    groupBy: 'type',
    paperSize: 'letter',
    showCheckboxes: true,
    showManaCost: true,
    showPrices: false,
    expandMultiples: false,
    includeMaybeboard: false,
  });

  // Live Image Generation State
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState<{ loaded: number; total: number }>({ loaded: 0, total: 0 });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadedFlash, setDownloadedFlash] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const previewBlobUrlRef = useRef<string | null>(null);

  const maybeboardCount = useMemo(
    () => deck.cards.filter((c) => c.isMaybeboard).reduce((s, c) => s + c.quantity, 0),
    [deck.cards]
  );

  const printPreviewStats = useMemo(() => {
    const groups = buildExportGroups(deck, {
      groupBy: printOpts.groupBy,
      expandMultiples: printOpts.layout === 'checklist' ? false : printOpts.expandMultiples,
      includeMaybeboard: printOpts.includeMaybeboard,
    });
    const totalSlots = groups.reduce((s, g) => s + g.entries.length, 0);
    const totalCards = groups.reduce((s, g) => s + g.totalCards, 0);
    const pages =
      printOpts.layout === 'checklist'
        ? totalSlots > 95
          ? 2
          : 1
        : Math.max(1, Math.ceil(totalSlots / (printOpts.layout === 'visual-fullsize' ? 9 : 16)));
    return { totalSlots, totalCards, pages };
  }, [deck, printOpts]);

  const revokePreview = useCallback(() => {
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
    setPreviewUrl(null);
    setImageDims(null);
  }, []);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      revokePreview();
      setError(null);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, revokePreview]);

  const handleGenerateImage = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setGenerating(true);
    setError(null);
    setProgress({ loaded: 0, total: 0 });
    revokePreview();

    try {
      const { canvas, width, height } = await renderFullDeckImage(
        deck,
        deckStats,
        imgOpts,
        (loaded, total) => setProgress({ loaded, total }),
        ac.signal
      );
      if (ac.signal.aborted) return;

      const mime = imgOpts.format === 'png' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, mime, imgOpts.format === 'jpeg' ? imgOpts.quality : undefined)
      );
      if (!blob) {
        throw new Error('Browser could not encode the full deck image. Try JPEG or fewer expanded cards.');
      }
      const url = URL.createObjectURL(blob);
      previewBlobUrlRef.current = url;
      setPreviewUrl(url);
      setImageDims({ width, height });
    } catch (err) {
      if (!ac.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Failed to generate deck image.');
      }
    } finally {
      if (!ac.signal.aborted) {
        setGenerating(false);
      }
    }
  }, [deck, deckStats, imgOpts, revokePreview]);

  const handleDownloadImage = () => {
    if (!previewUrl) return;
    const ext = imgOpts.format === 'png' ? 'png' : 'jpg';
    const safeName = deck.name.replace(/[^a-z0-9-_]+/gi, '_').slice(0, 60) || 'commander_deck';
    const a = document.createElement('a');
    a.href = previewUrl;
    a.download = `${safeName}_full_deck.${ext}`;
    a.click();
    setDownloadedFlash(true);
    window.setTimeout(() => setDownloadedFlash(false), 2000);
  };

  const handleOpenPaperPrint = () => {
    setError(null);
    const opened = openPrintableDeckSheet(deck, deckStats, printOpts);
    if (!opened) {
      setError('Pop-up blocked — please allow pop-ups in your browser to open the printable paper sheet.');
    }
  };

  if (!open) return null;

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !generating) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-[4px] border-2 border-[#7a5b28] bg-[#f7eed4] text-[#2a1606] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 bg-gradient-to-r from-[#24160a] via-[#342110] to-[#24160a] border-b-2 border-[#8c6930] px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[3px] bg-gradient-to-br from-[#c9983e] to-[#7c5316] border border-[#f5dfa0] flex items-center justify-center shrink-0">
              <ImageIcon className="w-5 h-5 text-[#1c1005]" />
            </div>
            <div className="min-w-0">
              <h2 className="font-arena text-base sm:text-lg font-bold tracking-wide text-[#f6e3b3] truncate">
                EXPORT VISUAL DECK IMAGE &amp; PRINT SHEET
              </h2>
              <p className="text-[11px] sm:text-xs text-[#cbb58a] truncate">
                {deck.name} · {deckStats.totalCards} Cards · Works for all deck categories
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[3px] border border-[#6e5224] bg-[#2e1e0f] text-[#e6cf9b] hover:bg-[#442d17] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="shrink-0 px-4 sm:px-6 pt-3 pb-2 bg-[#efe2be] border-b border-[#c5aa78] flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode('image')}
            className={`px-4 py-2 rounded-[3px] font-arena text-xs font-bold tracking-wider flex items-center gap-2 border cursor-pointer transition-all ${
              mode === 'image'
                ? 'bg-[#3b250e] text-[#f5dfa0] border-[#8c6930] shadow-xs'
                : 'bg-[#fbf5e3] text-[#4a3214] border-[#c5aa78] hover:bg-[#f4e8c9]'
            }`}
          >
            <ImageIcon className="w-4 h-4" />
            Complete Scrollable Deck Image
          </button>
          <button
            type="button"
            onClick={() => setMode('paper')}
            className={`px-4 py-2 rounded-[3px] font-arena text-xs font-bold tracking-wider flex items-center gap-2 border cursor-pointer transition-all ${
              mode === 'paper'
                ? 'bg-[#3b250e] text-[#f5dfa0] border-[#8c6930] shadow-xs'
                : 'bg-[#fbf5e3] text-[#4a3214] border-[#c5aa78] hover:bg-[#f4e8c9]'
            }`}
          >
            <Printer className="w-4 h-4" />
            Print to Paper Sheet / PDF
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {error && (
            <div className="rounded-[3px] border border-red-400 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
              <span className="flex-1">{error}</span>
              <button type="button" onClick={() => setError(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* MODE 1: COMPLETE SCROLLABLE IMAGE */}
          {mode === 'image' && (
            <div className="space-y-4">
              <div className="rounded-[4px] border border-[#c5aa78] bg-[#fbf5e3] p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-arena font-bold text-[11px] uppercase text-[#5c3e14] mb-1">
                      Group Cards By
                    </label>
                    <select
                      value={imgOpts.groupBy}
                      onChange={(e) =>
                        setImgOpts((p) => ({ ...p, groupBy: e.target.value as DeckExportGroupBy }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#bda06a] bg-[#f7edd2] text-[#2a1606] font-semibold"
                    >
                      <option value="type">Card Type (Commander, Creatures, Lands...)</option>
                      <option value="cmc">Mana Curve (MV 0, 1, 2... 7+, Lands)</option>
                      <option value="flat">Single Alphabetical Grid</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-arena font-bold text-[11px] uppercase text-[#5c3e14] mb-1">
                      Cards Per Row
                    </label>
                    <select
                      value={imgOpts.columns}
                      onChange={(e) =>
                        setImgOpts((p) => ({ ...p, columns: Number(e.target.value) || 6 }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#bda06a] bg-[#f7edd2] text-[#2a1606] font-semibold"
                    >
                      <option value={5}>5 Columns (Larger Cards, Taller Scroll)</option>
                      <option value={6}>6 Columns (Balanced — Recommended)</option>
                      <option value={8}>8 Columns (Compact Overview)</option>
                      <option value={10}>10 Columns (Ultra-Compact Poster)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-arena font-bold text-[11px] uppercase text-[#5c3e14] mb-1">
                      Image Format
                    </label>
                    <select
                      value={imgOpts.format}
                      onChange={(e) =>
                        setImgOpts((p) => ({ ...p, format: e.target.value as 'png' | 'jpeg' }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#bda06a] bg-[#f7edd2] text-[#2a1606] font-semibold"
                    >
                      <option value="jpeg">High-Quality JPEG (Smaller · Discord/Phone Friendly)</option>
                      <option value="png">Lossless PNG (Maximum Crispness)</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-[#3f2509]">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={imgOpts.showCaptions}
                        onChange={(e) => setImgOpts((p) => ({ ...p, showCaptions: e.target.checked }))}
                        className="accent-[#7a5414]"
                      />
                      Card Name Labels
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={imgOpts.expandMultiples}
                        onChange={(e) =>
                          setImgOpts((p) => ({ ...p, expandMultiples: e.target.checked }))
                        }
                        className="accent-[#7a5414]"
                      />
                      Expand Basic/Duplicate Copies
                    </label>
                    {maybeboardCount > 0 && (
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={imgOpts.includeMaybeboard}
                          onChange={(e) =>
                            setImgOpts((p) => ({ ...p, includeMaybeboard: e.target.checked }))
                          }
                          className="accent-[#7a5414]"
                        />
                        Include Maybeboard ({maybeboardCount})
                      </label>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => void handleGenerateImage()}
                    className="arena-btn-primary px-5 py-2 text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {generating ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : previewUrl ? (
                      <RefreshCw className="w-4 h-4" />
                    ) : (
                      <ImageIcon className="w-4 h-4" />
                    )}
                    {generating
                      ? `Rendering (${progress.loaded}/${progress.total})...`
                      : previewUrl
                        ? 'Regenerate Image'
                        : 'Generate Complete Deck Image'}
                  </button>
                </div>

                {generating && (
                  <div className="space-y-1 pt-1">
                    <div className="flex items-center justify-between text-[11px] text-[#5a4325]">
                      <span>Loading high-res card artwork &amp; compositing poster...</span>
                      <span className="font-mono-num font-bold">{pct}%</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[#e4d2a8] overflow-hidden">
                      <div
                        className="h-full bg-[#8a5d10] transition-all duration-200"
                        style={{ width: `${Math.max(5, pct)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Live Scrollable Preview & Download Bar */}
              {previewUrl && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[#8c6930] bg-[#2b1b0e] px-4 py-2.5 text-[#f6e3b3]">
                    <div className="text-xs">
                      <span className="font-arena font-bold text-[#f3dc8f]">IMAGE READY</span>
                      {imageDims && (
                        <span className="ml-2 text-[#cbb58a] font-mono-num">
                          {imageDims.width} × {imageDims.height} px
                        </span>
                      )}
                      <span className="ml-2 text-[#cbb58a]">· Scroll below to inspect every card</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <a
                        href={previewUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="px-3 py-1.5 rounded-[3px] border border-[#8c6930] bg-[#3b250e] hover:bg-[#523516] text-xs font-semibold text-[#f5dfa0] flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Open Full Size
                      </a>
                      <button
                        type="button"
                        onClick={handleDownloadImage}
                        className="arena-btn-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        {downloadedFlash ? (
                          <Check className="w-4 h-4" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        {downloadedFlash
                          ? 'Downloaded!'
                          : `Download ${imgOpts.format.toUpperCase()}`}
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[52vh] overflow-y-auto rounded-[4px] border-2 border-[#7a5b28] bg-[#120b06] p-2">
                    <img
                      src={previewUrl}
                      alt={`${deck.name} complete decklist`}
                      className="w-full h-auto block rounded-[2px]"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* MODE 2: PRINT TO PAPER SHEET */}
          {mode === 'paper' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  {
                    id: 'checklist' as DeckPrintLayout,
                    title: 'Paper Decklist Sheet',
                    sub: '1–2 Pages · Ink-Friendly',
                    desc: 'Clean 3-column paper checklist with optional checkboxes, mana costs, curve bar, and stats header.',
                    icon: <FileText className="w-5 h-5" />,
                  },
                  {
                    id: 'visual-compact' as DeckPrintLayout,
                    title: 'Visual Card Grid (16/Page)',
                    sub: 'Compact 4×4 Photo Sheets',
                    desc: 'Prints every card image in a neat 4×4 grid across sheets of paper for quick visual reference.',
                    icon: <LayoutGrid className="w-5 h-5" />,
                  },
                  {
                    id: 'visual-fullsize' as DeckPrintLayout,
                    title: 'Full-Size 2.5" × 3.5" Cards',
                    sub: '3×3 Playable Cut-Out Sheets',
                    desc: 'Prints every card at exact real MTG size (9 cards per sheet) with dashed cut guides for sleeves.',
                    icon: <Grid className="w-5 h-5" />,
                  },
                ].map((opt) => {
                  const active = printOpts.layout === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPrintOpts((p) => ({ ...p, layout: opt.id }))}
                      className={`p-3.5 rounded-[4px] border-2 text-left transition-all cursor-pointer space-y-1.5 ${
                        active
                          ? 'bg-[#3b250e] border-[#c9a24a] text-[#f6e3b3] shadow-md'
                          : 'bg-[#fbf5e3] border-[#c5aa78] hover:bg-[#f2e4c2] text-[#2a1606]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className={active ? 'text-[#f3dc8f]' : 'text-[#8a5d10]'}>
                          {opt.icon}
                        </span>
                        <span
                          className={`text-[10px] font-arena font-bold uppercase px-1.5 py-0.5 rounded ${
                            active
                              ? 'bg-[#c9a24a] text-[#1f130a]'
                              : 'bg-[#e6d5ad] text-[#5c3e14]'
                          }`}
                        >
                          {opt.sub}
                        </span>
                      </div>
                      <div className="font-arena text-sm font-bold">{opt.title}</div>
                      <p className={`text-[11px] leading-snug ${active ? 'text-[#d4bc8c]' : 'text-[#5a4325]'}`}>
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-[4px] border border-[#c5aa78] bg-[#fbf5e3] p-4 space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-arena font-bold text-[11px] uppercase text-[#5c3e14] mb-1">
                      Card Order / Grouping
                    </label>
                    <select
                      value={printOpts.groupBy}
                      onChange={(e) =>
                        setPrintOpts((p) => ({ ...p, groupBy: e.target.value as DeckExportGroupBy }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#bda06a] bg-[#f7edd2] text-[#2a1606] font-semibold"
                    >
                      <option value="type">By Card Type</option>
                      <option value="cmc">By Mana Value (Curve)</option>
                      <option value="flat">Alphabetical</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-arena font-bold text-[11px] uppercase text-[#5c3e14] mb-1">
                      Paper Size
                    </label>
                    <select
                      value={printOpts.paperSize}
                      onChange={(e) =>
                        setPrintOpts((p) => ({ ...p, paperSize: e.target.value as DeckPaperSize }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#bda06a] bg-[#f7edd2] text-[#2a1606] font-semibold"
                    >
                      <option value="letter">US Letter (8.5&quot; × 11&quot;)</option>
                      <option value="a4">A4 (210mm × 297mm)</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1 text-[#3f2509]">
                  {printOpts.layout === 'checklist' ? (
                    <>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={printOpts.showCheckboxes}
                          onChange={(e) =>
                            setPrintOpts((p) => ({ ...p, showCheckboxes: e.target.checked }))
                          }
                          className="accent-[#7a5414]"
                        />
                        Include Checkboxes [ ]
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={printOpts.showManaCost}
                          onChange={(e) =>
                            setPrintOpts((p) => ({ ...p, showManaCost: e.target.checked }))
                          }
                          className="accent-[#7a5414]"
                        />
                        Show Mana Costs
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={printOpts.showPrices}
                          onChange={(e) =>
                            setPrintOpts((p) => ({ ...p, showPrices: e.target.checked }))
                          }
                          className="accent-[#7a5414]"
                        />
                        Show Card Prices
                      </label>
                    </>
                  ) : (
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={printOpts.expandMultiples}
                        onChange={(e) =>
                          setPrintOpts((p) => ({ ...p, expandMultiples: e.target.checked }))
                        }
                        className="accent-[#7a5414]"
                      />
                      Print Every Individual Copy (expands basics/multiples onto separate slots)
                    </label>
                  )}

                  {maybeboardCount > 0 && (
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={printOpts.includeMaybeboard}
                        onChange={(e) =>
                          setPrintOpts((p) => ({ ...p, includeMaybeboard: e.target.checked }))
                        }
                        className="accent-[#7a5414]"
                      />
                      Include Maybeboard ({maybeboardCount})
                    </label>
                  )}
                </div>

                <div className="pt-3 border-t border-[#d6c096] flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[#5a4325]">
                    Estimated print output:{' '}
                    <strong className="text-[#2a1606]">
                      ~{printPreviewStats.pages} page{printPreviewStats.pages === 1 ? '' : 's'}
                    </strong>{' '}
                    ({printPreviewStats.totalCards} cards across {printPreviewStats.totalSlots}{' '}
                    entries)
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenPaperPrint}
                    className="arena-btn-primary px-5 py-2.5 text-xs font-bold flex items-center gap-2 cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    OPEN PRINTABLE PAPER SHEET / PDF
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
