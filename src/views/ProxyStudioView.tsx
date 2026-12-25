import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  FilePlus2,
  Image as ImageIcon,
  Layers,
  Loader2,
  Move,
  Palette,
  Printer,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Swords,
  Trash2,
  Type,
  Upload,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { api } from '../api';
import type { CardData, CollectionEntry, CommanderDeck } from '../types';
import { isProxyCard, getProxyArtMode } from '../utils/mtg';
import {
  BLEED_PX,
  CARD_HEIGHT,
  CARD_WIDTH,
  createDefaultProxyConfig,
  renderProxyCardToCanvas,
  type ProxyBorderStyle,
  type ProxyColorTheme,
  type ProxyDesignConfig,
  type ProxyFrameStyle,
  type ProxyRarity,
} from '../utils/proxyRenderer';

export interface ProxySavePayload {
  /** Base MTG card (real card rules/oracle/price metadata) or null if custom blank card */
  baseCard: CardData | null;
  /** Rendered high-res PNG data URL from the Proxy Studio canvas */
  renderedDataUrl: string;
  /** Optional custom art credit / label */
  customArtName: string;
  /** Card display name (used if blank custom card) */
  config: ProxyDesignConfig;
  /** If set, updates this existing proxy ID across Collection AND all Decks */
  updateExistingProxyId?: string | null;
  /** Quantity to add when saving a brand-new proxy to Collection */
  addQuantity?: number;
  /** Optional deck ID + original card ID to swap this new proxy directly into */
  swapIntoDeck?: { deckId: string; replaceCardId: string } | null;
}

interface ProxyStudioViewProps {
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  initialCard?: CardData | null;
  onClearInitialCard?: () => void;
  onSaveProxyToVault: (payload: ProxySavePayload) => Promise<CardData>;
}

interface VaultProxySummary {
  card: CardData;
  inCollectionQty: number;
  usedInDecks: { id: string; name: string; qty: number }[];
  artMode: 'official-art' | 'custom-art';
}

interface PrintQueueItem {
  id: string;
  name: string;
  dataUrl: string;
  qty: number;
}

const FRAME_STYLES: { id: ProxyFrameStyle; label: string; desc: string }[] = [
  { id: 'borderless', label: 'Borderless', desc: 'Full-bleed art + translucent plates' },
  { id: 'modern', label: 'Modern M15', desc: 'Classic black-border M15 frame' },
  { id: 'extended', label: 'Extended Art', desc: 'Edge-to-edge wide artwork window' },
  { id: 'showcase', label: 'Showcase Gold', desc: 'Ornate dark gold filigree frame' },
  { id: 'retro', label: 'Retro 1997', desc: 'Vintage classic beveled frame' },
  { id: 'textless', label: 'Textless Promo', desc: 'Pure full-art showcase' },
];

const COLOR_THEMES: { id: ProxyColorTheme; label: string; swatch: string }[] = [
  { id: 'auto', label: 'Auto', swatch: 'linear-gradient(135deg,#f8f3dc,#a8d5f5,#f2a185,#9fd4ad)' },
  { id: 'W', label: 'White', swatch: '#e8e0cc' },
  { id: 'U', label: 'Blue', swatch: '#1e5b8a' },
  { id: 'B', label: 'Black', swatch: '#2d282c' },
  { id: 'R', label: 'Red', swatch: '#a63421' },
  { id: 'G', label: 'Green', swatch: '#1f5e39' },
  { id: 'M', label: 'Gold', swatch: '#b89444' },
  { id: 'A', label: 'Artifact', swatch: '#7d8c96' },
  { id: 'L', label: 'Land', swatch: '#8a7357' },
  { id: 'C', label: 'Colorless', swatch: '#6e7278' },
];

const QUICK_MANA_TOKENS = ['{W}', '{U}', '{B}', '{R}', '{G}', '{C}', '{1}', '{2}', '{X}', '{T}'];

function loadImageClean(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('/')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load artwork image.'));
    img.src = src;
  });
}

export const ProxyStudioView: React.FC<ProxyStudioViewProps> = ({
  collection,
  decks,
  initialCard,
  onClearInitialCard,
  onSaveProxyToVault,
}) => {
  // Left picker tabs
  const [sourceTab, setSourceTab] = useState<'proxies' | 'decks' | 'search'>('proxies');
  const [proxyFilter, setProxyFilter] = useState('');
  const [selectedDeckId, setSelectedDeckId] = useState<string>(() => decks[0]?.id || '');
  const [deckOnlyProxies, setDeckOnlyProxies] = useState(false);

  // Scryfall search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CardData[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Active card & editor state
  const [baseCard, setBaseCard] = useState<CardData | null>(null);
  const [editingProxyId, setEditingProxyId] = useState<string | null>(null);
  const [deckSwapContext, setDeckSwapContext] = useState<{
    deckId: string;
    deckName: string;
    replaceCardId: string;
  } | null>(null);
  const [config, setConfig] = useState<ProxyDesignConfig>(() => createDefaultProxyConfig(null));
  const [editorTab, setEditorTab] = useState<'art' | 'frame' | 'text'>('art');

  // Artwork image state
  const [artSrc, setArtSrc] = useState<string>('');
  const [artUrlDraft, setArtUrlDraft] = useState<string>('');
  const [artImg, setArtImg] = useState<HTMLImageElement | null>(null);
  const [artLoadError, setArtLoadError] = useState<string | null>(null);
  const [dragOverArt, setDragOverArt] = useState(false);

  // Save / export state
  const [addQty, setAddQty] = useState<number>(1);
  const [swapIntoDeckChecked, setSwapIntoDeckChecked] = useState<boolean>(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Print sheet queue
  const [printQueue, setPrintQueue] = useState<PrintQueueItem[]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragPanRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  // Collect every proxy across Collection and all Decks
  const vaultProxies = useMemo<VaultProxySummary[]>(() => {
    const map = new Map<string, VaultProxySummary>();

    for (const entry of Object.values(collection)) {
      if (!isProxyCard(entry.card)) continue;
      const qty = (entry.quantity || 0) + (entry.foilQuantity || 0);
      if (qty <= 0) continue;
      map.set(entry.card.id, {
        card: entry.card,
        inCollectionQty: qty,
        usedInDecks: [],
        artMode: getProxyArtMode(entry.card) || 'official-art',
      });
    }

    for (const deck of decks) {
      for (const entry of deck.cards) {
        if (!isProxyCard(entry.card) || entry.quantity <= 0) continue;
        const existing = map.get(entry.card.id);
        if (existing) {
          existing.usedInDecks.push({ id: deck.id, name: deck.name, qty: entry.quantity });
        } else {
          map.set(entry.card.id, {
            card: entry.card,
            inCollectionQty: 0,
            usedInDecks: [{ id: deck.id, name: deck.name, qty: entry.quantity }],
            artMode: getProxyArtMode(entry.card) || 'official-art',
          });
        }
      }
    }

    return [...map.values()].sort((a, b) => a.card.name.localeCompare(b.card.name));
  }, [collection, decks]);

  const filteredVaultProxies = useMemo(() => {
    const q = proxyFilter.trim().toLowerCase();
    if (!q) return vaultProxies;
    return vaultProxies.filter(
      (p) =>
        p.card.name.toLowerCase().includes(q) ||
        (p.card.customArtName || '').toLowerCase().includes(q) ||
        p.usedInDecks.some((d) => d.name.toLowerCase().includes(q))
    );
  }, [vaultProxies, proxyFilter]);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) || decks[0] || null,
    [decks, selectedDeckId]
  );

  const deckCardsFiltered = useMemo(() => {
    if (!activeDeck) return [];
    const list = activeDeck.cards.filter((c) => !c.isMaybeboard && c.quantity > 0);
    const filtered = deckOnlyProxies ? list.filter((c) => isProxyCard(c.card)) : list;
    return [...filtered].sort((a, b) => {
      if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
      if (isProxyCard(a.card) !== isProxyCard(b.card)) return isProxyCard(a.card) ? -1 : 1;
      return a.card.name.localeCompare(b.card.name);
    });
  }, [activeDeck, deckOnlyProxies]);

  const loadCardIntoStudio = useCallback(
    (
      card: CardData,
      opts?: {
        isExistingProxy?: boolean;
        deckContext?: { deckId: string; deckName: string; replaceCardId: string } | null;
      }
    ) => {
      setBaseCard(card);
      setEditingProxyId(opts?.isExistingProxy && isProxyCard(card) ? card.id : null);
      setDeckSwapContext(opts?.deckContext || null);
      setConfig(createDefaultProxyConfig(card));
      setStatusMessage(null);
      setErrorMessage(null);
      setArtLoadError(null);

      // Prefer artCrop for official Scryfall art; for existing custom-art proxies load their art directly
      const initialArt =
        getProxyArtMode(card) === 'custom-art'
          ? card.imageLarge || card.imageNormal || card.artCrop || ''
          : card.artCrop || card.imageLarge || card.imageNormal || '';
      setArtSrc(initialArt);
      setArtUrlDraft('');
    },
    []
  );

  // Preload card if navigated from CardModal ("Customize in Proxy Studio")
  useEffect(() => {
    if (!initialCard) return;
    loadCardIntoStudio(initialCard, { isExistingProxy: isProxyCard(initialCard) });
    onClearInitialCard?.();
  }, [initialCard, loadCardIntoStudio, onClearInitialCard]);

  // Keep selectedDeckId valid
  useEffect(() => {
    if (!selectedDeckId && decks.length > 0) {
      setSelectedDeckId(decks[0].id);
    }
  }, [decks, selectedDeckId]);

  // Load HTMLImageElement whenever artSrc changes
  useEffect(() => {
    if (!artSrc) {
      setArtImg(null);
      setArtLoadError(null);
      return;
    }
    let cancelled = false;
    setArtLoadError(null);
    loadImageClean(artSrc)
      .then((img) => {
        if (!cancelled) setArtImg(img);
      })
      .catch(() => {
        if (!cancelled) {
          setArtImg(null);
          setArtLoadError(
            'Could not load that image URL with CORS access. Download the image and drag-and-drop or upload it directly instead.'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [artSrc]);

  // Render live Canvas preview whenever config or artwork updates
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderProxyCardToCanvas(canvas, config, artImg);
  }, [config, artImg]);

  // Scryfall search
  const handleRunSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.searchCards({ q });
      const cards = res.data || [];
      setSearchResults(cards.slice(0, 24));
      if (cards.length === 0) {
        setSearchError(`No Magic cards found matching "${q}".`);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Scryfall search failed.');
    } finally {
      setSearching(false);
    }
  };

  // Artwork file upload
  const handleArtFile = useCallback((file: File | null | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      setArtLoadError('Please upload a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setArtLoadError('Image file is too large (max 12 MB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setArtSrc(reader.result);
        setArtLoadError(null);
        // Reset pan/zoom cleanly for newly uploaded artwork
        setConfig((prev) => ({ ...prev, artZoom: 1, artOffsetX: 0, artOffsetY: 0 }));
      }
    };
    reader.onerror = () => setArtLoadError('Failed to read image file.');
    reader.readAsDataURL(file);
  }, []);

  // Interactive mouse drag to pan art directly on the card preview canvas
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragPanRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: config.artOffsetX,
      origY: config.artOffsetY,
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragPanRef.current.active || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = canvasRef.current.width / Math.max(1, rect.width);
    const scaleY = canvasRef.current.height / Math.max(1, rect.height);
    const dx = Math.round((e.clientX - dragPanRef.current.startX) * scaleX);
    const dy = Math.round((e.clientY - dragPanRef.current.startY) * scaleY);
    setConfig((prev) => ({
      ...prev,
      artOffsetX: Math.max(-450, Math.min(450, dragPanRef.current.origX + dx)),
      artOffsetY: Math.max(-450, Math.min(450, dragPanRef.current.origY + dy)),
    }));
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragPanRef.current.active) {
      dragPanRef.current.active = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const exportCanvasDataUrl = useCallback((): string => {
    const canvas = canvasRef.current;
    if (!canvas) throw new Error('Preview canvas is not ready.');
    // Ensure latest render is flushed
    renderProxyCardToCanvas(canvas, config, artImg);
    try {
      return canvas.toDataURL('image/png');
    } catch {
      throw new Error(
        'Cannot export image because external artwork blocked canvas access. Upload the image file directly from your computer instead.'
      );
    }
  }, [config, artImg]);

  const handleDownloadPng = () => {
    try {
      setErrorMessage(null);
      const dataUrl = exportCanvasDataUrl();
      const safeName = (config.nickname.trim() || config.name.trim() || 'custom-proxy')
        .replace(/[^a-z0-9-_]+/gi, '_')
        .slice(0, 60);
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${safeName}_proxy.png`;
      a.click();
      setStatusMessage(`Downloaded ${safeName}_proxy.png!`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to export PNG.');
    }
  };

  const handleAddToPrintQueue = () => {
    try {
      setErrorMessage(null);
      const dataUrl = exportCanvasDataUrl();
      const label = config.nickname.trim() || config.name.trim() || 'Custom Proxy';
      setPrintQueue((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: label,
          dataUrl,
          qty: 1,
        },
      ]);
      setStatusMessage(`Added "${label}" to Print Sheet Queue.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to capture card for print sheet.');
    }
  };

  const handlePrintSheet = () => {
    const expanded: string[] = [];
    for (const item of printQueue) {
      for (let i = 0; i < Math.max(1, item.qty); i++) {
        expanded.push(item.dataUrl);
      }
    }
    if (expanded.length === 0) return;

    const pages: string[][] = [];
    for (let i = 0; i < expanded.length; i += 9) {
      pages.push(expanded.slice(i, i + 9));
    }

    const win = window.open('', '_blank', 'width=960,height=900');
    if (!win) {
      setErrorMessage('Pop-up blocked — allow pop-ups to open the printable 3x3 proxy sheet.');
      return;
    }

    const pagesHtml = pages
      .map(
        (cards) => `
      <div class="sheet">
        <div class="grid">
          ${cards.map((src) => `<div class="slot"><img src="${src}" /></div>`).join('')}
        </div>
      </div>`
      )
      .join('');

    win.document.write(`<!doctype html>
<html>
<head>
<title>MTG Proxy Print Sheet (${expanded.length} Cards)</title>
<style>
  @page { size: letter portrait; margin: 0.25in; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 12px; background: #222; font-family: system-ui, sans-serif; color: #fff; }
  .toolbar { display: flex; justify-content: center; gap: 12px; margin-bottom: 14px; }
  .toolbar button { padding: 8px 18px; font-weight: 700; cursor: pointer; border-radius: 4px; border: none; background: #c9a24a; color: #1f130a; }
  .sheet {
    width: 8in;
    margin: 0 auto 20px;
    background: #fff;
    padding: 0.12in;
    page-break-after: always;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, 2.5in);
    grid-auto-rows: 3.5in;
    gap: 2px;
    justify-content: center;
  }
  .slot {
    width: 2.5in;
    height: 3.5in;
    overflow: hidden;
    border: 0.5px dashed #aaa;
    background: #000;
  }
  .slot img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  @media print {
    body { background: #fff; padding: 0; }
    .toolbar { display: none; }
    .sheet { margin: 0; padding: 0; width: auto; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">Print Exact 2.5" × 3.5" Proxy Sheet (${expanded.length} Cards)</button>
  </div>
  ${pagesHtml}
</body>
</html>`);
    win.document.close();
  };

  const handleSaveProxy = async (asNewCopy = false) => {
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const renderedDataUrl = exportCanvasDataUrl();
      const targetExistingId = !asNewCopy && editingProxyId ? editingProxyId : null;
      const savedCard = await onSaveProxyToVault({
        baseCard,
        renderedDataUrl,
        customArtName: config.artist.trim() || config.nickname.trim() || 'Custom Proxy Art',
        config,
        updateExistingProxyId: targetExistingId,
        addQuantity: targetExistingId ? 0 : Math.max(1, addQty),
        swapIntoDeck:
          !targetExistingId && deckSwapContext && swapIntoDeckChecked
            ? {
                deckId: deckSwapContext.deckId,
                replaceCardId: deckSwapContext.replaceCardId,
              }
            : null,
      });

      // Keep studio pointed at the saved proxy so further tweaks update it seamlessly
      setBaseCard(savedCard);
      setEditingProxyId(savedCard.id);
      setDeckSwapContext(null);
      setStatusMessage(
        targetExistingId
          ? `Updated digital proxy art for "${savedCard.name}" across your Collection & Decks!`
          : `Saved custom-art proxy "${savedCard.name}" to your Collection!`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save proxy art.');
    } finally {
      setSaving(false);
    }
  };

  const updateCfg = <K extends keyof ProxyDesignConfig>(key: K, val: ProxyDesignConfig[K]) => {
    setConfig((prev) => ({ ...prev, [key]: val }));
  };

  const pixelW = CARD_WIDTH + (config.includeBleed ? BLEED_PX * 2 : 0);
  const pixelH = CARD_HEIGHT + (config.includeBleed ? BLEED_PX * 2 : 0);

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="arena-panel-gold p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[3px] bg-gradient-to-br from-[#c9a24a] to-[#7a5414] border border-[#f6e3b3] flex items-center justify-center shadow-inner shrink-0">
            <Palette className="w-5 h-5 text-[#1f130a]" />
          </div>
          <div>
            <h1 className="font-arena text-lg sm:text-xl font-black text-[#2a1606] tracking-wider">
              PROXY ART STUDIO
            </h1>
            <p className="text-xs text-[#5a4325]">
              Design CardConjurer-style proxies with custom artwork, frame styles, and mana symbols —
              attach digital art directly to any proxy in your Collection &amp; Decks or print 3×3 sheets.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setBaseCard(null);
              setEditingProxyId(null);
              setDeckSwapContext(null);
              setConfig(createDefaultProxyConfig(null));
              setArtSrc('');
              setArtUrlDraft('');
              setStatusMessage('Started a blank custom proxy card.');
            }}
            className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5 text-[#f3dc8f]" />
            Blank Card
          </button>
          <button
            type="button"
            onClick={handleDownloadPng}
            className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#f3dc8f]" />
            Download PNG
          </button>
          <button
            type="button"
            onClick={handleAddToPrintQueue}
            className="arena-btn-cyan px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Add to Print Sheet {printQueue.length > 0 ? `(${printQueue.reduce((s, x) => s + x.qty, 0)})` : ''}
          </button>
        </div>
      </div>

      {/* Status / Error Banners */}
      {statusMessage && (
        <div className="rounded-[3px] border border-emerald-600 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-950 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
            {statusMessage}
          </span>
          <button type="button" onClick={() => setStatusMessage(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {errorMessage && (
        <div className="rounded-[3px] border border-red-500 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-900 flex items-center justify-between gap-2">
          <span>{errorMessage}</span>
          <button type="button" onClick={() => setErrorMessage(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Column Studio Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Vault Proxies / Deck Cards / Scryfall Search */}
        <div className="xl:col-span-3 arena-panel p-3 space-y-3 xl:max-h-[82vh] xl:flex xl:flex-col">
          <div className="grid grid-cols-3 gap-1 bg-[#e4d2a8] p-1 rounded-[3px] border border-[#a9874f] text-[11px] font-arena font-bold">
            <button
              type="button"
              onClick={() => setSourceTab('proxies')}
              className={`py-1.5 rounded-[2px] cursor-pointer transition-colors ${
                sourceTab === 'proxies'
                  ? 'bg-[#3b250e] text-[#f3dc8f]'
                  : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              Proxies ({vaultProxies.length})
            </button>
            <button
              type="button"
              onClick={() => setSourceTab('decks')}
              className={`py-1.5 rounded-[2px] cursor-pointer transition-colors ${
                sourceTab === 'decks'
                  ? 'bg-[#3b250e] text-[#f3dc8f]'
                  : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              Decks
            </button>
            <button
              type="button"
              onClick={() => setSourceTab('search')}
              className={`py-1.5 rounded-[2px] cursor-pointer transition-colors ${
                sourceTab === 'search'
                  ? 'bg-[#3b250e] text-[#f3dc8f]'
                  : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              Scryfall
            </button>
          </div>

          {sourceTab === 'proxies' && (
            <div className="space-y-2 flex-1 flex flex-col min-h-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#7a5a2b] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={proxyFilter}
                  onChange={(e) => setProxyFilter(e.target.value)}
                  placeholder="Filter your proxy cards..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                />
              </div>

              {filteredVaultProxies.length === 0 ? (
                <div className="rounded-[3px] border border-dashed border-[#bda06a] bg-[#f7edd2] p-4 text-center text-xs text-[#6d5432] space-y-2">
                  <Sparkles className="w-5 h-5 mx-auto text-[#8a5d10]" />
                  <p className="font-semibold text-[#3f2509]">
                    {vaultProxies.length === 0
                      ? 'No proxies in your Vault yet'
                      : 'No matching proxies'}
                  </p>
                  <p className="text-[11px]">
                    Search any card in the <strong>Scryfall</strong> tab or pick a card from{' '}
                    <strong>Decks</strong> to create your first custom-art proxy!
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5 overflow-y-auto max-h-[420px] xl:max-h-none xl:flex-1 pr-0.5">
                  {filteredVaultProxies.map((item) => {
                    const active = editingProxyId === item.card.id;
                    return (
                      <button
                        key={item.card.id}
                        type="button"
                        onClick={() => loadCardIntoStudio(item.card, { isExistingProxy: true })}
                        className={`w-full text-left p-2 rounded-[3px] border transition-all flex items-center gap-2.5 cursor-pointer ${
                          active
                            ? 'bg-[#3b250e] border-[#c9a24a] text-[#f6e3b3]'
                            : 'bg-[#fbf5e3] border-[#d0b682] hover:bg-[#f2e4c2] text-[#2a1606]'
                        }`}
                      >
                        <img
                          src={item.card.imageSmall || item.card.imageNormal}
                          alt={item.card.name}
                          className="w-10 h-14 object-cover rounded-[2px] border border-black/30 shrink-0 bg-black"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-xs truncate">{item.card.name}</div>
                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            <span
                              className={`px-1.5 py-0.25 rounded text-[9px] font-bold uppercase ${
                                item.artMode === 'custom-art'
                                  ? 'bg-purple-700 text-purple-50'
                                  : 'bg-amber-700 text-amber-50'
                              }`}
                            >
                              {item.artMode === 'custom-art' ? 'Custom Art' : 'Official Art'}
                            </span>
                            {item.inCollectionQty > 0 && (
                              <span
                                className={`text-[10px] ${active ? 'text-[#d4bc8c]' : 'text-[#6d5432]'}`}
                              >
                                ×{item.inCollectionQty}
                              </span>
                            )}
                          </div>
                          {item.usedInDecks.length > 0 && (
                            <div
                              className={`text-[10px] truncate mt-0.5 ${
                                active ? 'text-[#cbb58a]' : 'text-[#7a5a2b]'
                              }`}
                            >
                              In: {item.usedInDecks.map((d) => d.name).join(', ')}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {sourceTab === 'decks' && (
            <div className="space-y-2 flex-1 flex flex-col min-h-0">
              <select
                value={activeDeck?.id || ''}
                onChange={(e) => setSelectedDeckId(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606] font-semibold"
              >
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.cards.filter((c) => !c.isMaybeboard).reduce((s, c) => s + c.quantity, 0)})
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-xs text-[#4a3214] cursor-pointer">
                <input
                  type="checkbox"
                  checked={deckOnlyProxies}
                  onChange={(e) => setDeckOnlyProxies(e.target.checked)}
                  className="accent-[#7a5414]"
                />
                Show proxies in this deck only
              </label>

              <div className="space-y-1.5 overflow-y-auto max-h-[420px] xl:max-h-none xl:flex-1 pr-0.5">
                {deckCardsFiltered.map((entry) => {
                  const isPrx = isProxyCard(entry.card);
                  const active = baseCard?.id === entry.card.id;
                  return (
                    <button
                      key={`${entry.card.id}-${entry.isCommander ? 'c' : 'm'}`}
                      type="button"
                      onClick={() =>
                        loadCardIntoStudio(entry.card, {
                          isExistingProxy: isPrx,
                          deckContext:
                            !isPrx && activeDeck
                              ? {
                                  deckId: activeDeck.id,
                                  deckName: activeDeck.name,
                                  replaceCardId: entry.card.id,
                                }
                              : null,
                        })
                      }
                      className={`w-full text-left p-1.5 rounded-[3px] border transition-colors flex items-center gap-2 cursor-pointer ${
                        active
                          ? 'bg-[#3b250e] border-[#c9a24a] text-[#f6e3b3]'
                          : 'bg-[#fbf5e3] border-[#d0b682] hover:bg-[#f2e4c2] text-[#2a1606]'
                      }`}
                    >
                      <img
                        src={entry.card.imageSmall || entry.card.imageNormal}
                        alt={entry.card.name}
                        className="w-8 h-11 object-cover rounded-[2px] shrink-0 bg-black"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate">{entry.card.name}</div>
                        <div className="flex items-center gap-1 text-[10px]">
                          {entry.isCommander && (
                            <span className="px-1 rounded bg-[#c9a24a] text-[#2a1606] font-bold">
                              CMDR
                            </span>
                          )}
                          {isPrx && (
                            <span className="px-1 rounded bg-purple-700 text-white font-bold">
                              PROXY
                            </span>
                          )}
                          <span className={active ? 'text-[#d4bc8c]' : 'text-[#6d5432]'}>
                            {entry.card.typeLine.split('—')[0].trim()}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {sourceTab === 'search' && (
            <div className="space-y-2 flex-1 flex flex-col min-h-0">
              <form onSubmit={handleRunSearch} className="flex gap-1.5">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search any MTG card..."
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                />
                <button
                  type="submit"
                  disabled={searching}
                  className="arena-btn-primary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50"
                >
                  {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                </button>
              </form>
              {searchError && <div className="text-[11px] text-red-800">{searchError}</div>}
              <div className="space-y-1.5 overflow-y-auto max-h-[420px] xl:max-h-none xl:flex-1 pr-0.5">
                {searchResults.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => loadCardIntoStudio(card, { isExistingProxy: false })}
                    className="w-full text-left p-1.5 rounded-[3px] border border-[#d0b682] bg-[#fbf5e3] hover:bg-[#f2e4c2] text-[#2a1606] flex items-center gap-2 cursor-pointer"
                  >
                    <img
                      src={card.imageSmall || card.imageNormal}
                      alt={card.name}
                      className="w-8 h-11 object-cover rounded-[2px] shrink-0 bg-black"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold truncate">{card.name}</div>
                      <div className="text-[10px] text-[#6d5432] truncate">{card.typeLine}</div>
                    </div>
                  </button>
                ))}
                {!searching && searchResults.length === 0 && (
                  <div className="text-xs text-[#6d5432] text-center py-6">
                    Search any Magic card (e.g. <em>Rhystic Study</em>, <em>Sol Ring</em>,{' '}
                    <em>Atraxa</em>) to auto-fill its rules text, mana cost, and P/T, then upload
                    your own custom art!
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* CENTER COLUMN: Live High-Res Interactive Card Canvas & Save Controls */}
        <div className="xl:col-span-5 flex flex-col items-center space-y-3">
          <div className="w-full arena-panel p-4 flex flex-col items-center space-y-3 bg-gradient-to-b from-[#2b1b0e] via-[#1f130a] to-[#160d06] border-2 border-[#7a5b28]">
            <div className="w-full flex items-center justify-between text-[11px] text-[#cbb58a]">
              <span className="flex items-center gap-1.5 font-semibold">
                <Move className="w-3.5 h-3.5 text-[#f3dc8f]" />
                Drag card to reposition art
              </span>
              <span className="font-mono-num">
                {pixelW} × {pixelH} px {config.includeBleed ? '(1/8" Bleed)' : '(Standard)'}
              </span>
            </div>

            <div className="relative w-full max-w-[390px] flex justify-center">
              <canvas
                ref={canvasRef}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onWheel={(e) => {
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 0.06 : -0.06;
                  setConfig((prev) => ({
                    ...prev,
                    artZoom: Math.round(Math.max(0.5, Math.min(2.8, prev.artZoom + delta)) * 100) / 100,
                  }));
                }}
                className="w-full h-auto rounded-[16px] shadow-[0_18px_45px_rgba(0,0,0,0.85)] cursor-grab active:cursor-grabbing touch-none select-none"
              />
            </div>

            {/* Quick Zoom + Reset Bar under Canvas */}
            <div className="w-full max-w-[390px] flex items-center gap-2 text-xs text-[#e6cf9b]">
              <ZoomIn className="w-3.5 h-3.5 shrink-0 text-[#f3dc8f]" />
              <input
                type="range"
                min={0.5}
                max={2.8}
                step={0.02}
                value={config.artZoom}
                onChange={(e) => updateCfg('artZoom', Number(e.target.value))}
                className="flex-1 accent-[#c9a24a]"
              />
              <span className="font-mono-num w-11 text-right">{Math.round(config.artZoom * 100)}%</span>
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({ ...prev, artZoom: 1, artOffsetX: 0, artOffsetY: 0 }))
                }
                title="Reset art pan & zoom"
                className="px-2 py-0.5 rounded bg-[#3b250e] hover:bg-[#523516] border border-[#8c6930] text-[10px] font-semibold cursor-pointer"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Save to Vault / Update Existing Proxy Panel */}
          <div className="w-full arena-panel-gold p-3.5 space-y-2.5">
            {editingProxyId ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-arena font-bold text-[#3f2509] flex items-center gap-1.5">
                    <Wand2 className="w-4 h-4 text-purple-700" />
                    Editing Vault Proxy: {baseCard?.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingProxyId(null)}
                    className="text-[11px] text-[#7a5414] hover:underline cursor-pointer"
                  >
                    Detach (save new)
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveProxy(false)}
                    className="flex-1 arena-btn-primary px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    UPDATE DIGITAL ART ON THIS PROXY
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveProxy(true)}
                    className="arena-btn-secondary px-3 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-50"
                    title="Keep the old proxy as-is and save this art as an additional custom-art proxy printing"
                  >
                    Save as New Copy
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-arena font-bold text-[#3f2509] flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-[#8a5d10]" />
                    Save Custom-Art Proxy to Collection
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-[#5a4325]">Qty:</span>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={addQty}
                      onChange={(e) => setAddQty(Math.max(1, Math.min(99, Number(e.target.value) || 1)))}
                      className="w-14 px-2 py-0.5 text-xs rounded border border-[#b5965e] bg-[#fbf5e3] text-center font-mono-num"
                    />
                  </div>
                </div>

                {deckSwapContext && (
                  <label className="flex items-center gap-2 text-xs text-[#2a1606] bg-[#efe2be] border border-[#c5aa78] rounded px-2.5 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={swapIntoDeckChecked}
                      onChange={(e) => setSwapIntoDeckChecked(e.target.checked)}
                      className="accent-[#7a5414]"
                    />
                    <Swords className="w-3.5 h-3.5 text-[#8a5d10] shrink-0" />
                    <span>
                      Also replace <strong>{baseCard?.name}</strong> inside{' '}
                      <strong>{deckSwapContext.deckName}</strong> with this custom proxy
                    </span>
                  </label>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveProxy(true)}
                  className="w-full arena-btn-primary px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  SAVE CUSTOM-ART PROXY TO COLLECTION
                </button>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: CardConjurer-Style Tabbed Editor (Art / Frame / Text) */}
        <div className="xl:col-span-4 arena-panel p-3.5 space-y-3">
          <div className="grid grid-cols-3 gap-1 bg-[#e4d2a8] p-1 rounded-[3px] border border-[#a9874f] text-xs font-arena font-bold">
            <button
              type="button"
              onClick={() => setEditorTab('art')}
              className={`py-1.5 rounded-[2px] flex items-center justify-center gap-1.5 cursor-pointer ${
                editorTab === 'art' ? 'bg-[#3b250e] text-[#f3dc8f]' : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              Art
            </button>
            <button
              type="button"
              onClick={() => setEditorTab('frame')}
              className={`py-1.5 rounded-[2px] flex items-center justify-center gap-1.5 cursor-pointer ${
                editorTab === 'frame' ? 'bg-[#3b250e] text-[#f3dc8f]' : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              Frame
            </button>
            <button
              type="button"
              onClick={() => setEditorTab('text')}
              className={`py-1.5 rounded-[2px] flex items-center justify-center gap-1.5 cursor-pointer ${
                editorTab === 'text' ? 'bg-[#3b250e] text-[#f3dc8f]' : 'text-[#4a2c0c] hover:bg-[#f4e8ca]'
              }`}
            >
              <Type className="w-3.5 h-3.5" />
              Text
            </button>
          </div>

          {/* ART TAB */}
          {editorTab === 'art' && (
            <div className="space-y-3 text-xs">
              {/* Drag & Drop Upload Zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverArt(true);
                }}
                onDragLeave={() => setDragOverArt(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverArt(false);
                  handleArtFile(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`rounded-[4px] border-2 border-dashed p-4 text-center cursor-pointer transition-colors ${
                  dragOverArt
                    ? 'border-[#8a5d10] bg-[#f3dfaa]'
                    : 'border-[#bda06a] bg-[#fbf5e3] hover:bg-[#f4e8ca]'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    handleArtFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <Upload className="w-6 h-6 mx-auto text-[#8a5d10] mb-1" />
                <div className="font-arena font-bold text-[#2a1606]">
                  Upload or Drop Custom Artwork
                </div>
                <div className="text-[11px] text-[#6d5432]">PNG, JPEG, or WebP · Drag directly on card to crop</div>
              </div>

              {/* Paste Image URL or Use Official Art */}
              <div className="space-y-1.5">
                <label className="block font-semibold text-[#4a2c0c]">Or Load Image URL</label>
                <div className="flex gap-1.5">
                  <input
                    type="url"
                    value={artUrlDraft}
                    onChange={(e) => setArtUrlDraft(e.target.value)}
                    placeholder="https://..."
                    className="flex-1 px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (artUrlDraft.trim()) setArtSrc(artUrlDraft.trim());
                    }}
                    className="arena-btn-secondary px-3 py-1.5 text-[11px] cursor-pointer"
                  >
                    Load
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {baseCard?.artCrop && (
                    <button
                      type="button"
                      onClick={() => {
                        setArtSrc(baseCard.artCrop);
                        setConfig((p) => ({ ...p, artZoom: 1, artOffsetX: 0, artOffsetY: 0 }));
                      }}
                      className="px-2.5 py-1 rounded border border-[#b5965e] bg-[#f7edd2] hover:bg-[#ecdcb2] text-[11px] font-semibold text-[#3f2509] cursor-pointer"
                    >
                      Use Official Scryfall Art
                    </button>
                  )}
                  {artSrc && (
                    <button
                      type="button"
                      onClick={() => setArtSrc('')}
                      className="px-2.5 py-1 rounded border border-red-300 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-800 cursor-pointer"
                    >
                      Clear Art
                    </button>
                  )}
                </div>
                {artLoadError && <div className="text-[11px] text-red-800">{artLoadError}</div>}
              </div>

              {/* Position, Zoom, Exposure Sliders */}
              <div className="space-y-2.5 pt-2 border-t border-[#d6c096]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#4a2c0c]">Artwork Framing &amp; Tone</span>
                  <button
                    type="button"
                    onClick={() =>
                      setConfig((p) => ({
                        ...p,
                        artZoom: 1,
                        artOffsetX: 0,
                        artOffsetY: 0,
                        artBrightness: 100,
                        artContrast: 100,
                        artVignette: 22,
                      }))
                    }
                    className="text-[11px] text-[#7a5414] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset
                  </button>
                </div>

                {[
                  { label: 'Zoom', key: 'artZoom' as const, min: 0.5, max: 2.8, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
                  { label: 'Pan X', key: 'artOffsetX' as const, min: -400, max: 400, step: 2, fmt: (v: number) => `${v}px` },
                  { label: 'Pan Y', key: 'artOffsetY' as const, min: -400, max: 400, step: 2, fmt: (v: number) => `${v}px` },
                  { label: 'Brightness', key: 'artBrightness' as const, min: 60, max: 140, step: 1, fmt: (v: number) => `${v}%` },
                  { label: 'Contrast', key: 'artContrast' as const, min: 60, max: 140, step: 1, fmt: (v: number) => `${v}%` },
                  { label: 'Edge Vignette', key: 'artVignette' as const, min: 0, max: 100, step: 2, fmt: (v: number) => `${v}%` },
                ].map((sl) => (
                  <div key={sl.key} className="flex items-center gap-2">
                    <span className="w-24 text-[#5a4325] shrink-0">{sl.label}</span>
                    <input
                      type="range"
                      min={sl.min}
                      max={sl.max}
                      step={sl.step}
                      value={config[sl.key]}
                      onChange={(e) => updateCfg(sl.key, Number(e.target.value))}
                      className="flex-1 accent-[#8a5d10]"
                    />
                    <span className="w-11 text-right font-mono-num text-[#3f2509]">
                      {sl.fmt(config[sl.key])}
                    </span>
                  </div>
                ))}
              </div>

              {/* Artist Credit & Foil Sheen */}
              <div className="space-y-2 pt-2 border-t border-[#d6c096]">
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-1">
                    Artist / Custom Art Credit
                  </label>
                  <input
                    type="text"
                    value={config.artist}
                    onChange={(e) => updateCfg('artist', e.target.value)}
                    placeholder="Artist name or custom label..."
                    className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  />
                </div>
                <label className="flex items-center gap-2 cursor-pointer text-[#3f2509] font-semibold">
                  <input
                    type="checkbox"
                    checked={config.foilOverlay}
                    onChange={(e) => updateCfg('foilOverlay', e.target.checked)}
                    className="accent-[#7a5414]"
                  />
                  <Sparkles className="w-3.5 h-3.5 text-[#8a5d10]" />
                  Digital Foil Sheen Overlay
                </label>
              </div>
            </div>
          )}

          {/* FRAME TAB */}
          {editorTab === 'frame' && (
            <div className="space-y-3 text-xs">
              <div>
                <div className="font-semibold text-[#4a2c0c] mb-1.5">Frame Style</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {FRAME_STYLES.map((fs) => (
                    <button
                      key={fs.id}
                      type="button"
                      onClick={() => updateCfg('frameStyle', fs.id)}
                      className={`p-2 rounded-[3px] border text-left cursor-pointer transition-colors ${
                        config.frameStyle === fs.id
                          ? 'bg-[#3b250e] border-[#c9a24a] text-[#f6e3b3]'
                          : 'bg-[#fbf5e3] border-[#d0b682] hover:bg-[#f2e4c2] text-[#2a1606]'
                      }`}
                    >
                      <div className="font-arena font-bold text-[11px]">{fs.label}</div>
                      <div
                        className={`text-[10px] ${
                          config.frameStyle === fs.id ? 'text-[#cbb58a]' : 'text-[#6d5432]'
                        }`}
                      >
                        {fs.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-semibold text-[#4a2c0c] mb-1.5">Primary Frame Color</div>
                <div className="grid grid-cols-5 gap-1.5">
                  {COLOR_THEMES.map((ct) => (
                    <button
                      key={ct.id}
                      type="button"
                      onClick={() => updateCfg('colorTheme', ct.id)}
                      className={`px-1.5 py-1.5 rounded-[3px] border flex flex-col items-center gap-1 cursor-pointer ${
                        config.colorTheme === ct.id
                          ? 'bg-[#3b250e] border-[#c9a24a] text-[#f6e3b3]'
                          : 'bg-[#fbf5e3] border-[#d0b682] text-[#2a1606]'
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-full border border-black/40"
                        style={{ background: ct.swatch }}
                      />
                      <span className="text-[10px] font-semibold">{ct.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {config.colorTheme !== 'auto' && (
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-1">
                    Secondary Pinline Color (Optional 2-Color Split)
                  </label>
                  <select
                    value={config.secondaryColor}
                    onChange={(e) =>
                      updateCfg('secondaryColor', e.target.value as ProxyColorTheme | 'none')
                    }
                    className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  >
                    <option value="none">None (Single Frame Color)</option>
                    {COLOR_THEMES.filter((c) => c.id !== 'auto').map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-1">Border</label>
                  <select
                    value={config.borderStyle}
                    onChange={(e) => updateCfg('borderStyle', e.target.value as ProxyBorderStyle)}
                    className="w-full px-2 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  >
                    <option value="black">Black Border</option>
                    <option value="borderless">Borderless Full-Bleed</option>
                    <option value="white">White Border</option>
                    <option value="gold">Gold Border</option>
                    <option value="silver">Silver Border</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-1">Set Rarity</label>
                  <select
                    value={config.rarity}
                    onChange={(e) => updateCfg('rarity', e.target.value as ProxyRarity)}
                    className="w-full px-2 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  >
                    <option value="common">Common (Black)</option>
                    <option value="uncommon">Uncommon (Silver)</option>
                    <option value="rare">Rare (Gold)</option>
                    <option value="mythic">Mythic (Orange)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#d6c096]">
                <label className="flex items-center gap-2 cursor-pointer text-[#2a1606]">
                  <input
                    type="checkbox"
                    checked={config.isLegendary}
                    onChange={(e) => updateCfg('isLegendary', e.target.checked)}
                    className="accent-[#7a5414]"
                  />
                  Legendary Crown
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[#2a1606]">
                  <input
                    type="checkbox"
                    checked={config.showHoloStamp}
                    onChange={(e) => updateCfg('showHoloStamp', e.target.checked)}
                    className="accent-[#7a5414]"
                  />
                  Holofoil Stamp
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[#2a1606]">
                  <input
                    type="checkbox"
                    checked={config.showProxyNotice}
                    onChange={(e) => updateCfg('showProxyNotice', e.target.checked)}
                    className="accent-[#7a5414]"
                  />
                  &quot;Proxy&quot; Footer
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[#2a1606]">
                  <input
                    type="checkbox"
                    checked={config.includeBleed}
                    onChange={(e) => updateCfg('includeBleed', e.target.checked)}
                    className="accent-[#7a5414]"
                  />
                  1/8&quot; Print Bleed
                </label>
              </div>
            </div>
          )}

          {/* TEXT TAB */}
          {editorTab === 'text' && (
            <div className="space-y-2.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Card Name</label>
                  <input
                    type="text"
                    value={config.name}
                    onChange={(e) => updateCfg('name', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">
                    Alias / Nickname (Optional)
                  </label>
                  <input
                    type="text"
                    value={config.nickname}
                    onChange={(e) => updateCfg('nickname', e.target.value)}
                    placeholder="Godzilla-style alt title..."
                    className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#4a2c0c] mb-0.5">Mana Cost</label>
                <input
                  type="text"
                  value={config.manaCost}
                  onChange={(e) => updateCfg('manaCost', e.target.value)}
                  placeholder="{2}{U}{R}"
                  className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606] font-mono-num"
                />
                <div className="flex flex-wrap gap-1 mt-1">
                  {QUICK_MANA_TOKENS.filter((t) => t !== '{T}').map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => updateCfg('manaCost', config.manaCost + tok)}
                      className="px-1.5 py-0.5 rounded bg-[#efe0b8] hover:bg-[#e0c784] border border-[#bfa16a] text-[10px] font-mono-num font-bold cursor-pointer"
                    >
                      {tok}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#4a2c0c] mb-0.5">Type Line</label>
                <input
                  type="text"
                  value={config.typeLine}
                  onChange={(e) => updateCfg('typeLine', e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-0.5">
                  <label className="font-semibold text-[#4a2c0c]">Rules / Oracle Text</label>
                  <div className="flex gap-1">
                    {['{T}', '{W}', '{U}', '{B}', '{R}', '{G}', '{C}'].map((tok) => (
                      <button
                        key={tok}
                        type="button"
                        onClick={() => updateCfg('oracleText', config.oracleText + tok)}
                        className="px-1 py-0.25 rounded bg-[#efe0b8] hover:bg-[#e0c784] border border-[#bfa16a] text-[9px] font-mono-num font-bold cursor-pointer"
                      >
                        {tok}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={5}
                  value={config.oracleText}
                  onChange={(e) => updateCfg('oracleText', e.target.value)}
                  placeholder="Use {T}, {W}, {2} for mana symbols. Planeswalkers: +1: Draw a card."
                  className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606] leading-snug"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#4a2c0c] mb-0.5">Flavor Text</label>
                <textarea
                  rows={2}
                  value={config.flavorText}
                  onChange={(e) => updateCfg('flavorText', e.target.value)}
                  placeholder="Optional italicized flavor quote..."
                  className="w-full px-2.5 py-1.5 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-[#2a1606] italic"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Power</label>
                  <input
                    type="text"
                    value={config.power}
                    onChange={(e) => updateCfg('power', e.target.value)}
                    placeholder="3"
                    className="w-full px-2 py-1 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-center font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Toughness</label>
                  <input
                    type="text"
                    value={config.toughness}
                    onChange={(e) => updateCfg('toughness', e.target.value)}
                    placeholder="3"
                    className="w-full px-2 py-1 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-center font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Loyalty</label>
                  <input
                    type="text"
                    value={config.loyalty}
                    onChange={(e) => updateCfg('loyalty', e.target.value)}
                    placeholder="PW"
                    className="w-full px-2 py-1 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] text-center font-mono-num"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Set Code</label>
                  <input
                    type="text"
                    value={config.setCode}
                    onChange={(e) => updateCfg('setCode', e.target.value.toUpperCase().slice(0, 5))}
                    className="w-full px-2 py-1 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#4a2c0c] mb-0.5">Card #</label>
                  <input
                    type="text"
                    value={config.collectorNumber}
                    onChange={(e) => updateCfg('collectorNumber', e.target.value.slice(0, 6))}
                    className="w-full px-2 py-1 rounded-[3px] border border-[#b5965e] bg-[#fbf5e3] font-mono-num"
                  />
                </div>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-[#d6c096]">
                <div className="flex items-center gap-2">
                  <span className="w-24 text-[#5a4325]">Rules Size</span>
                  <input
                    type="range"
                    min={0.75}
                    max={1.25}
                    step={0.05}
                    value={config.rulesFontScale}
                    onChange={(e) => updateCfg('rulesFontScale', Number(e.target.value))}
                    className="flex-1 accent-[#8a5d10]"
                  />
                  <span className="w-10 text-right font-mono-num">
                    {Math.round(config.rulesFontScale * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-24 text-[#5a4325]">Title Size</span>
                  <input
                    type="range"
                    min={0.8}
                    max={1.2}
                    step={0.05}
                    value={config.titleFontScale}
                    onChange={(e) => updateCfg('titleFontScale', Number(e.target.value))}
                    className="flex-1 accent-[#8a5d10]"
                  />
                  <span className="w-10 text-right font-mono-num">
                    {Math.round(config.titleFontScale * 100)}%
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Print Sheet Queue Drawer */}
      {printQueue.length > 0 && (
        <div className="arena-panel-gold p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-arena text-xs font-black uppercase tracking-wider text-[#3a2007] flex items-center gap-1.5">
              <Printer className="w-4 h-4 text-[#8a5d10]" />
              3×3 Proxy Print Sheet Queue ({printQueue.reduce((s, x) => s + x.qty, 0)} cards ·{' '}
              {Math.ceil(printQueue.reduce((s, x) => s + x.qty, 0) / 9)} page
              {Math.ceil(printQueue.reduce((s, x) => s + x.qty, 0) / 9) === 1 ? '' : 's'})
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPrintQueue([])}
                className="px-2.5 py-1 rounded border border-[#bda06a] bg-[#f7edd2] hover:bg-[#f8d7d0] text-[11px] font-semibold text-[#7a1d14] cursor-pointer"
              >
                Clear Queue
              </button>
              <button
                type="button"
                onClick={handlePrintSheet}
                className="arena-btn-primary px-4 py-1.5 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                PRINT 2.5&quot; × 3.5&quot; SHEET
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {printQueue.map((item) => (
              <div
                key={item.id}
                className="rounded-[3px] border border-[#c5aa78] bg-[#fbf5e3] p-1.5 flex items-center gap-2"
              >
                <img
                  src={item.dataUrl}
                  alt={item.name}
                  className="w-10 h-14 object-cover rounded-[2px] border border-black/30"
                />
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-[#2a1606] max-w-[120px] truncate">
                    {item.name}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setPrintQueue((prev) =>
                          prev.map((x) =>
                            x.id === item.id ? { ...x, qty: Math.max(1, x.qty - 1) } : x
                          )
                        )
                      }
                      className="w-5 h-5 rounded bg-[#e4d2a8] font-bold text-xs cursor-pointer"
                    >
                      −
                    </button>
                    <span className="text-xs font-mono-num font-bold w-5 text-center">
                      {item.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPrintQueue((prev) =>
                          prev.map((x) =>
                            x.id === item.id ? { ...x, qty: Math.min(18, x.qty + 1) } : x
                          )
                        )
                      }
                      className="w-5 h-5 rounded bg-[#e4d2a8] font-bold text-xs cursor-pointer"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPrintQueue((prev) => prev.filter((x) => x.id !== item.id))
                      }
                      className="ml-1 text-red-700 hover:text-red-900 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
