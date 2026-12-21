import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Heart,
  Search,
  Sparkles,
  CheckCircle2,
  Trash2,
  Plus,
  Minus,
  Loader2,
  Swords,
  Eye,
  ShoppingCart,
  ExternalLink,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api } from '../api';
import type { CardData, CommanderDeck, WantListItem } from '../types';
import { formatUsd, getDeckKind } from '../utils/mtg';
import { CARD_SELLERS, estimateWantItemsUsd, type SellerDefinition, type SellerId } from '../utils/sellers';
import { PaidCostDialog } from '../components/common/PaidCostDialog';

interface WantListViewProps {
  wantList: WantListItem[];
  decks: CommanderDeck[];
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onAddWantItem: (payload: {
    card: CardData;
    quantity?: number;
    preferFoil?: boolean;
    anyPrinting?: boolean;
    priority?: 'high' | 'medium' | 'low';
    targetDeckId?: string;
    targetDeckName?: string;
  }) => Promise<void>;
  onUpdateWantItem: (itemId: string, patch: Partial<WantListItem>) => Promise<void>;
  onDeleteWantItem: (itemId: string) => Promise<void>;
  onAcquireWantItem: (
    itemId: string,
    purchasePriceUsd?: number | null,
    resolvedCard?: CardData
  ) => Promise<void>;
}

const PRIORITY_STYLES: Record<'high' | 'medium' | 'low', { label: string; cls: string }> = {
  high: { label: 'High', cls: 'bg-[#f8d7d0] text-[#7a1d14] border-[#9e2a1e]' },
  medium: { label: 'Medium', cls: 'bg-[#f6e3b0] text-[#5c3a08] border-[#8a6518]' },
  low: { label: 'Low', cls: 'bg-[#dce8f5] text-[#1d3c5c] border-[#2b5276]' },
};

export const WantListView: React.FC<WantListViewProps> = ({
  wantList,
  decks,
  onInspectCard,
  onAddWantItem,
  onUpdateWantItem,
  onDeleteWantItem,
  onAcquireWantItem,
}) => {
  const [priorityFilter, setPriorityFilter] = useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [deckFilter, setDeckFilter] = useState<string>('all');
  const [textFilter, setTextFilter] = useState('');

  // Priority Carts -> Card Sellers state
  const [cartsOpen, setCartsOpen] = useState(false);
  const [selectedCartTier, setSelectedCartTier] = useState<'high' | 'medium' | 'low' | 'all'>('high');
  const [previewSellerId, setPreviewSellerId] = useState<SellerId>('tcgplayer');
  const [showCartText, setShowCartText] = useState(false);
  const [cartFeedback, setCartFeedback] = useState<string | null>(null);
  const [copiedOnly, setCopiedOnly] = useState(false);

  // Quick Add Search
  const [addQuery, setAddQuery] = useState('');
  const [addResults, setAddResults] = useState<CardData[]>([]);
  const [addLoading, setAddLoading] = useState(false);
  const [addDeckId, setAddDeckId] = useState('');
  const [addPriority, setAddPriority] = useState<'high' | 'medium' | 'low'>('medium');
  const [pendingAcquire, setPendingAcquire] = useState<WantListItem | null>(null);
  const [deckPickerItemId, setDeckPickerItemId] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  // Close open per-card deck assignment popover on outside click or Escape
  useEffect(() => {
    if (!deckPickerItemId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeckPickerItemId(null);
    };
    const onDocClick = () => setDeckPickerItemId(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onDocClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onDocClick);
    };
  }, [deckPickerItemId]);

  const deckById = useMemo(() => {
    const map = new Map<string, CommanderDeck>();
    for (const d of decks) map.set(d.id, d);
    return map;
  }, [decks]);

  const physicalDecks = useMemo(() => decks.filter((d) => getDeckKind(d) === 'collection'), [decks]);
  const whatIfDecks = useMemo(() => decks.filter((d) => getDeckKind(d) === 'whatif'), [decks]);
  const sandboxDecks = useMemo(() => decks.filter((d) => getDeckKind(d) === 'sandbox'), [decks]);
  const friendDecks = useMemo(() => decks.filter((d) => getDeckKind(d) === 'friend'), [decks]);

  const handleAssignItemDeck = async (item: WantListItem, deck: CommanderDeck | null) => {
    setDeckPickerItemId(null);
    if (!deck) {
      await onUpdateWantItem(item.id, { targetDeckId: '', targetDeckName: '' });
    } else {
      await onUpdateWantItem(item.id, { targetDeckId: deck.id, targetDeckName: deck.name });
    }
  };

  useEffect(() => {
    const q = addQuery.trim();
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (q.length < 2) {
      setAddResults([]);
      return;
    }
    timerRef.current = window.setTimeout(async () => {
      setAddLoading(true);
      try {
        const res = await api.searchCards({ q, unique: 'cards', order: 'edhrec' });
        setAddResults(res.data.slice(0, 12));
      } catch {
        setAddResults([]);
      } finally {
        setAddLoading(false);
      }
    }, 300);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [addQuery]);

  const deferredTextFilter = useDeferredValue(textFilter);

  const filteredItems = useMemo(() => {
    const q = deferredTextFilter.trim().toLowerCase();
    const order = { high: 0, medium: 1, low: 2 };
    return wantList
      .filter((item) => {
        if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
        if (deckFilter === '__generic__') {
          if (item.targetDeckId) return false;
        } else if (deckFilter !== 'all' && (item.targetDeckId || '') !== deckFilter) {
          return false;
        }
        if (q) {
          const liveDeckName = (item.targetDeckId && deckById.get(item.targetDeckId)?.name) || item.targetDeckName || '';
          const hay = `${item.card.name} ${item.card.setCode} ${item.notes || ''} ${liveDeckName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => order[a.priority] - order[b.priority] || a.card.name.localeCompare(b.card.name));
  }, [wantList, priorityFilter, deckFilter, deferredTextFilter, deckById]);

  const totalCost = useMemo(() => {
    return filteredItems.reduce((sum, item) => {
      const unit = item.preferFoil
        ? item.card.priceUsdFoil ?? item.card.priceUsd ?? 0
        : item.card.priceUsd ?? item.card.priceUsdFoil ?? 0;
      return sum + unit * item.quantity;
    }, 0);
  }, [filteredItems]);

  const totalCopies = useMemo(
    () => filteredItems.reduce((sum, item) => sum + item.quantity, 0),
    [filteredItems]
  );

  // Priority Carts grouped (respecting active deckFilter so you can buy one deck's High Priority cart if desired)
  const priorityCarts = useMemo(() => {
    const base = wantList.filter((item) => {
      if (deckFilter === '__generic__') {
        if (item.targetDeckId) return false;
      } else if (deckFilter !== 'all' && (item.targetDeckId || '') !== deckFilter) {
        return false;
      }
      return true;
    });
    const high = base.filter((i) => i.priority === 'high');
    const medium = base.filter((i) => i.priority === 'medium');
    const low = base.filter((i) => i.priority === 'low');
    return {
      high: {
        items: high,
        copies: high.reduce((s, i) => s + i.quantity, 0),
        cost: estimateWantItemsUsd(high),
      },
      medium: {
        items: medium,
        copies: medium.reduce((s, i) => s + i.quantity, 0),
        cost: estimateWantItemsUsd(medium),
      },
      low: {
        items: low,
        copies: low.reduce((s, i) => s + i.quantity, 0),
        cost: estimateWantItemsUsd(low),
      },
      all: {
        items: base,
        copies: base.reduce((s, i) => s + i.quantity, 0),
        cost: estimateWantItemsUsd(base),
      },
    };
  }, [wantList, deckFilter]);

  const activeCart = priorityCarts[selectedCartTier];
  const previewSeller = CARD_SELLERS.find((s) => s.id === previewSellerId) || CARD_SELLERS[0];
  const formattedCartText = useMemo(
    () => previewSeller.formatList(activeCart.items),
    [previewSeller, activeCart.items]
  );

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    }
  };

  const handleSendCartToSeller = async (seller: SellerDefinition) => {
    if (activeCart.items.length === 0) return;
    setPreviewSellerId(seller.id);
    const listText = seller.formatList(activeCart.items);
    await copyToClipboard(listText);
    const url = seller.buildUrl(activeCart.items);
    window.open(url, '_blank', 'noopener,noreferrer');

    const tierLabel =
      selectedCartTier === 'all'
        ? 'All Want List'
        : `${selectedCartTier.charAt(0).toUpperCase()}${selectedCartTier.slice(1)} Priority`;

    setCartFeedback(
      seller.directPrefill
        ? `Opened ${seller.name} Mass Entry with ${activeCart.copies} card(s) from ${tierLabel} (also copied to clipboard).`
        : `Copied ${activeCart.copies} card(s) from ${tierLabel} to clipboard & opened ${seller.name} — just paste (Ctrl+V)!`
    );
    window.setTimeout(() => setCartFeedback(null), 5500);
  };

  const handleCopyCartText = async () => {
    if (!formattedCartText) return;
    await copyToClipboard(formattedCartText);
    setCopiedOnly(true);
    window.setTimeout(() => setCopiedOnly(false), 1800);
  };

  const handleQuickAdd = async (card: CardData, preferFoil = false) => {
    const deck = decks.find((d) => d.id === addDeckId);
    await onAddWantItem({
      card,
      quantity: 1,
      preferFoil,
      anyPrinting: false,
      priority: addPriority,
      targetDeckId: deck?.id,
      targetDeckName: deck?.name,
    });
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Heart className="w-6 h-6 text-[#d97b68]" />
            WANT LIST
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            Cards you want to buy or trade for. Mark any card acquired to move it straight into your Collection.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {wantList.length > 0 && (
            <button
              onClick={() => {
                if (!cartsOpen) {
                  if (priorityFilter !== 'all' && priorityCarts[priorityFilter].items.length > 0) {
                    setSelectedCartTier(priorityFilter);
                  } else if (priorityCarts.high.items.length > 0) {
                    setSelectedCartTier('high');
                  } else if (priorityCarts.medium.items.length > 0) {
                    setSelectedCartTier('medium');
                  } else if (priorityCarts.low.items.length > 0) {
                    setSelectedCartTier('low');
                  } else {
                    setSelectedCartTier('all');
                  }
                }
                setCartsOpen((v) => !v);
              }}
              className="arena-btn-primary px-4 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4" />
              {cartsOpen ? 'HIDE SELLER CARTS' : 'SEND TO CARD SELLERS'}
            </button>
          )}
          <div className="arena-panel px-4 py-2 text-right">
            <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">
              List Total ({totalCopies} cards)
            </div>
            <div className="text-lg font-mono-num font-bold text-[#2f6e3a]">{formatUsd(totalCost)}</div>
          </div>
        </div>
      </div>

      {/* Priority Carts -> Card Sellers Panel */}
      {cartsOpen && wantList.length > 0 && (
        <div className="arena-panel-gold p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#6e5018]/35 pb-2">
            <div>
              <h2 className="font-arena text-sm font-bold tracking-wider text-[#2a1606] flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#7a5428]" />
                PRIORITY CARTS — EXPORT TO CARD SELLERS
              </h2>
              <p className="text-xs text-[#5a4325]">
                Pick a priority cart below, then send it straight to TCGplayer, Card Kingdom, Mana Pool, or Cardmarket.
                {deckFilter === '__generic__'
                  ? ' (Filtered to Generic / Any Deck wants.)'
                  : deckFilter !== 'all'
                    ? ' (Filtered to selected deck.)'
                    : ''}
              </p>
            </div>
            <span className="text-[11px] italic text-[#5a4325]">
              Prices from Scryfall (TCGplayer Market USD)
            </span>
          </div>

          {/* 4 Priority Cart Selector Plaques */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {(
              [
                { key: 'high', label: 'High Priority Cart', accent: 'text-[#9e2a1e]', badge: 'bg-[#f8d7d0] border-[#9e2a1e] text-[#7a1d14]' },
                { key: 'medium', label: 'Medium Priority Cart', accent: 'text-[#7a5414]', badge: 'bg-[#f6e3b0] border-[#8a6518] text-[#5c3a08]' },
                { key: 'low', label: 'Low Priority Cart', accent: 'text-[#2b5276]', badge: 'bg-[#dce8f5] border-[#2b5276] text-[#1d3c5c]' },
                { key: 'all', label: 'All Want List Cart', accent: 'text-[#2a1606]', badge: 'bg-[#e6d5ad] border-[#6e5018] text-[#2a1c0d]' },
              ] as const
            ).map((tier) => {
              const bucket = priorityCarts[tier.key];
              const isSelected = selectedCartTier === tier.key;
              return (
                <button
                  key={tier.key}
                  type="button"
                  onClick={() => setSelectedCartTier(tier.key)}
                  className={`p-3 rounded-[3px] border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[#fff7df] border-[#5a4012] ring-2 ring-[#c9a24a] shadow'
                      : 'bg-[#fbf3dc]/75 border-[#a9874f] hover:bg-[#fff7df]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`font-arena text-[11px] font-bold uppercase tracking-wider ${tier.accent}`}>
                      {tier.label}
                    </span>
                    <span className={`px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] border ${tier.badge}`}>
                      {bucket.copies}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline justify-between">
                    <span className="text-base font-mono-num font-bold text-[#2f6e3a]">
                      {formatUsd(bucket.cost)}
                    </span>
                    <span className="text-[11px] text-[#5a4325]">
                      {bucket.items.length} unique
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Seller Action Buttons */}
          {activeCart.items.length === 0 ? (
            <div className="parch-inset p-4 text-center text-sm italic text-[#5a4325]">
              This priority cart is empty. Pick another tier above or change a card&apos;s priority.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {CARD_SELLERS.map((seller) => (
                  <button
                    key={seller.id}
                    type="button"
                    onClick={() => handleSendCartToSeller(seller)}
                    className={`p-3 rounded-[3px] text-left flex flex-col justify-between gap-1.5 cursor-pointer ${
                      seller.id === 'tcgplayer'
                        ? 'arena-btn-primary'
                        : seller.id === 'cardkingdom'
                          ? 'arena-btn-secondary'
                          : seller.id === 'manapool'
                            ? 'arena-btn-cyan'
                            : 'arena-btn-pink'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 w-full">
                      <span className="font-arena text-xs font-bold tracking-wider">
                        {seller.name.toUpperCase()}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-85" />
                    </div>
                    <span className="font-sans text-[11px] font-normal opacity-90 leading-snug">
                      {seller.subtitle}
                    </span>
                  </button>
                ))}
              </div>

              {cartFeedback && (
                <div className="rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a] px-3 py-2 text-xs font-semibold text-[#1e4d26] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{cartFeedback}</span>
                </div>
              )}

              {/* Preview / Copy Raw Cart List */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCartText((v) => !v)}
                  className="text-xs font-arena font-bold text-[#4a2c0c] hover:text-[#7a5414] flex items-center gap-1 cursor-pointer"
                >
                  {showCartText ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  {showCartText ? 'HIDE CART LIST PREVIEW' : 'PREVIEW / COPY CART LIST'}
                </button>

                <div className="flex items-center gap-2">
                  <select
                    value={previewSellerId}
                    onChange={(e) => setPreviewSellerId(e.target.value as SellerId)}
                    className="parch-input px-2 py-1 text-xs"
                    title="Format list for seller"
                  >
                    {CARD_SELLERS.map((s) => (
                      <option key={s.id} value={s.id}>
                        Format: {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleCopyCartText}
                    className="arena-btn-secondary px-3 py-1 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedOnly ? <Check className="w-3.5 h-3.5 text-[#a3f0ae]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedOnly ? 'COPIED!' : 'COPY LIST'}
                  </button>
                </div>
              </div>

              {showCartText && (
                <textarea
                  readOnly
                  rows={Math.min(10, Math.max(3, activeCart.items.length + 1))}
                  value={formattedCartText}
                  onFocus={(e) => e.currentTarget.select()}
                  className="parch-input w-full p-2.5 text-xs font-mono-num"
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Search & Add to Want List */}
      <div className="arena-panel-gold p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[220px]">
            <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={addQuery}
              onChange={(e) => setAddQuery(e.target.value)}
              placeholder='Search any Magic card to add to "Cards I Want"...'
              className="parch-input w-full pl-9 pr-8 py-2 text-[15px]"
            />
            {addLoading && (
              <Loader2 className="w-4 h-4 animate-spin text-[#8a6518] absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>

          <select
            value={addPriority}
            onChange={(e) => setAddPriority(e.target.value as 'high' | 'medium' | 'low')}
            className="parch-input px-3 py-2 text-sm"
          >
            <option value="high">Priority: High</option>
            <option value="medium">Priority: Medium</option>
            <option value="low">Priority: Low</option>
          </select>

          {decks.length > 0 && (
            <select
              value={addDeckId}
              onChange={(e) => setAddDeckId(e.target.value)}
              className="parch-input px-3 py-2 text-sm"
            >
              <option value="">Generic / Any Deck</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  For: {d.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {addResults.length > 0 && (
          <div className="felt-table p-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 max-h-[300px] overflow-y-auto">
            {addResults.map((c) => (
              <div
                key={c.id}
                className="rounded-[3px] bg-[#1f130a]/90 border border-[#6e5018] hover:border-[#f3dc8f] p-2 flex flex-col gap-1.5"
              >
                <div
                  onClick={() => onInspectCard(c, 'details')}
                  className="aspect-[488/680] rounded overflow-hidden cursor-pointer"
                >
                  {c.imageNormal && (
                    <img src={c.imageNormal} alt={c.name} className="w-full h-full object-cover" />
                  )}
                </div>
                <div className="text-xs font-semibold text-[#f0e4c6] truncate" title={c.name}>
                  {c.name}
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono-num">
                  <span className="text-[#f3dc8f]">{c.setCode}</span>
                  <span className="text-[#a3f0ae]">{formatUsd(c.priceUsd)}</span>
                </div>
                <div className="flex gap-1">
                  <button
                    onClick={() => handleQuickAdd(c, false)}
                    className="flex-1 py-1 text-[10px] font-bold rounded-[2px] bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 cursor-pointer"
                  >
                    + Want
                  </button>
                  <button
                    onClick={() => handleQuickAdd(c, true)}
                    className="px-2 py-1 text-[10px] font-bold rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] border border-[#5a4012] cursor-pointer"
                    title="Want Foil"
                  >
                    ★
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Filter Bar for Existing Want List */}
      <div className="arena-panel p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          {(['all', 'high', 'medium', 'low'] as const).map((p) => (
            <button
              key={p}
              onClick={() => setPriorityFilter(p)}
              className={`px-3 py-1.5 text-xs uppercase cursor-pointer ${
                priorityFilter === p ? 'arena-btn-primary' : 'arena-btn-secondary'
              }`}
            >
              {p === 'all' ? `All (${wantList.length})` : p}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={textFilter}
            onChange={(e) => setTextFilter(e.target.value)}
            placeholder="Filter want list..."
            className="parch-input px-3 py-1.5 text-sm"
          />

          <select
            value={deckFilter}
            onChange={(e) => setDeckFilter(e.target.value)}
            className="parch-input px-2.5 py-1.5 text-sm"
          >
            <option value="all">All Decks &amp; Generic</option>
            <option value="__generic__">Generic / Any Deck</option>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                Deck: {d.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Want List Cards */}
      {wantList.length === 0 ? (
        <div className="arena-panel py-16 px-6 text-center space-y-2">
          <Heart className="w-10 h-10 mx-auto text-[#9e2a1e]/60" />
          <h2 className="font-arena text-lg font-bold text-[#2a1606]">Your Want List is Clear</h2>
          <p className="text-sm text-[#5a4325] max-w-md mx-auto">
            Search above to add chase cards, or click &ldquo;Send Missing Cards to Want List&rdquo; inside any of your Commander decks!
          </p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="arena-panel py-12 text-center text-sm italic text-[#5a4325]">
          No wanted cards match these filters.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filteredItems.map((item) => {
            const c = item.card;
            const unitPrice = item.preferFoil
              ? c.priceUsdFoil ?? c.priceUsd
              : c.priceUsd ?? c.priceUsdFoil;
            const pStyle = PRIORITY_STYLES[item.priority] || PRIORITY_STYLES.medium;

            return (
              <div
                key={item.id}
                className="arena-panel p-3.5 flex gap-3.5 transition-colors"
              >
                {/* Card Thumbnail */}
                <div
                  onClick={() => onInspectCard(c, 'details')}
                  className={`relative w-24 shrink-0 rounded-lg overflow-hidden aspect-[488/680] border-2 border-[#5c4318] shadow cursor-pointer group ${
                    item.preferFoil ? 'foil-shimmer border-[#c9a24a]' : ''
                  }`}
                >
                  {c.imageNormal && (
                    <img
                      src={c.imageNormal}
                      alt={c.name}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    />
                  )}
                  <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <Eye className="w-5 h-5 text-[#f3dc8f]" />
                  </div>
                </div>

                {/* Details & Controls */}
                <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        onClick={() => onInspectCard(c, 'details')}
                        className="font-arena font-bold text-sm text-[#2a1606] hover:text-[#7a5414] truncate text-left cursor-pointer"
                        title={c.name}
                      >
                        {c.name}
                      </button>
                      <span className="text-xs font-mono-num font-bold text-[#2f6e3a] shrink-0">
                        {formatUsd(unitPrice ? unitPrice * item.quantity : null)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#5a4325]">
                      <span className="font-mono-num text-[#2b5276] font-bold">
                        {item.anyPrinting ? 'Any Printing' : `${c.setCode} #${c.collectorNumber}`}
                      </span>

                      {/* Clickable Deck / Generic Assignment Picker */}
                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          const assignedDeck = item.targetDeckId ? deckById.get(item.targetDeckId) : undefined;
                          const assignedLabel = assignedDeck?.name || item.targetDeckName || '';
                          const isPickerOpen = deckPickerItemId === item.id;
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setDeckPickerItemId((prev) => (prev === item.id ? null : item.id))
                                }
                                title="Click to assign this card to a specific deck or Generic / Any Deck"
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] border text-[10px] font-semibold cursor-pointer transition-colors max-w-[175px] ${
                                  assignedLabel
                                    ? 'bg-[#dce8f5] hover:bg-[#c8ddf2] border-[#2b5276] text-[#1d3c5c]'
                                    : 'bg-[#fbf3dc] hover:bg-[#f0e0b6] border-[#a9874f] text-[#5a4325]'
                                }`}
                              >
                                <Swords className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate">
                                  {assignedLabel || 'Generic / Any Deck'}
                                </span>
                                <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-75" />
                              </button>

                              {isPickerOpen && (
                                <div className="absolute left-0 top-full mt-1 z-30 w-56 max-h-64 overflow-y-auto rounded-[4px] bg-[#fbf3dc] border-2 border-[#6e5018] shadow-xl py-1 text-left">
                                  <div className="px-2.5 py-1 text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325] border-b border-[#d4be8e]">
                                    Assign Card Purpose
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleAssignItemDeck(item, null)}
                                    className={`w-full px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-[#efe0b8] cursor-pointer ${
                                      !item.targetDeckId ? 'font-bold text-[#2a1606] bg-[#f3e5bf]' : 'text-[#4a2c0c]'
                                    }`}
                                  >
                                    <span>Generic / Any Deck</span>
                                    {!item.targetDeckId && <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />}
                                  </button>

                                  {physicalDecks.length > 0 && (
                                    <>
                                      <div className="px-2.5 pt-1.5 pb-0.5 text-[9px] font-arena font-bold uppercase tracking-wider text-[#6e5018]">
                                        Physical Decks
                                      </div>
                                      {physicalDecks.map((d) => {
                                        const isActive = item.targetDeckId === d.id;
                                        return (
                                          <button
                                            key={d.id}
                                            type="button"
                                            onClick={() => void handleAssignItemDeck(item, d)}
                                            className={`w-full px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-[#efe0b8] cursor-pointer ${
                                              isActive ? 'font-bold text-[#1d3c5c] bg-[#dce8f5]' : 'text-[#2a1606]'
                                            }`}
                                          >
                                            <span className="truncate">{d.name}</span>
                                            {isActive && <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />}
                                          </button>
                                        );
                                      })}
                                    </>
                                  )}

                                  {whatIfDecks.length > 0 && (
                                    <>
                                      <div className="px-2.5 pt-1.5 pb-0.5 text-[9px] font-arena font-bold uppercase tracking-wider text-[#2b5276]">
                                        What-If Decks
                                      </div>
                                      {whatIfDecks.map((d) => {
                                        const isActive = item.targetDeckId === d.id;
                                        return (
                                          <button
                                            key={d.id}
                                            type="button"
                                            onClick={() => void handleAssignItemDeck(item, d)}
                                            className={`w-full px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-[#efe0b8] cursor-pointer ${
                                              isActive ? 'font-bold text-[#1d3c5c] bg-[#dce8f5]' : 'text-[#2a1606]'
                                            }`}
                                          >
                                            <span className="truncate">{d.name}</span>
                                            {isActive && <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />}
                                          </button>
                                        );
                                      })}
                                    </>
                                  )}

                                  {sandboxDecks.length > 0 && (
                                    <>
                                      <div className="px-2.5 pt-1.5 pb-0.5 text-[9px] font-arena font-bold uppercase tracking-wider text-[#1b6355]">
                                        Sandbox Decks
                                      </div>
                                      {sandboxDecks.map((d) => {
                                        const isActive = item.targetDeckId === d.id;
                                        return (
                                          <button
                                            key={d.id}
                                            type="button"
                                            onClick={() => void handleAssignItemDeck(item, d)}
                                            className={`w-full px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-[#efe0b8] cursor-pointer ${
                                              isActive ? 'font-bold text-[#12453b] bg-[#d8f5ee]' : 'text-[#2a1606]'
                                            }`}
                                          >
                                            <span className="truncate">{d.name}</span>
                                            {isActive && <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />}
                                          </button>
                                        );
                                      })}
                                    </>
                                  )}

                                  {friendDecks.length > 0 && (
                                    <>
                                      <div className="px-2.5 pt-1.5 pb-0.5 text-[9px] font-arena font-bold uppercase tracking-wider text-[#5a2d82]">
                                        Friends&apos; Decks
                                      </div>
                                      {friendDecks.map((d) => {
                                        const isActive = item.targetDeckId === d.id;
                                        return (
                                          <button
                                            key={d.id}
                                            type="button"
                                            onClick={() => void handleAssignItemDeck(item, d)}
                                            className={`w-full px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 hover:bg-[#efe0b8] cursor-pointer ${
                                              isActive ? 'font-bold text-[#431c66] bg-[#efe3ff]' : 'text-[#2a1606]'
                                            }`}
                                          >
                                            <span className="truncate">
                                              {d.ownerName ? `${d.name} (${d.ownerName})` : d.name}
                                            </span>
                                            {isActive && <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />}
                                          </button>
                                        );
                                      })}
                                    </>
                                  )}

                                  {decks.length === 0 && (
                                    <div className="px-2.5 py-1.5 text-[11px] italic text-[#5a4325]">
                                      Create a deck in the Decks tab to assign cards to it.
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Priority + Foil + Any Printing toggles */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <select
                        value={item.priority}
                        onChange={(e) =>
                          onUpdateWantItem(item.id, {
                            priority: e.target.value as 'high' | 'medium' | 'low',
                          })
                        }
                        className={`px-2 py-0.5 rounded-[2px] text-[11px] font-bold border cursor-pointer focus:outline-none ${pStyle.cls}`}
                      >
                        <option value="high" className="bg-[#fbf3dc] text-[#7a1d14]">
                          High Priority
                        </option>
                        <option value="medium" className="bg-[#fbf3dc] text-[#5c3a08]">
                          Medium Priority
                        </option>
                        <option value="low" className="bg-[#fbf3dc] text-[#1d3c5c]">
                          Low Priority
                        </option>
                      </select>

                      <button
                        onClick={() => onUpdateWantItem(item.id, { preferFoil: !item.preferFoil })}
                        className={`px-2 py-0.5 rounded-[2px] text-[11px] font-semibold border flex items-center gap-0.5 cursor-pointer ${
                          item.preferFoil
                            ? 'bg-[#c9a24a] border-[#5a4012] text-[#2a1c0d]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                        }`}
                      >
                        <Sparkles className="w-2.5 h-2.5" />
                        Foil
                      </button>

                      <button
                        onClick={() => onUpdateWantItem(item.id, { anyPrinting: !item.anyPrinting })}
                        className={`px-2 py-0.5 rounded-[2px] text-[11px] font-semibold border cursor-pointer ${
                          item.anyPrinting
                            ? 'bg-[#dce8f5] border-[#2b5276] text-[#1d3c5c]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                        }`}
                      >
                        {item.anyPrinting ? 'Any Print' : 'Exact Print'}
                      </button>
                    </div>
                  </div>

                  {/* Bottom Row: Quantity + Acquire + Delete */}
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#a9874f]/50">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() =>
                          item.quantity > 1
                            ? onUpdateWantItem(item.id, { quantity: item.quantity - 1 })
                            : onDeleteWantItem(item.id)
                        }
                        className="w-6 h-6 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] text-[#2a1c0d] border border-[#a9874f] flex items-center justify-center cursor-pointer"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-6 text-center text-xs font-mono-num font-bold text-[#2a1c0d]">
                        ×{item.quantity}
                      </span>
                      <button
                        onClick={() => onUpdateWantItem(item.id, { quantity: item.quantity + 1 })}
                        className="w-6 h-6 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] text-[#2a1c0d] border border-[#a9874f] flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setPendingAcquire(item)}
                        title="Move to Collection (enter price paid)"
                        className="px-2.5 py-1 rounded-[2px] text-[11px] font-arena font-bold bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white border border-[#1d4a25] flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Acquired
                      </button>
                      <button
                        onClick={() => onDeleteWantItem(item.id)}
                        title="Remove from Want List"
                        className="p-1.5 rounded text-[#5a4325] hover:text-[#9e2a1e] hover:bg-[#f8d7d0] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pendingAcquire && (
        <PaidCostDialog
          card={pendingAcquire.card}
          isFoil={pendingAcquire.preferFoil}
          quantity={pendingAcquire.quantity}
          confirmLabel="CONFIRM ACQUIRED"
          onCancel={() => setPendingAcquire(null)}
          onConfirm={async (paidUsd, resolvedCard) => {
            const target = pendingAcquire;
            setPendingAcquire(null);
            await onAcquireWantItem(
              target.id,
              paidUsd,
              resolvedCard.id !== target.card.id ? resolvedCard : undefined
            );
          }}
        />
      )}
    </div>
  );
};
