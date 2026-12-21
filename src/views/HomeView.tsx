import React, { useMemo } from 'react';
import {
  Layers,
  Swords,
  Heart,
  Link2,
  Hammer,
  Crown,
  ArrowRight,
} from 'lucide-react';
import type { ActiveTab, CardData, CollectionEntry, CommanderDeck, WantListItem } from '../types';
import { ColorIdentityPips } from '../components/common/ManaCost';
import { buildDeckOwnershipPools, computeDeckStats, formatUsd, getDeckKind, getEntryTotalPaid, isProxyCard } from '../utils/mtg';

interface HomeViewProps {
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  wantList: WantListItem[];
  onNavigate: (tab: ActiveTab) => void;
  onOpenDeck: (deckId: string) => void;
  onOpenArchidektImport: () => void;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  collection,
  decks,
  wantList,
  onNavigate,
  onOpenDeck,
  onOpenArchidektImport,
  onInspectCard,
}) => {
  const summary = useMemo(() => {
    const entries = Object.values(collection);
    let totalCards = 0;
    let foilCards = 0;
    let collectionValue = 0;
    let totalPaid = 0;
    let trackedMarket = 0;
    let trackedCount = 0;
    let proxyCards = 0;
    let proxyPaid = 0;
    for (const e of entries) {
      const copies = e.quantity + e.foilQuantity;
      const entryPaid = getEntryTotalPaid(e);
      if (isProxyCard(e.card)) {
        proxyCards += copies;
        if (entryPaid !== null) proxyPaid += entryPaid;
        continue;
      }
      totalCards += copies;
      foilCards += e.foilQuantity;
      const entryVal =
        e.quantity * (e.card.priceUsd || 0) +
        e.foilQuantity * (e.card.priceUsdFoil ?? e.card.priceUsd ?? 0);
      collectionValue += entryVal;
      if (entryPaid !== null) {
        totalPaid += entryPaid;
        trackedMarket += entryVal;
        trackedCount++;
      }
    }
    const recentCards = [...entries]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 6);

    const wantValue = wantList.reduce((s, w) => {
      const unit = w.preferFoil
        ? w.card.priceUsdFoil ?? w.card.priceUsd ?? 0
        : w.card.priceUsd ?? w.card.priceUsdFoil ?? 0;
      return s + unit * w.quantity;
    }, 0);

    const priorityWants = [...wantList]
      .sort((a, b) => {
        const order = { high: 0, medium: 1, low: 2 };
        return order[a.priority] - order[b.priority];
      })
      .slice(0, 5);

    return {
      totalCards,
      uniquePrintings: entries.length,
      foilCards,
      collectionValue,
      totalPaid,
      trackedNetDiff: trackedMarket - totalPaid,
      trackedCount,
      proxyCards,
      proxyPaid,
      recentCards,
      wantValue,
      priorityWants,
    };
  }, [collection, wantList]);

  const { realDecksCount, whatIfDecksCount, sandboxDecksCount, friendDecksCount } = useMemo(() => {
    let real = 0;
    let whatIf = 0;
    let sandbox = 0;
    let friend = 0;
    for (const d of decks) {
      const k = getDeckKind(d);
      if (k === 'whatif') whatIf++;
      else if (k === 'sandbox') sandbox++;
      else if (k === 'friend') friend++;
      else real++;
    }
    return {
      realDecksCount: real,
      whatIfDecksCount: whatIf,
      sandboxDecksCount: sandbox,
      friendDecksCount: friend,
    };
  }, [decks]);

  const topDeckSummaries = useMemo(() => {
    const pools = buildDeckOwnershipPools(collection);
    return decks.slice(0, 4).map((deck) => ({
      deck,
      st: computeDeckStats(deck, collection, undefined, undefined, pools),
    }));
  }, [decks, collection]);

  return (
    <div className="space-y-6">
      {/* Parchment Overview Header + KPI Strip */}
      <section className="arena-panel-gold p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
          <div className="space-y-1 max-w-xl">
            <h1 className="font-arena text-2xl sm:text-3xl font-black text-[#2a1606] tracking-wide">
              My Commander Vault
            </h1>
            <p className="text-sm sm:text-[15px] text-[#5a4325]">
              Manage your cards, build Commander decks from what you own, and track upgrades in one place.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={() => onNavigate('deckbuilding')}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Hammer className="w-4 h-4" />
              Build a Deck
            </button>
            <button
              onClick={() => onNavigate('collection')}
              className="arena-btn-secondary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-4 h-4 text-[#f3dc8f]" />
              My Collection
            </button>
            <button
              onClick={onOpenArchidektImport}
              className="arena-btn-secondary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Link2 className="w-4 h-4 text-[#f3dc8f]" />
              Import Deck
            </button>
          </div>
        </div>

        {/* 4 Parchment KPI Plaques */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <button
            onClick={() => onNavigate('collection')}
            className="parch-inset hover:bg-[#fff6dc] hover:border-[#6e5018] p-3.5 text-left transition-colors cursor-pointer"
          >
            <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#5a4325]">Collection Cards</div>
            <div className="text-2xl font-bold font-mono-num text-[#2a1606] mt-1">
              {summary.totalCards.toLocaleString()}
            </div>
            <div className="text-xs font-mono-num text-[#2f6e3a] font-bold mt-0.5">
              {formatUsd(summary.collectionValue)} market
            </div>
            {summary.trackedCount > 0 && (
              <div className="text-[11px] font-mono-num text-[#5a4325] mt-0.5">
                Paid <strong className="text-[#2b5276]">{formatUsd(summary.totalPaid)}</strong>{' '}
                <span
                  className={
                    summary.trackedNetDiff >= 0
                      ? 'text-[#2f6e3a] font-bold'
                      : 'text-[#9e2a1e] font-bold'
                  }
                >
                  ({summary.trackedNetDiff >= 0 ? '+' : '-'}
                  {formatUsd(Math.abs(summary.trackedNetDiff))})
                </span>
              </div>
            )}
            {summary.proxyCards > 0 && (
              <div className="text-[11px] font-mono-num text-[#431c66] font-semibold mt-0.5">
                Proxies: {summary.proxyCards} ({formatUsd(summary.proxyPaid)} pool)
              </div>
            )}
          </button>

          <button
            onClick={() => onNavigate('decks')}
            className="parch-inset hover:bg-[#fff6dc] hover:border-[#6e5018] p-3.5 text-left transition-colors cursor-pointer"
          >
            <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#5a4325]">Commander Decks</div>
            <div className="text-2xl font-bold font-mono-num text-[#2b5276] mt-1">{decks.length}</div>
            <div className="text-xs text-[#5a4325] mt-0.5">
              {realDecksCount} Physical
              {whatIfDecksCount > 0 ? ` • ${whatIfDecksCount} What-If` : ''}
              {sandboxDecksCount > 0 ? ` • ${sandboxDecksCount} Sandbox` : ''}
              {friendDecksCount > 0 ? ` • ${friendDecksCount} Friends'` : ''}
            </div>
          </button>

          <button
            onClick={() => onNavigate('collection')}
            className="parch-inset hover:bg-[#fff6dc] hover:border-[#6e5018] p-3.5 text-left transition-colors cursor-pointer"
          >
            <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#5a4325]">Unique Printings</div>
            <div className="text-2xl font-bold font-mono-num text-[#7a5414] mt-1">
              {summary.uniquePrintings}
            </div>
            <div className="text-xs font-mono-num text-[#5a4325] mt-0.5">
              {summary.foilCards} foil copies
            </div>
          </button>

          <button
            onClick={() => onNavigate('wantlist')}
            className="parch-inset hover:bg-[#fff6dc] hover:border-[#6e5018] p-3.5 text-left transition-colors cursor-pointer"
          >
            <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#5a4325]">Cards I Want</div>
            <div className="text-2xl font-bold font-mono-num text-[#9e2a1e] mt-1">{wantList.length}</div>
            <div className="text-xs font-mono-num text-[#2f6e3a] font-bold mt-0.5">
              {formatUsd(summary.wantValue)}
            </div>
          </button>
        </div>
      </section>

      {/* Commander Decks Strip */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-arena text-lg font-bold text-[#f3dc8f] flex items-center gap-2 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Swords className="w-4 h-4 text-[#c9a24a]" />
            Your Commander Decks
          </h2>
          <button
            onClick={() => onNavigate('decks')}
            className="text-xs font-arena font-bold text-[#f3dc8f] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            View All Decks <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {decks.length === 0 ? (
          <div className="arena-panel p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <div className="font-arena text-base font-bold text-[#2a1606]">No Commander Decks Yet</div>
              <p className="text-sm text-[#5a4325] mt-0.5">
                Import a deck link or create a new deck from your Collection.
              </p>
            </div>
            <button
              onClick={onOpenArchidektImport}
              className="arena-btn-primary px-4 py-2 text-xs shrink-0 cursor-pointer"
            >
              Import Deck
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {topDeckSummaries.map(({ deck, st }) => {
              const kind = getDeckKind(deck);
              const cmdr = deck.cards.find((c) => c.isCommander);
              const art = deck.coverArt || cmdr?.card.artCrop || deck.cards[0]?.card.artCrop;
              return (
                <div
                  key={deck.id}
                  onClick={() => onOpenDeck(deck.id)}
                  className="rounded-[3px] overflow-hidden cursor-pointer group border border-[#6e5018] hover:border-[#f3dc8f] shadow-[0_6px_18px_rgba(0,0,0,.55)] transition-colors bg-[#f0e4c6]"
                >
                  <div className="relative h-32 bg-[#1a1007] overflow-hidden">
                    {art && (
                      <img
                        src={art}
                        alt={deck.name}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover object-top group-hover:scale-[1.03] transition-transform"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-[#1a1007] via-[#1a1007]/55 to-transparent" />
                    <div className="absolute top-2 left-2 flex items-center gap-1.5">
                      <div className="bg-[#1f130a]/90 px-2 py-0.5 rounded-[2px] border border-[#6e5018]">
                        <ColorIdentityPips colors={st.colorIdentity} size="xs" />
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded-[2px] font-arena text-[10px] font-bold border ${
                          kind === 'whatif'
                            ? 'bg-[#2b5276] text-[#f3f7fc] border-[#9cc7ea]'
                            : kind === 'sandbox'
                              ? 'bg-[#1b6355] text-[#ecfffb] border-[#8be3cf]'
                              : kind === 'friend'
                                ? 'bg-[#5a2d82] text-[#f7f0ff] border-[#d5b4ff]'
                                : 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                        }`}
                      >
                        {kind === 'whatif'
                          ? 'What-If'
                          : kind === 'sandbox'
                            ? 'Sandbox'
                            : kind === 'friend'
                              ? deck.ownerName
                                ? `Friend · ${deck.ownerName}`
                                : 'Friend'
                              : 'My Deck'}
                      </span>
                    </div>
                    <div className="absolute bottom-2 left-3 right-3">
                      <div className="font-arena text-sm font-bold text-[#f3dc8f] truncate drop-shadow-[0_1px_1px_#000]">{deck.name}</div>
                      <div className="text-xs text-[#f0e4c6] truncate flex items-center gap-1">
                        <Crown className="w-3 h-3 text-[#f3dc8f] shrink-0" />
                        {cmdr ? cmdr.card.name : 'No Commander'}
                      </div>
                    </div>
                  </div>
                  <div className="px-3 py-2 flex items-center justify-between text-xs bg-gradient-to-b from-[#f0e4c6] to-[#e0cba0] border-t border-[#6e5018]">
                    <span className="font-mono-num font-bold text-[#7a5414]">
                      {st.totalCards}/100
                    </span>
                    <span className="font-mono-num text-[#5a4325]">
                      {st.ownedCardsCount} owned •{' '}
                      <strong className="text-[#2f6e3a]">{formatUsd(st.estimatedValue)}</strong>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bottom Split: Recent Collection Additions (Felt) + Priority Want List (Parchment) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 felt-table p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[#c9a24a]/35 pb-2">
            <h3 className="font-arena text-sm font-bold text-[#f3dc8f] flex items-center gap-2 tracking-wider">
              <Layers className="w-4 h-4 text-[#c9a24a]" />
              Recently Added to Collection
            </h3>
            <button
              onClick={() => onNavigate('collection')}
              className="text-xs font-arena font-bold text-[#f3dc8f] hover:underline cursor-pointer"
            >
              Open Collection
            </button>
          </div>
          {summary.recentCards.length === 0 ? (
            <div className="py-10 text-center text-sm italic text-[#e0cba0]">
              No cards added yet. Head to Collection or Card Search to add your first printings.
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
              {summary.recentCards.map((entry) => (
                <div
                  key={entry.card.id}
                  onClick={() => onInspectCard(entry.card, 'details')}
                  className="mtg-card-frame relative rounded-md overflow-hidden aspect-[488/680] border border-[#6e5018] cursor-pointer shadow-md"
                >
                  {entry.card.imageNormal && (
                    <img
                      src={entry.card.imageNormal}
                      alt={entry.card.name}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-[2px] bg-[#1f130a]/95 text-[10px] font-mono-num font-bold text-[#f3dc8f] border border-[#c9a24a]">
                    ×{entry.quantity + entry.foilQuantity}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 arena-panel p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[#6e5018]/35 pb-2">
            <h3 className="font-arena text-sm font-bold text-[#4a2c0c] flex items-center gap-2 tracking-wider">
              <Heart className="w-4 h-4 text-[#9e2a1e]" />
              Top Cards I Want
            </h3>
            <button
              onClick={() => onNavigate('wantlist')}
              className="text-xs font-arena font-bold text-[#7a2a1e] hover:underline cursor-pointer"
            >
              View All
            </button>
          </div>
          {summary.priorityWants.length === 0 ? (
            <div className="py-10 text-center text-sm italic text-[#5a4325]">
              Your Want List is empty.
            </div>
          ) : (
            <div className="space-y-2">
              {summary.priorityWants.map((item) => (
                <div
                  key={item.id}
                  onClick={() => onInspectCard(item.card, 'details')}
                  className="parch-inset hover:bg-[#fff6dc] hover:border-[#6e5018] flex items-center gap-2.5 p-2 cursor-pointer transition-colors"
                >
                  <img
                    src={item.card.imageSmall || item.card.imageNormal}
                    alt={item.card.name}
                    className="w-8 h-11 rounded object-cover shrink-0 border border-[#5c4318]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-[#2a1c0d] truncate">
                      {item.card.name}
                    </div>
                    <div className="text-[11px] text-[#5a4325] truncate font-mono-num">
                      {item.targetDeckName
                        ? `For ${item.targetDeckName}`
                        : `${item.card.setCode} #${item.card.collectorNumber}`}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-mono-num font-bold text-[#2f6e3a]">
                      {formatUsd(item.card.priceUsd ?? item.card.priceUsdFoil)}
                    </div>
                    <div className="text-[10px] font-arena uppercase font-bold text-[#9e2a1e]">
                      {item.priority}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
