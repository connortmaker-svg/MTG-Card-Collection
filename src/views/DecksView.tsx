import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  ArrowLeft,
  Crown,
  Heart,
  Layers,
  Search,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  X,
  Minus,
  Repeat,
  Sparkles,
  FlaskConical,
  Check,
  ArrowRightLeft,
  GitBranch,
  RotateCcw,
  ChevronDown,
  Upload,
  Zap,
  Wand2,
  Camera,
  Swords,
  Gift,
  Copy,
  RefreshCw,
  TrendingUp,
  Printer,
  FileText,
  Users,
  BarChart3,
  Image as ImageIcon,
} from 'lucide-react';
import { api } from '../api';
import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
  DeckComboAnalysis,
  DeckKind,
  DeckTokenEntry,
  PreconDeconstructPlan,
  VaultData,
} from '../types';
import { formatGiveawayDecklistText } from '../utils/preconDeconstruct';
import { ColorIdentityPips } from '../components/common/ManaCost';
import { DeckCardPreviewPanel, DeckStatsTopBar } from '../components/deck/DeckStatsPanel';
import { DeckGauntletCard } from '../components/deck/DeckGauntletCard';
import { DeckGallery } from '../components/deck/DeckGallery';

const ArchidektExportModal = lazy(() =>
  import('../components/deck/ArchidektExportModal').then((m) => ({ default: m.ArchidektExportModal }))
);
const DeckTokensModal = lazy(() =>
  import('../components/deck/DeckTokensModal').then((m) => ({ default: m.DeckTokensModal }))
);
const ApplyWhatIfModal = lazy(() =>
  import('../components/deck/ApplyWhatIfModal').then((m) => ({ default: m.ApplyWhatIfModal }))
);
const DeckCombosModal = lazy(() =>
  import('../components/deck/DeckCombosModal').then((m) => ({ default: m.DeckCombosModal }))
);
const DeckOptimizerModal = lazy(() =>
  import('../components/deck/DeckOptimizerModal').then((m) => ({ default: m.DeckOptimizerModal }))
);
const CollectionDeckBuilderModal = lazy(() =>
  import('../components/deck/CollectionDeckBuilderModal').then((m) => ({
    default: m.CollectionDeckBuilderModal,
  }))
);
const PreconDeconstructModal = lazy(() =>
  import('../components/deck/PreconDeconstructModal').then((m) => ({
    default: m.PreconDeconstructModal,
  }))
);
const ArchidektSyncModal = lazy(() =>
  import('../components/deck/ArchidektSyncModal').then((m) => ({
    default: m.ArchidektSyncModal,
  }))
);
const CollectionUpgradesModal = lazy(() =>
  import('../components/deck/CollectionUpgradesModal').then((m) => ({
    default: m.CollectionUpgradesModal,
  }))
);
const GiveAwayDeckModal = lazy(() =>
  import('../components/deck/GiveAwayDeckModal').then((m) => ({
    default: m.GiveAwayDeckModal,
  }))
);
const PrintDeckStatsCardModal = lazy(() =>
  import('../components/deck/PrintDeckStatsCardModal').then((m) => ({
    default: m.PrintDeckStatsCardModal,
  }))
);
const UpdateWhatIfDecklistModal = lazy(() =>
  import('../components/deck/UpdateWhatIfDecklistModal').then((m) => ({
    default: m.UpdateWhatIfDecklistModal,
  }))
);
const PromoteToPhysicalModal = lazy(() =>
  import('../components/deck/PromoteToPhysicalModal').then((m) => ({
    default: m.PromoteToPhysicalModal,
  }))
);
const DeckGauntletModal = lazy(() =>
  import('../components/deck/DeckGauntletModal').then((m) => ({
    default: m.DeckGauntletModal,
  }))
);
const DeckVisualExportModal = lazy(() =>
  import('../components/deck/DeckVisualExportModal').then((m) => ({
    default: m.DeckVisualExportModal,
  }))
);
import {
  allowsMultipleCopies,
  buildCollectionIndex,
  canBeCommander,
  computeDeckStats,
  computeUsedInRealDecks,
  getDeckKind,
  getExactOwnedCount,
  getIndexedOwnershipSummary,
  getPrimaryCardType,
  getProxyArtMode,
  isProxyCard,
  MANA_COLORS,
  planPullOwnedFromMaybeboard,
  type CollectionIndex,
  type PromoteToPhysicalPlan,
} from '../utils/mtg';

interface DecksViewProps {
  decks: CommanderDeck[];
  collection: Record<string, CollectionEntry>;
  cardMeta: Record<string, ArchidektCardMeta>;
  selectedDeckId: string | null;
  onSelectDeck: (deckId: string | null) => void;
  onCreateDeck: (name: string, kind: DeckKind, ownerName?: string) => Promise<CommanderDeck>;
  onCreateWhatIfDeck: (sourceDeck: CommanderDeck) => Promise<CommanderDeck>;
  onSaveBuiltWhatIfDeck: (payload: {
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => Promise<CommanderDeck>;
  onSavePreconDeconstructDeck: (payload: {
    existingDeckId?: string | null;
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
    preconDeconstruct: PreconDeconstructPlan;
  }) => Promise<CommanderDeck>;
  onFinalizedPreconVault: (
    nextVault: VaultData,
    summaryText: string,
    deletedDeckId?: string | null
  ) => void;
  onUpdateDeck: (deckId: string, patch: Partial<CommanderDeck>) => Promise<void>;
  onDeleteDeck: (deckId: string) => Promise<void>;
  onGiveAwayDeck: (deck: CommanderDeck) => Promise<void>;
  onCreateWhatIfWithSwaps: (
    sourceDeck: CommanderDeck,
    swaps: { addCard: CardData; cutEntry: DeckCardEntry | null }[]
  ) => Promise<CommanderDeck>;
  onOpenDeckbuilder?: () => void;
  onOpenArchidektImport: (defaultKind?: DeckKind) => void;
  onOpenBulkInsertDeck?: () => void;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onInspectDeckCard: (card: CardData, tab: 'details' | 'printings', onSwap: (newCard: CardData) => void) => void;
  onSendMissingToWantList: (deck: CommanderDeck, missing: { entry: DeckCardEntry; needed: number }[]) => Promise<number>;
  onAddDeckToCollection: (deck: CommanderDeck) => Promise<number>;
  onOpenDeckValidator?: (deck: CommanderDeck) => void;
  onOpenScanPhysicalDeck?: (targetDeck?: CommanderDeck | null) => void;
  onOpenBattleArena?: (deck?: CommanderDeck | null) => void;
}

interface DeckFullGridProps {
  commanders: DeckCardEntry[];
  typeGroups: { type: string; entries: DeckCardEntry[] }[];
  showMaybeboard: boolean;
  isFreeBuild: boolean;
  isFriend: boolean;
  collectionIndex: CollectionIndex;
  offColorIdSet: Set<string>;
  onHoverCard: (card: CardData) => void;
  onInspectEntry: (entry: DeckCardEntry) => void;
  onSetBasicLandQty: (card: CardData, nextQty: number) => void;
  onRemoveEntry: (entry: DeckCardEntry) => void;
  onToggleCommander: (entry: DeckCardEntry) => void;
  onMoveFromMaybeboard?: (entry: DeckCardEntry) => void;
}

/** Memoized Full Grid so hovering cards for the side preview NEVER re-renders the 100-card grid. */
const DeckFullGrid = memo<DeckFullGridProps>(({
  commanders,
  typeGroups,
  showMaybeboard,
  isFreeBuild,
  isFriend,
  collectionIndex,
  offColorIdSet,
  onHoverCard,
  onInspectEntry,
  onSetBasicLandQty,
  onRemoveEntry,
  onToggleCommander,
  onMoveFromMaybeboard,
}) => {
  const renderCard = (entry: DeckCardEntry) => {
    const c = entry.card;
    const isMulti = allowsMultipleCopies(c);
    const own = getIndexedOwnershipSummary(c, collectionIndex);
    const exactOwned = own.exactTotal;
    const isOwned = own.anyPrintingTotal >= entry.quantity;
    const isExactOwned = exactOwned >= entry.quantity;
    const isOffColor = offColorIdSet.has(c.id);

    return (
      <div
        key={`${c.id}-${entry.isMaybeboard ? 'mb' : 'main'}`}
        onMouseEnter={() => onHoverCard(c)}
        className="relative group card-tile-opt"
      >
        <div
          onClick={() => onInspectEntry(entry)}
          className={`mtg-card-frame relative rounded-[10px] overflow-hidden aspect-[488/680] bg-[#140c06] border cursor-pointer ${
            isOffColor
              ? 'border-[#f87171] ring-1 ring-[#f87171]/60'
              : entry.isFoil
                ? 'border-[#f3dc8f] foil-shimmer'
                : isFriend || isOwned
                  ? 'border-[#6e5018]'
                  : 'border-[#fbbf24]/75'
          }`}
        >
          {c.imageNormal ? (
            <img
              src={c.imageNormal}
              alt={c.name}
              loading="lazy"
              decoding="async"
              className={`w-full h-full object-cover ${!isFriend && !isOwned ? 'brightness-90 saturate-[0.85]' : ''}`}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center p-2 text-xs text-center text-[#f0e4c6]">
              {c.name}
            </div>
          )}

          {entry.quantity > 1 && (
            <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-[2px] bg-[#1f130a]/95 text-[#f3dc8f] border border-[#c9a24a] font-mono-num font-bold text-xs shadow">
              ×{entry.quantity}
            </span>
          )}

          {isMulti && (
            <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-[2px] bg-[#1f130a]/90 text-[#f3dc8f] border border-[#6e5018] font-mono-num font-bold text-[9px] tracking-wide shadow group-hover:opacity-0 transition-opacity">
              {c.setCode} #{c.collectorNumber}
            </span>
          )}

          {(!isFriend || isOwned) && (
            <span
              title={
                isExactOwned
                  ? `Owned exact printing (${exactOwned})`
                  : isOwned
                    ? `Owned in another printing (${own.anyPrintingTotal} total)`
                    : `Missing from your collection`
              }
              className={`absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-[2px] text-[9px] font-bold uppercase tracking-wide shadow ${
                isExactOwned
                  ? 'bg-[#2f6e3a]/95 text-white border border-[#9fe0a8]'
                  : isOwned
                    ? 'bg-[#2b5276]/95 text-white border border-[#9cc7ea]'
                    : 'bg-[#752718]/95 text-[#fff2eb] border border-[#d9957d]'
              }`}
            >
              {isExactOwned ? 'Owned' : isOwned ? 'Alt Print' : 'Missing'}
            </span>
          )}

          {isProxyCard(c) && (
            <span
              className={`absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-[2px] text-[9px] font-arena font-bold uppercase tracking-wide shadow group-hover:opacity-0 transition-opacity border ${
                getProxyArtMode(c) === 'custom-art'
                  ? 'bg-[#6e124e]/95 text-[#ffe6f6] border-[#f0a8d8]'
                  : 'bg-[#5a2d82]/95 text-[#f7f0ff] border-[#cfa8ff]'
              }`}
            >
              {getProxyArtMode(c) === 'custom-art' ? 'Custom Art' : 'Proxy'}
            </span>
          )}

          {entry.isMaybeboard && entry.isCommander && (
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-[2px] bg-[#c9a24a]/95 text-[#2a1c0d] border border-[#5a4012] font-arena font-bold text-[9px] uppercase tracking-wide shadow flex items-center gap-0.5">
              <Crown className="w-2.5 h-2.5" /> Cmdr
            </span>
          )}

          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-x-0 bottom-0 p-1.5 bg-gradient-to-t from-black/95 via-black/85 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-between gap-1"
          >
            {entry.isMaybeboard && onMoveFromMaybeboard ? (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onMoveFromMaybeboard(entry)}
                  title="Move to Mainboard"
                  className="px-2 h-6 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white border border-[#9fe0a8]/50 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Main
                </button>
                <button
                  onClick={() => onRemoveEntry(entry)}
                  title="Remove from Maybeboard"
                  className="w-6 h-6 rounded-[2px] bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ) : isMulti ? (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => onSetBasicLandQty(c, entry.quantity - 1)}
                  title="Remove 1 copy"
                  className="w-6 h-6 rounded-[2px] bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 flex items-center justify-center cursor-pointer"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  onClick={() => onSetBasicLandQty(c, entry.quantity + 1)}
                  disabled={!isFreeBuild && entry.quantity >= exactOwned}
                  title={
                    !isFreeBuild && entry.quantity >= exactOwned
                      ? `All ${exactOwned} owned copies already in deck`
                      : 'Add 1 copy'
                  }
                  className="w-6 h-6 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] disabled:opacity-35 text-white border border-[#9fe0a8]/50 flex items-center justify-center cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => onRemoveEntry(entry)}
                title="Remove from Deck"
                className="px-2 h-6 rounded-[2px] bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Remove
              </button>
            )}

            <div className="flex items-center gap-1">
              {canBeCommander(c) && (
                <button
                  onClick={() => onToggleCommander(entry)}
                  title="Set as Commander"
                  className="w-6 h-6 rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] border border-[#5a4012] flex items-center justify-center cursor-pointer"
                >
                  <Crown className="w-3 h-3" />
                </button>
              )}
              <button
                onClick={() => onInspectEntry(entry)}
                title="Printings"
                className="w-6 h-6 rounded-[2px] bg-[#2b5276] hover:bg-[#3c6f9c] text-white border border-[#9cc7ea]/50 flex items-center justify-center cursor-pointer"
              >
                <Repeat className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="felt-table p-4 sm:p-5 space-y-6 pb-8">
      {commanders.length > 0 && !showMaybeboard && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-3">
            <h3 className="font-arena text-sm font-bold tracking-wider text-[#f3dc8f] flex items-center gap-1.5">
              <Crown className="w-4 h-4 text-[#c9a24a]" /> COMMANDER ({commanders.length})
            </h3>
            <div className="flex-1 h-px bg-[#c9a24a]/40" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3.5">
            {commanders.map(renderCard)}
          </div>
        </div>
      )}

      {typeGroups.map((group) => {
        const count = group.entries.reduce((s, e) => s + e.quantity, 0);
        return (
          <div key={group.type} className="space-y-2.5">
            <div className="flex items-center gap-3">
              <h3 className="font-arena text-sm font-bold tracking-wider text-[#f3dc8f]">
                {group.type.toUpperCase()} ({count})
              </h3>
              <div className="flex-1 h-px bg-[#c9a24a]/40" />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3.5">
              {group.entries.map(renderCard)}
            </div>
          </div>
        );
      })}
    </div>
  );
});

interface DeckWorkspaceProps extends Omit<DeckFullGridProps, 'onHoverCard'> {
  activeDeck: CommanderDeck;
  collection: Record<string, CollectionEntry>;
  hasVisibleCards: boolean;
  onInspectDeckCard: (card: CardData, tab: 'details' | 'printings', onSwap: (newCard: CardData) => void) => void;
  onSwapPrinting: (entry: DeckCardEntry, newCard: CardData) => void;
}

/** Isolates hoveredCard state so hovering any card ONLY updates the pinned preview panel. */
const DeckWorkspace: React.FC<DeckWorkspaceProps> = ({
  activeDeck,
  collection,
  hasVisibleCards,
  commanders,
  typeGroups,
  showMaybeboard,
  isFreeBuild,
  isFriend,
  collectionIndex,
  offColorIdSet,
  onInspectEntry,
  onSetBasicLandQty,
  onRemoveEntry,
  onToggleCommander,
  onMoveFromMaybeboard,
  onInspectDeckCard,
  onSwapPrinting,
}) => {
  const [hoveredCard, setHoveredCard] = useState<CardData | null>(null);

  useEffect(() => {
    setHoveredCard(null);
  }, [activeDeck.id]);

  const handleHoverCard = useCallback((card: CardData) => {
    setHoveredCard((prev) => (prev?.id === card.id ? prev : card));
  }, []);

  return (
    <div className="flex flex-col lg:flex-row gap-5 items-start">
      <div className="flex-1 min-w-0 w-full">
        {!hasVisibleCards ? (
          <div className="arena-panel py-16 text-center space-y-2">
            <Sparkles className="w-8 h-8 mx-auto text-[#8a6518]" />
            <div className="font-arena text-base font-bold text-[#2a1606]">
              {activeDeck.cards.length === 0 ? 'Deck is Empty' : 'No Cards Match Current Filter'}
            </div>
            <p className="text-sm text-[#5a4325]">
              Click{' '}
              <strong className="text-[#2a1c0d]">
                {isFreeBuild ? '+ Add Any Card' : '+ Add From Collection'}
              </strong>{' '}
              above to start building visually!
            </p>
          </div>
        ) : (
          <DeckFullGrid
            commanders={commanders}
            typeGroups={typeGroups}
            showMaybeboard={showMaybeboard}
            isFreeBuild={isFreeBuild}
            isFriend={isFriend}
            collectionIndex={collectionIndex}
            offColorIdSet={offColorIdSet}
            onHoverCard={handleHoverCard}
            onInspectEntry={onInspectEntry}
            onSetBasicLandQty={onSetBasicLandQty}
            onRemoveEntry={onRemoveEntry}
            onToggleCommander={onToggleCommander}
            onMoveFromMaybeboard={onMoveFromMaybeboard}
          />
        )}
      </div>

      {/* Always-Visible, Non-Scrolling Pinned Card Preview on the Side */}
      <div className="w-full lg:w-[270px] xl:w-[300px] 2xl:w-[320px] shrink-0 lg:sticky lg:top-[4.25rem]">
        <DeckCardPreviewPanel
          previewCard={hoveredCard}
          commanderCard={commanders[0]?.card || null}
          collection={collection}
          onInspectCard={(cardToInspect) => {
            const matchingEntry = activeDeck.cards.find((e) => e.card.id === cardToInspect.id);
            if (matchingEntry) {
              onInspectDeckCard(cardToInspect, 'details', (newCard) =>
                onSwapPrinting(matchingEntry, newCard)
              );
            }
          }}
        />
      </div>
    </div>
  );
};

const TYPE_ORDER = [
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

export const DecksView: React.FC<DecksViewProps> = ({
  decks,
  collection,
  cardMeta,
  selectedDeckId,
  onSelectDeck,
  onCreateDeck,
  onCreateWhatIfDeck,
  onSaveBuiltWhatIfDeck,
  onSavePreconDeconstructDeck,
  onFinalizedPreconVault,
  onUpdateDeck,
  onDeleteDeck,
  onGiveAwayDeck,
  onCreateWhatIfWithSwaps,
  onOpenDeckbuilder,
  onOpenArchidektImport,
  onOpenBulkInsertDeck,
  onInspectCard,
  onInspectDeckCard,
  onSendMissingToWantList,
  onAddDeckToCollection,
  onOpenDeckValidator,
  onOpenScanPhysicalDeck,
  onOpenBattleArena,
}) => {
  const [galleryTab, setGalleryTab] = useState<DeckKind>('collection');
  const [synergyBuilderOpen, setSynergyBuilderOpen] = useState(false);
  const [preconDeconstructState, setPreconDeconstructState] = useState<{
    open: boolean;
    initialDeck: CommanderDeck | null;
  }>({ open: false, initialDeck: null });

  // Inside Deck Builder state
  const [ownershipFilter, setOwnershipFilter] = useState<'all' | 'owned' | 'missing'>('all');
  const [showMaybeboard, setShowMaybeboard] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [editingOwner, setEditingOwner] = useState(false);
  const [ownerDraft, setOwnerDraft] = useState('');
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [whatIfDiffOpen, setWhatIfDiffOpen] = useState(false);
  const [archidektExportOpen, setArchidektExportOpen] = useState(false);
  const [archidektSyncOpen, setArchidektSyncOpen] = useState(false);
  const [tokensModalOpen, setTokensModalOpen] = useState(false);
  const [combosModalOpen, setCombosModalOpen] = useState(false);
  const [optimizerModalOpen, setOptimizerModalOpen] = useState(false);
  const [collectionUpgradesOpen, setCollectionUpgradesOpen] = useState(false);
  const [giveAwayModalOpen, setGiveAwayModalOpen] = useState(false);
  const [printStatsCardOpen, setPrintStatsCardOpen] = useState(false);
  const [updateDecklistOpen, setUpdateDecklistOpen] = useState(false);
  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [gauntletModalOpen, setGauntletModalOpen] = useState(false);
  const [visualExportOpen, setVisualExportOpen] = useState(false);
  const [deckMenuOpen, setDeckMenuOpen] = useState(false);
  const deckMenuRef = useRef<HTMLDivElement>(null);
  const [applyWhatIfState, setApplyWhatIfState] = useState<{
    whatIfDeck: CommanderDeck;
    defaultTargetDeckId?: string | null;
  } | null>(null);

  useEffect(() => {
    if (!deckMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (deckMenuRef.current && !deckMenuRef.current.contains(e.target as Node)) {
        setDeckMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeckMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [deckMenuOpen]);

  const collectionIndex = useMemo(() => buildCollectionIndex(collection), [collection]);

  // Split Card Picker Drawer
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSource, setPickerSource] = useState<'collection' | 'scryfall'>('collection');
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerRespectIdentity, setPickerRespectIdentity] = useState(true);
  const [pickerShowAllPrints, setPickerShowAllPrints] = useState(false);
  const [pickerOnlyLands, setPickerOnlyLands] = useState(false);
  const [pickerFreeOnly, setPickerFreeOnly] = useState(false);
  const [pickerColors, setPickerColors] = useState<string[]>([]);
  const [pickerResults, setPickerResults] = useState<CardData[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const pickerTimer = useRef<number | null>(null);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) || null,
    [decks, selectedDeckId]
  );

  const activeDeckKind: DeckKind = activeDeck ? getDeckKind(activeDeck) : 'collection';
  const isPhysical = activeDeckKind === 'collection';
  const isWhatIf = activeDeckKind === 'whatif';
  const isSandbox = activeDeckKind === 'sandbox';
  const isFriend = activeDeckKind === 'friend';
  const isFreeBuild = isWhatIf || isSandbox || isFriend;

  const [comboAnalysis, setComboAnalysis] = useState<DeckComboAnalysis>({
    combos: [],
    allIncluded: [],
    almostIncluded: [],
  });
  const [combosLoading, setCombosLoading] = useState(false);

  const activeDeckCardSig = useMemo(() => {
    if (!activeDeck) return '';
    return activeDeck.cards
      .filter((c) => !c.isMaybeboard)
      .map((c) => `${c.isCommander ? 'C:' : ''}${c.card.name}`)
      .sort()
      .join('|');
  }, [activeDeck]);

  useEffect(() => {
    if (!activeDeck || !activeDeckCardSig) {
      setComboAnalysis({ combos: [], allIncluded: [], almostIncluded: [] });
      setCombosLoading(false);
      return;
    }
    let cancelled = false;
    setCombosLoading(true);
    const active = activeDeck.cards.filter((c) => !c.isMaybeboard);
    const commanders = active
      .filter((c) => c.isCommander)
      .map((c) => ({ card: c.card.name, quantity: c.quantity }));
    const main = active
      .filter((c) => !c.isCommander)
      .map((c) => ({ card: c.card.name, quantity: c.quantity }));
    api
      .findDeckCombos({ main, commanders })
      .then((res) => {
        if (!cancelled) {
          setComboAnalysis({
            combos: res.combos || [],
            allIncluded: res.allIncluded || res.combos || [],
            almostIncluded: res.almostIncluded || [],
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setComboAnalysis({ combos: [], allIncluded: [], almostIncluded: [] });
        }
      })
      .finally(() => {
        if (!cancelled) setCombosLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeDeck?.id, activeDeckCardSig]);

  const deckStats = useMemo(
    () => (activeDeck ? computeDeckStats(activeDeck, collection, cardMeta, comboAnalysis.combos) : null),
    [activeDeck, collection, cardMeta, comboAnalysis.combos]
  );

  useEffect(() => {
    setShowMaybeboard(false);
  }, [activeDeck?.id]);

  useEffect(() => {
    if (activeDeck) {
      setTitleDraft(activeDeck.name);
      setEditingTitle(false);
      setOwnerDraft(activeDeck.ownerName || '');
      setEditingOwner(false);
      // Real decks always pick strictly from Collection; What-If & Friends' decks default to Scryfall
      const k = getDeckKind(activeDeck);
      setPickerSource(k === 'collection' ? 'collection' : 'scryfall');
      setPickerOnlyLands(false);
    }
  }, [activeDeck?.id, activeDeck?.kind, activeDeck?.ownerName]);

  // Scryfall picker search (used for What-If & Friends' decks)
  useEffect(() => {
    if (!pickerOpen || !isFreeBuild || pickerSource !== 'scryfall' || !activeDeck || !deckStats) return;
    if (pickerTimer.current) window.clearTimeout(pickerTimer.current);
    const q = pickerQuery.trim();
    pickerTimer.current = window.setTimeout(async () => {
      setPickerLoading(true);
      try {
        const parts: string[] = ['f:commander'];
        if (q) parts.push(q);
        else if (deckStats.commanderCount === 0) parts.push('is:commander');
        if (pickerOnlyLands) parts.push('t:land');
        if (pickerRespectIdentity && deckStats.commanderCount > 0) {
          const idStr =
            deckStats.colorIdentity.length > 0 ? deckStats.colorIdentity.join('').toLowerCase() : 'c';
          parts.push(`id<=${idStr}`);
        }
        if (pickerColors.length > 0) {
          const wubrg = pickerColors.filter((c) => c !== 'C');
          if (wubrg.length > 0) parts.push(`c>=${wubrg.join('').toLowerCase()}`);
          else parts.push('c:c');
        }
        const res = await api.searchCards({
          q: parts.join(' '),
          unique: pickerShowAllPrints ? 'prints' : 'cards',
          order: pickerShowAllPrints ? 'released' : 'edhrec',
        });
        setPickerResults(res.data.slice(0, 40));
      } catch {
        setPickerResults([]);
      } finally {
        setPickerLoading(false);
      }
    }, 320);
    return () => {
      if (pickerTimer.current) window.clearTimeout(pickerTimer.current);
    };
  }, [
    pickerOpen,
    isFreeBuild,
    pickerSource,
    pickerQuery,
    pickerRespectIdentity,
    pickerShowAllPrints,
    pickerOnlyLands,
    pickerColors,
    activeDeck?.id,
    deckStats?.commanderCount,
  ]);

  // Track copies of every printing already allocated to OTHER physical decks
  const { usedInOtherPhysical, otherDeckNamesByPrinting } = useMemo(() => {
    const otherPhysical = decks.filter(
      (d) => getDeckKind(d) === 'collection' && d.id !== activeDeck?.id
    );
    const used = computeUsedInRealDecks(otherPhysical);
    const namesMap = new Map<string, string[]>();
    for (const d of otherPhysical) {
      for (const e of d.cards) {
        if (e.isMaybeboard) continue;
        const arr = namesMap.get(e.card.id) || [];
        if (!arr.includes(d.name)) arr.push(d.name);
        namesMap.set(e.card.id, arr);
      }
    }
    return { usedInOtherPhysical: used, otherDeckNamesByPrinting: namesMap };
  }, [decks, activeDeck?.id]);

  // Collection picker filtered list
  const collectionPickerEntries = useMemo(() => {
    if (!activeDeck || !deckStats) return [];
    const q = pickerQuery.trim().toLowerCase();
    const idSet = new Set(deckStats.colorIdentity);
    const inThisDeckById = new Map<string, number>();
    for (const e of activeDeck.cards) {
      if (e.isMaybeboard) continue;
      inThisDeckById.set(e.card.id, (inThisDeckById.get(e.card.id) || 0) + e.quantity);
    }

    return Object.values(collection)
      .filter((entry) => {
        const owned = entry.quantity + entry.foilQuantity;
        if (owned <= 0) return false;
        const c = entry.card;
        if (pickerOnlyLands && !(c.typeLine || '').toLowerCase().includes('land')) return false;
        if (!isFreeBuild && pickerFreeOnly) {
          const usedOther = usedInOtherPhysical.byPrintingId.get(c.id) || 0;
          const inHere = inThisDeckById.get(c.id) || 0;
          const free = owned - usedOther - inHere;
          if (free <= 0 && inHere <= 0) return false;
        }
        if (pickerRespectIdentity && deckStats.commanderCount > 0) {
          if ((c.colorIdentity || []).some((col) => !idSet.has(col))) return false;
        }
        if (pickerColors.length > 0) {
          const cid = c.colorIdentity || [];
          const wubrg = pickerColors.filter((x) => x !== 'C');
          if (wubrg.length === 0) {
            if (cid.length > 0) return false;
          } else if (!wubrg.every((col) => cid.includes(col))) {
            return false;
          }
        }
        if (q) {
          const hay = `${c.name} ${c.typeLine} ${c.oracleText} ${c.setCode} ${c.collectorNumber}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (!isFreeBuild) {
          const aOwned = a.quantity + a.foilQuantity;
          const bOwned = b.quantity + b.foilQuantity;
          const aAvail =
            aOwned - (usedInOtherPhysical.byPrintingId.get(a.card.id) || 0) > 0 ||
            (inThisDeckById.get(a.card.id) || 0) > 0
              ? 0
              : 1;
          const bAvail =
            bOwned - (usedInOtherPhysical.byPrintingId.get(b.card.id) || 0) > 0 ||
            (inThisDeckById.get(b.card.id) || 0) > 0
              ? 0
              : 1;
          if (aAvail !== bAvail) return aAvail - bAvail;
        }
        return (
          (a.card.cmc || 0) - (b.card.cmc || 0) ||
          (a.card.name || '').localeCompare(b.card.name || '') ||
          (a.card.setCode || '').localeCompare(b.card.setCode || '')
        );
      });
  }, [
    collection,
    pickerQuery,
    pickerRespectIdentity,
    pickerOnlyLands,
    pickerFreeOnly,
    pickerColors,
    activeDeck,
    deckStats,
    isFreeBuild,
    usedInOtherPhysical,
  ]);

  const showToast = (msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => setActionToast(null), 2800);
  };

  // Helper: check if a singleton card name is already in the active deck (any printing)
  const findDeckEntryByCardName = (card: CardData) => {
    if (!activeDeck) return null;
    const nameLower = card.name.toLowerCase();
    return (
      activeDeck.cards.find(
        (c) =>
          !c.isMaybeboard &&
          ((card.oracleId && c.card.oracleId === card.oracleId) ||
            c.card.name.toLowerCase() === nameLower)
      ) || null
    );
  };

  // Deck mutations enforcing strict rules:
  // - Non-basic cards: strictly 1-of (toggle on/off)
  // - Real Decks ('collection'): only owned cards allowed; basic lands capped at exact owned count
  // - Sandbox Brews ('sandbox'): any card allowed; basic lands uncapped
  const toggleSingletonInDeck = async (card: CardData, asCommander = false) => {
    if (!activeDeck) return;
    const existing = findDeckEntryByCardName(card);
    if (!isFreeBuild && !existing) {
      const exactOwned = getExactOwnedCount(card.id, collection);
      if (exactOwned <= 0) {
        showToast(`"${card.name}" is not in your Collection. Add it to Collection first or use a What-If Deck.`);
        return;
      }
      const usedOther = usedInOtherPhysical.byPrintingId.get(card.id) || 0;
      if (exactOwned - usedOther <= 0) {
        const deckList = (otherDeckNamesByPrinting.get(card.id) || []).join(', ');
        showToast(
          `All ${exactOwned} owned copy(ies) of "${card.name}" (${card.setCode} #${card.collectorNumber}) are already in ${deckList || 'another physical deck'}.`
        );
        return;
      }
    }

    if (existing && !asCommander) {
      // Remove the 1-of from deck
      const nextCards = activeDeck.cards.filter(
        (c) => !(c.card.id === existing.card.id && !c.isMaybeboard)
      );
      await onUpdateDeck(activeDeck.id, { cards: nextCards });
      showToast(`Removed ${card.name} from ${activeDeck.name}`);
      return;
    }

    let nextCards = [...activeDeck.cards];
    if (existing && asCommander) {
      nextCards = nextCards.map((c) =>
        c.card.id === existing.card.id && !c.isMaybeboard
          ? { ...c, card, quantity: 1, isCommander: true, category: 'Commander' }
          : c
      );
    } else {
      const autoCmdr = asCommander || (deckStats?.commanderCount === 0 && canBeCommander(card));
      nextCards.push({
        card,
        quantity: 1,
        category: autoCmdr ? 'Commander' : getPrimaryCardType(card.typeLine),
        isCommander: autoCmdr,
        isMaybeboard: false,
      });
    }

    const coverArt =
      nextCards.find((c) => c.isCommander)?.card.artCrop ||
      activeDeck.coverArt ||
      card.artCrop ||
      card.imageNormal;
    await onUpdateDeck(activeDeck.id, { cards: nextCards, coverArt });
    showToast(`Added ${card.name} to ${activeDeck.name}`);
  };

  /** Add a card from Combos or What-If Optimizer without accidentally toggling off an already-present card. */
  const handleAddSuggestedCardToDeck = async (card: CardData) => {
    if (!activeDeck) return;
    if (findDeckEntryByCardName(card)) {
      showToast(`${card.name} is already in ${activeDeck.name}`);
      return;
    }
    let resolvedCard = card;
    if (!isFreeBuild) {
      const own = getIndexedOwnershipSummary(card, collectionIndex);
      if (own.exactTotal <= 0 && own.ownedPrintings.length > 0) {
        const freePrinting = own.ownedPrintings.find((p) => {
          const owned = (p.quantity || 0) + (p.foilQuantity || 0);
          const used = usedInOtherPhysical.byPrintingId.get(p.card.id) || 0;
          return owned - used > 0;
        });
        resolvedCard = (freePrinting || own.ownedPrintings[0]).card;
      }
    }
    await toggleSingletonInDeck(resolvedCard, false);
  };

  const setBasicLandQtyInDeck = async (card: CardData, nextQty: number) => {
    if (!activeDeck) return;
    const exactOwned = getExactOwnedCount(card.id, collection);
    const usedOther = usedInOtherPhysical.byPrintingId.get(card.id) || 0;
    const maxAllowed = isFreeBuild ? 99 : Math.max(0, exactOwned - usedOther);
    const clamped = Math.max(0, Math.min(maxAllowed, Math.floor(nextQty)));

    if (!isFreeBuild && nextQty > maxAllowed) {
      const deckList = (otherDeckNamesByPrinting.get(card.id) || []).join(', ');
      showToast(
        usedOther > 0
          ? `Only ${maxAllowed} free copy(ies) of ${card.name} (${card.setCode} #${card.collectorNumber}) left (${exactOwned} owned, ${usedOther} in ${deckList || 'other decks'}).`
          : `You own ${exactOwned} copy(ies) of ${card.name} (${card.setCode} #${card.collectorNumber}).`
      );
    }

    const nextCards = [...activeDeck.cards];
    const idx = nextCards.findIndex((c) => c.card.id === card.id && !c.isMaybeboard);
    if (idx !== -1) {
      if (clamped <= 0) nextCards.splice(idx, 1);
      else nextCards[idx] = { ...nextCards[idx], quantity: clamped };
    } else if (clamped > 0) {
      nextCards.push({
        card,
        quantity: clamped,
        category: getPrimaryCardType(card.typeLine),
        isCommander: false,
        isMaybeboard: false,
      });
    }
    await onUpdateDeck(activeDeck.id, { cards: nextCards });
  };

  const removeDeckEntry = async (entry: DeckCardEntry) => {
    if (!activeDeck) return;
    const nextCards = activeDeck.cards.filter(
      (c) => !(c.card.id === entry.card.id && Boolean(c.isMaybeboard) === Boolean(entry.isMaybeboard))
    );
    await onUpdateDeck(activeDeck.id, { cards: nextCards });
    showToast(`Removed ${entry.card.name}`);
  };

  const toggleCommanderStatus = async (entry: DeckCardEntry) => {
    if (!activeDeck) return;
    const nextCards = activeDeck.cards.map((c) => {
      if (c.card.id === entry.card.id && Boolean(c.isMaybeboard) === Boolean(entry.isMaybeboard)) {
        const nextCmdr = !c.isCommander;
        return {
          ...c,
          isCommander: nextCmdr,
          isMaybeboard: nextCmdr ? false : c.isMaybeboard,
          category: nextCmdr ? 'Commander' : getPrimaryCardType(c.card.typeLine),
        };
      }
      return c;
    });
    const cmdrArt = nextCards.find((c) => c.isCommander)?.card.artCrop || activeDeck.coverArt;
    await onUpdateDeck(activeDeck.id, { cards: nextCards, coverArt: cmdrArt });
  };

  const swapDeckCardPrinting = async (oldEntry: DeckCardEntry, newCard: CardData) => {
    if (!activeDeck || oldEntry.card.id === newCard.id) return;
    if (!isFreeBuild && getExactOwnedCount(newCard.id, collection) <= 0) {
      showToast(`Own ${newCard.setCode} #${newCard.collectorNumber} in your Collection first to use it in a real deck.`);
      return;
    }

    const isMb = Boolean(oldEntry.isMaybeboard);
    const existingTargetIdx = activeDeck.cards.findIndex(
      (c) => c.card.id === newCard.id && Boolean(c.isMaybeboard) === isMb
    );

    let nextCards: DeckCardEntry[];
    if (existingTargetIdx !== -1) {
      nextCards = activeDeck.cards
        .map((c, idx) =>
          idx === existingTargetIdx ? { ...c, quantity: c.quantity + oldEntry.quantity } : c
        )
        .filter((c) => !(c.card.id === oldEntry.card.id && Boolean(c.isMaybeboard) === isMb));
    } else {
      nextCards = activeDeck.cards.map((c) =>
        c.card.id === oldEntry.card.id && Boolean(c.isMaybeboard) === isMb
          ? { ...c, card: newCard }
          : c
      );
    }

    const coverArt = oldEntry.isCommander ? newCard.artCrop || newCard.imageNormal : activeDeck.coverArt;
    await onUpdateDeck(activeDeck.id, { cards: nextCards, coverArt });
    showToast(`Switched ${newCard.name} to ${newCard.setCode} #${newCard.collectorNumber}`);
  };

  const handleSaveDeckTokens = async (nextTokens: DeckTokenEntry[]) => {
    if (!activeDeck) return;
    await onUpdateDeck(activeDeck.id, { tokens: nextTokens });
    const total = nextTokens.reduce((s, t) => s + t.quantity, 0);
    showToast(
      total > 0
        ? `Saved ${total} token${total === 1 ? '' : 's'} (${nextTokens.length} type${nextTokens.length === 1 ? '' : 's'}) to "${activeDeck.name}"`
        : `Cleared tokens from "${activeDeck.name}"`
    );
  };

  const handleAdjustDeckTokenQty = async (tokenCardId: string, delta: number) => {
    if (!activeDeck) return;
    const current = activeDeck.tokens || [];
    const nextTokens = current
      .map((t) =>
        t.card.id === tokenCardId
          ? { ...t, quantity: Math.max(0, Math.min(99, t.quantity + delta)) }
          : t
      )
      .filter((t) => t.quantity > 0);
    await onUpdateDeck(activeDeck.id, { tokens: nextTokens });
  };

  const handleRemoveDeckToken = async (tokenCardId: string) => {
    if (!activeDeck) return;
    const nextTokens = (activeDeck.tokens || []).filter((t) => t.card.id !== tokenCardId);
    await onUpdateDeck(activeDeck.id, { tokens: nextTokens });
  };

  const handleSwapDeckTokenPrinting = async (oldTokenCardId: string, newCard: CardData) => {
    if (!activeDeck) return;
    const nextTokens = (activeDeck.tokens || []).map((t) =>
      t.card.id === oldTokenCardId ? { ...t, card: newCard } : t
    );
    await onUpdateDeck(activeDeck.id, { tokens: nextTokens });
    showToast(`Switched ${newCard.name} token to ${newCard.setCode} #${newCard.collectorNumber}`);
  };

  const handleChangeDeckKind = async (nextKind: DeckKind) => {
    if (!activeDeck || !deckStats || nextKind === activeDeckKind) return;
    if (nextKind === 'collection') {
      // Open the smart Promote-to-Physical modal so unowned/already-signed-out cards move cleanly to Maybeboard
      setPromoteModalOpen(true);
      return;
    }
    if (nextKind === 'whatif') {
      await onUpdateDeck(activeDeck.id, { kind: 'whatif' });
      showToast(`Moved "${activeDeck.name}" to What-If Decks`);
    } else if (nextKind === 'sandbox') {
      await onUpdateDeck(activeDeck.id, {
        kind: 'sandbox',
        derivedFromDeckId: '',
        derivedFromDeckName: '',
      });
      showToast(`Moved "${activeDeck.name}" to Sandbox Decks`);
    } else {
      await onUpdateDeck(activeDeck.id, { kind: 'friend' });
      showToast(`Moved "${activeDeck.name}" to Friends' Decks`);
    }
  };

  const handleConfirmPromoteToPhysical = async (
    plan: PromoteToPhysicalPlan,
    options: { addNotOwnedToWantList: boolean }
  ) => {
    if (!activeDeck) return;
    await onUpdateDeck(activeDeck.id, {
      kind: 'collection',
      cards: plan.nextCards,
      derivedFromDeckId: '',
      derivedFromDeckName: '',
    });
    setGalleryTab('collection');
    setShowMaybeboard(false);

    let wantAdded = 0;
    if (options.addNotOwnedToWantList && plan.notOwnedItems.length > 0) {
      wantAdded = await onSendMissingToWantList(
        activeDeck,
        plan.notOwnedItems.map((item) => ({
          entry: {
            card: item.card,
            quantity: item.quantity,
            category: item.isCommander ? 'Commander' : getPrimaryCardType(item.card.typeLine),
            isCommander: Boolean(item.isCommander),
          },
          needed: item.quantity,
        }))
      );
    }

    const parts = [`signed out ${plan.signedOutCount} owned`];
    if (plan.movedToMaybeboardCount > 0) {
      parts.push(`${plan.movedToMaybeboardCount} parked in Maybeboard`);
    }
    if (wantAdded > 0) {
      parts.push(`${wantAdded} sent to Want List`);
    }
    showToast(`Promoted "${activeDeck.name}" to Physical Deck (${parts.join(', ')})!`);
  };

  const handlePullOwnedFromMaybeboard = async (onlyEntry?: DeckCardEntry) => {
    if (!activeDeck) return;
    if (isFreeBuild && onlyEntry) {
      // Free-build decks can move maybeboard cards straight to mainboard without collection checks
      const nextCards = activeDeck.cards.map((c) =>
        c.card.id === onlyEntry.card.id && Boolean(c.isMaybeboard) === Boolean(onlyEntry.isMaybeboard)
          ? { ...c, isMaybeboard: false }
          : c
      );
      await onUpdateDeck(activeDeck.id, { cards: nextCards });
      showToast(`Moved ${onlyEntry.card.name} to Mainboard`);
      return;
    }

    const result = planPullOwnedFromMaybeboard(activeDeck, collection, decks, onlyEntry || null);
    if (result.movedCount <= 0) {
      showToast(
        onlyEntry
          ? `No free owned copy of "${onlyEntry.card.name}" in your Collection yet.`
          : 'No Maybeboard cards have free owned copies in your Collection yet.'
      );
      return;
    }
    await onUpdateDeck(activeDeck.id, { cards: result.nextCards });
    if (result.stillWaitingCount === 0) {
      setShowMaybeboard(false);
    }
    showToast(
      onlyEntry
        ? `Signed out ${result.movedCount}× ${onlyEntry.card.name} into Mainboard!`
        : `Signed out ${result.movedCount} owned card(s) from Maybeboard into Mainboard!`
    );
  };

  const handleCreateDeckFromGallery = async (name: string, kind: DeckKind, ownerName?: string) => {
    const created = await onCreateDeck(name, kind, ownerName);
    setGalleryTab(kind);
    onSelectDeck(created.id);
    setPickerOpen(true);
  };

  // Keep all hooks strictly above any early return so navigating back to the gallery never breaks Rules of Hooks
  const commanders = useMemo(
    () => (activeDeck ? activeDeck.cards.filter((c) => c.isCommander && !c.isMaybeboard) : []),
    [activeDeck]
  );

  const visibleDeckCards = useMemo(() => {
    if (!activeDeck) return [];
    return activeDeck.cards.filter((entry) => {
      if (showMaybeboard) {
        if (!entry.isMaybeboard) return false;
      } else {
        if (entry.isCommander || entry.isMaybeboard) return false;
      }
      if (ownershipFilter !== 'all') {
        const own = getIndexedOwnershipSummary(entry.card, collectionIndex);
        const isOwned = own.anyPrintingTotal >= entry.quantity;
        if (ownershipFilter === 'owned' && !isOwned) return false;
        if (ownershipFilter === 'missing' && isOwned) return false;
      }
      return true;
    });
  }, [activeDeck, showMaybeboard, ownershipFilter, collectionIndex]);

  const maybeboardReadyPlan = useMemo(() => {
    if (!activeDeck || !isPhysical || !deckStats || deckStats.maybeboardCount <= 0) return null;
    return planPullOwnedFromMaybeboard(activeDeck, collection, decks, null);
  }, [activeDeck, isPhysical, deckStats, collection, decks]);

  const typeGroups = useMemo(() => {
    const map = new Map<string, DeckCardEntry[]>();
    for (const e of visibleDeckCards) {
      const t = getPrimaryCardType(e.card.typeLine);
      if (!map.has(t)) map.set(t, []);
      map.get(t)!.push(e);
    }
    return TYPE_ORDER.filter((t) => map.has(t)).map((t) => ({
      type: t,
      entries: map.get(t)!.sort(
        (a, b) =>
          (a.card.cmc || 0) - (b.card.cmc || 0) ||
          (a.card.name || '').localeCompare(b.card.name || '') ||
          (a.card.setCode || '').localeCompare(b.card.setCode || '') ||
          (a.card.collectorNumber || '').localeCompare(b.card.collectorNumber || '')
      ),
    }));
  }, [visibleDeckCards]);

  const offColorIdSet = useMemo(
    () => new Set((deckStats?.offColorCards || []).map((x) => x.card.id)),
    [deckStats]
  );

  // What-If derivation relationships (Physical Deck <-> Playground What-If copies)
  const sourcePhysicalDeck = useMemo(
    () =>
      activeDeck?.derivedFromDeckId
        ? decks.find((d) => d.id === activeDeck.derivedFromDeckId) || null
        : null,
    [decks, activeDeck?.derivedFromDeckId]
  );

  const derivedWhatIfDecks = useMemo(
    () =>
      activeDeck && isPhysical
        ? decks.filter(
            (d) => getDeckKind(d) === 'whatif' && d.derivedFromDeckId === activeDeck.id
          )
        : [],
    [decks, activeDeck, isPhysical]
  );

  const physicalDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'collection'),
    [decks]
  );

  const handleApplyWhatIfToPhysical = async (
    targetDeck: CommanderDeck,
    nextCards: DeckCardEntry[],
    summary: { addedCount: number; removedCount: number; openPhysical: boolean }
  ) => {
    await onUpdateDeck(targetDeck.id, { cards: nextCards });
    const parts: string[] = [];
    if (summary.addedCount > 0) parts.push(`+${summary.addedCount} in`);
    if (summary.removedCount > 0) parts.push(`-${summary.removedCount} out`);
    showToast(`Updated "${targetDeck.name}" (${parts.join(', ')})`);
    if (summary.openPhysical) {
      onSelectDeck(targetDeck.id);
    }
  };

  const whatIfDiff = useMemo(() => {
    if (!activeDeck || !sourcePhysicalDeck) return null;
    const countByName = (cards: DeckCardEntry[]) => {
      const map = new Map<string, { name: string; count: number }>();
      for (const e of cards) {
        if (e.isMaybeboard) continue;
        const key = (e.card.name || '').toLowerCase();
        const prev = map.get(key);
        map.set(key, { name: e.card.name, count: (prev?.count || 0) + e.quantity });
      }
      return map;
    };
    const baseMap = countByName(sourcePhysicalDeck.cards);
    const currMap = countByName(activeDeck.cards);
    const added: { name: string; count: number }[] = [];
    const cut: { name: string; count: number }[] = [];

    for (const [key, curr] of currMap.entries()) {
      const baseQty = baseMap.get(key)?.count || 0;
      if (curr.count > baseQty) {
        added.push({ name: curr.name, count: curr.count - baseQty });
      }
    }
    for (const [key, base] of baseMap.entries()) {
      const currQty = currMap.get(key)?.count || 0;
      if (base.count > currQty) {
        cut.push({ name: base.name, count: base.count - currQty });
      }
    }

    added.sort((a, b) => a.name.localeCompare(b.name));
    cut.sort((a, b) => a.name.localeCompare(b.name));
    return {
      added,
      cut,
      addedTotal: added.reduce((s, x) => s + x.count, 0),
      cutTotal: cut.reduce((s, x) => s + x.count, 0),
    };
  }, [activeDeck, sourcePhysicalDeck]);

  const handleInspectEntry = useCallback(
    (entry: DeckCardEntry) => {
      onInspectDeckCard(entry.card, 'details', (newCard) => swapDeckCardPrinting(entry, newCard));
    },
    [onInspectDeckCard, activeDeck, isFreeBuild, collection]
  );

  // ========================
  // DECK BOX GALLERY VIEW (PHYSICAL COMMANDER DECKS vs PLAYGROUND DECKS)
  // ========================
  if (!activeDeck || !deckStats) {
    return (
      <>
        <DeckGallery
          decks={decks}
          collection={collection}
          cardMeta={cardMeta}
          galleryTab={galleryTab}
          onChangeGalleryTab={setGalleryTab}
          onSelectDeck={onSelectDeck}
          onCreateDeck={handleCreateDeckFromGallery}
          onCreateWhatIfDeck={async (sourceDeck) => {
            await onCreateWhatIfDeck(sourceDeck);
            setGalleryTab('whatif');
          }}
          onDeleteDeck={onDeleteDeck}
          onOpenArchidektImport={onOpenArchidektImport}
          onOpenBulkInsertDeck={onOpenBulkInsertDeck}
          onOpenDeckbuilder={onOpenDeckbuilder}
          onOpenSynergyBuilder={() => setSynergyBuilderOpen(true)}
          onOpenPreconDeconstruct={() =>
            setPreconDeconstructState({ open: true, initialDeck: null })
          }
          onOpenScanPhysicalDeck={() => onOpenScanPhysicalDeck?.(null)}
          onOpenBattleArena={(deck) => onOpenBattleArena?.(deck || null)}
        />
        {synergyBuilderOpen && (
          <Suspense fallback={null}>
            <CollectionDeckBuilderModal
              open={synergyBuilderOpen}
              collection={collection}
              decks={decks}
              cardMeta={cardMeta}
              onClose={() => setSynergyBuilderOpen(false)}
              onInspectCard={(card) => onInspectCard(card, 'details')}
              onSaveWhatIfDeck={async (payload) => {
                await onSaveBuiltWhatIfDeck(payload);
                setGalleryTab('sandbox');
              }}
            />
          </Suspense>
        )}
        {preconDeconstructState.open && (
          <Suspense fallback={null}>
            <PreconDeconstructModal
              open={preconDeconstructState.open}
              collection={collection}
              decks={decks}
              cardMeta={cardMeta}
              initialWhatIfDeck={preconDeconstructState.initialDeck}
              onClose={() => setPreconDeconstructState({ open: false, initialDeck: null })}
              onInspectCard={(card) => onInspectCard(card, 'details')}
              onSaveWhatIfDeck={async (payload) => {
                await onSavePreconDeconstructDeck(payload);
                setGalleryTab('sandbox');
              }}
              onFinalizedVault={(nextVault, summaryText, deletedDeckId) => {
                onFinalizedPreconVault(nextVault, summaryText, deletedDeckId);
              }}
            />
          </Suspense>
        )}
      </>
    );
  }

  // ========================
  // ACTIVE GRAPHICAL COMMANDER DECK EDITOR
  // ========================
  return (
    <div className="space-y-4">
      {actionToast && (
        <div className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 max-w-md z-50 arena-panel-gold px-4 py-2.5 text-sm font-semibold text-[#2a1c0d] flex items-center gap-2 shadow-2xl">
          <CheckCircle2 className="w-4 h-4 text-[#2f6e3a]" />
          {actionToast}
        </div>
      )}

      {/* Top Deck Command Bar */}
      <div className="arena-panel-gold p-4 space-y-3">
        {activeDeck.preconDeconstruct && (
          <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a]/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0 text-xs text-[#1e4d26]">
              <Gift className="w-4 h-4 text-[#2f6e3a] shrink-0" />
              <div className="min-w-0">
                <span className="font-arena font-bold uppercase tracking-wider mr-1.5">
                  PRECON GIVEAWAY PLAN:
                </span>
                <span className="font-semibold">{activeDeck.preconDeconstruct.preconName}</span>
                <span className="ml-2 text-[#2f6e3a]">
                  (Keeping {activeDeck.preconDeconstruct.keptCards.reduce((s, c) => s + c.quantity, 0)} •{' '}
                  {activeDeck.preconDeconstruct.collectionReplacements.reduce((s, c) => s + c.quantity, 0)} collection replacements)
                </span>
                {activeDeck.preconDeconstruct.finalizedAt && (
                  <span className="ml-2 px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a] text-white text-[10px] font-arena font-bold">
                    FINALIZED ✓
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      formatGiveawayDecklistText(activeDeck.name, activeDeck.cards)
                    );
                    showToast('Copied 100-card Giveaway Decklist to clipboard!');
                  } catch {
                    showToast('Could not access clipboard.');
                  }
                }}
                className="arena-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                COPY GIFT LIST
              </button>
              <button
                type="button"
                onClick={() =>
                  setPreconDeconstructState({ open: true, initialDeck: activeDeck })
                }
                className="arena-btn-primary px-3 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <Gift className="w-3 h-3" />
                {activeDeck.preconDeconstruct.finalizedAt
                  ? 'VIEW DECONSTRUCT PLAN'
                  : 'REOPEN / FINALIZE GIVEAWAY'}
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => {
                setGalleryTab(activeDeckKind);
                onSelectDeck(null);
              }}
              className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {isFriend
                ? "FRIENDS' DECKS"
                : isWhatIf
                  ? 'WHAT-IF DECKS'
                  : isSandbox
                    ? 'SANDBOX DECKS'
                    : 'PHYSICAL DECKS'}
            </button>

            <ColorIdentityPips colors={deckStats.colorIdentity} size="md" />

            {editingTitle ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (titleDraft.trim()) {
                    await onUpdateDeck(activeDeck.id, { name: titleDraft.trim() });
                  }
                  setEditingTitle(false);
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={async () => {
                    if (titleDraft.trim() && titleDraft !== activeDeck.name) {
                      await onUpdateDeck(activeDeck.id, { name: titleDraft.trim() });
                    }
                    setEditingTitle(false);
                  }}
                  className="parch-input px-2.5 py-1 font-arena text-lg font-bold"
                />
              </form>
            ) : (
              <h1
                onClick={() => setEditingTitle(true)}
                title="Click to rename deck"
                className="font-arena text-xl sm:text-2xl font-black text-[#2a1606] truncate cursor-pointer hover:text-[#7a5414]"
              >
                {activeDeck.name}
              </h1>
            )}

            {isFriend && editingOwner ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await onUpdateDeck(activeDeck.id, { ownerName: ownerDraft.trim() || undefined });
                  setEditingOwner(false);
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={ownerDraft}
                  onChange={(e) => setOwnerDraft(e.target.value)}
                  onBlur={async () => {
                    const clean = ownerDraft.trim();
                    if (clean !== (activeDeck.ownerName || '')) {
                      await onUpdateDeck(activeDeck.id, { ownerName: clean || undefined });
                    }
                    setEditingOwner(false);
                  }}
                  placeholder="Friend's name..."
                  className="parch-input px-2 py-0.5 text-xs font-semibold w-32"
                />
              </form>
            ) : (
              <span
                onClick={isFriend ? () => setEditingOwner(true) : undefined}
                title={isFriend ? "Click to set or edit friend's name" : undefined}
                className={`px-2.5 py-0.5 rounded-[2px] text-[10px] font-arena font-bold uppercase tracking-wider shrink-0 flex items-center gap-1 border ${
                  isFriend
                    ? 'bg-[#5a2d82] text-[#f7f0ff] border-[#3a1959] cursor-pointer hover:bg-[#703ba0]'
                    : isWhatIf
                      ? 'bg-[#2b5276] text-[#f3f7fc] border-[#1d3c5c]'
                      : isSandbox
                        ? 'bg-[#1b6355] text-[#ecfffb] border-[#104238]'
                        : 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                }`}
              >
                {isFriend ? (
                  <Users className="w-3 h-3" />
                ) : isWhatIf ? (
                  <GitBranch className="w-3 h-3" />
                ) : isSandbox ? (
                  <FlaskConical className="w-3 h-3" />
                ) : (
                  <Layers className="w-3 h-3" />
                )}
                {isFriend
                  ? activeDeck.ownerName
                    ? `Friend · ${activeDeck.ownerName}`
                    : "Friend's Deck"
                  : isWhatIf
                    ? 'What-If Deck'
                    : isSandbox
                      ? 'Sandbox Deck'
                      : 'Physical Deck'}
              </span>
            )}

            {activeDeck.sourceUrl && (
              <a
                href={activeDeck.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-[2px] bg-[#dce8f5] border border-[#2b5276] text-xs font-semibold text-[#1d3c5c] hover:underline shrink-0"
              >
                Archidekt <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 1. Primary: Add Cards */}
            <button
              onClick={() => setPickerOpen((v) => !v)}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {pickerOpen ? 'Hide Picker' : 'Add Cards'}
            </button>

            {/* 2. Upgrades (Collection Upgrades on Physical Decks / Optimizer on What-If & Friends' Decks) */}
            {activeDeck.cards.length > 0 && (
              <button
                onClick={() =>
                  isFreeBuild ? setOptimizerModalOpen(true) : setCollectionUpgradesOpen(true)
                }
                title={
                  isFreeBuild
                    ? 'Audit deck balance and find Commander upgrades'
                    : 'Find upgrades for this Physical Deck using cards you already own in your Collection'
                }
                className="arena-btn-cyan px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                {isFreeBuild ? (
                  <Wand2 className="w-3.5 h-3.5" />
                ) : (
                  <TrendingUp className="w-3.5 h-3.5" />
                )}
                {isFreeBuild ? 'Optimize' : 'Collection Upgrades'}
              </button>
            )}

            {/* 2b. Simulate 100-Battle Power Gauntlet (all deck types) */}
            {activeDeck.cards.length >= 15 && (
              <button
                onClick={() => setGauntletModalOpen(true)}
                title="Simulate 100 headless battles against 20 standardized Commander strategies to measure statistical power level"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <BarChart3 className="w-3.5 h-3.5 text-[#f3dc8f]" />
                <span>Simulate</span>
                {activeDeck.gauntletReport && (
                  <span className="px-1.5 py-0.25 rounded-[2px] bg-[#2a1606]/70 border border-[#c9a24a]/70 text-[10px] font-mono-num font-bold text-[#f3dc8f]">
                    Pwr {activeDeck.gauntletReport.powerScore}
                  </span>
                )}
              </button>
            )}

            {/* 3. What-If Copy (Physical) / Apply to Physical (What-If) / Promote to Physical (Sandbox) / Battle Arena (Friend) */}
            {isPhysical ? (
              <button
                onClick={async () => {
                  await onCreateWhatIfDeck(activeDeck);
                  setGalleryTab('whatif');
                }}
                title="Make a What-If copy to test changes safely without editing your paper deck"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5 text-[#f3dc8f]" />
                What-If Copy
              </button>
            ) : isSandbox ? (
              <button
                onClick={() => setPromoteModalOpen(true)}
                title="Promote to Physical Deck — signs out owned cards & moves missing cards to Maybeboard"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Swords className="w-3.5 h-3.5 text-[#f3dc8f]" />
                Promote to Physical
              </button>
            ) : isFriend && activeDeck.cards.length > 0 && onOpenBattleArena ? (
              <button
                onClick={() => onOpenBattleArena(activeDeck)}
                title="Playtest against this friend's deck in Battle Arena"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Swords className="w-3.5 h-3.5 text-[#d5b4ff]" />
                Battle Arena
              </button>
            ) : isWhatIf && physicalDecks.length > 0 ? (
              <button
                onClick={() =>
                  setApplyWhatIfState({
                    whatIfDeck: activeDeck,
                    defaultTargetDeckId: sourcePhysicalDeck?.id || null,
                  })
                }
                title="Apply owned changes from this What-If deck into a Physical Deck"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <GitBranch className="w-3.5 h-3.5 text-[#f3dc8f]" />
                Apply to Physical
              </button>
            ) : null}

            {/* 4. Clean Organized More Menu */}
            <div className="relative" ref={deckMenuRef}>
              <button
                type="button"
                onClick={() => setDeckMenuOpen((v) => !v)}
                aria-expanded={deckMenuOpen}
                aria-haspopup="menu"
                className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <span>More</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-[#f3dc8f] transition-transform ${deckMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {deckMenuOpen && (
                <>
                  <div
                    className="sm:hidden fixed inset-0 bg-black/55 z-40"
                    onClick={() => setDeckMenuOpen(false)}
                  />
                  <div
                    role="menu"
                    className="fixed inset-x-3 bottom-20 max-h-[75dvh] overflow-y-auto sm:inset-auto sm:absolute sm:right-0 sm:mt-1.5 sm:w-72 sm:max-h-[78vh] rounded-[3px] border border-[#5c4318] bg-[#fbf3dc] shadow-2xl z-50 p-2 sm:p-1.5 space-y-0.5 text-left"
                  >
                    <div className="sm:hidden flex items-center justify-between px-2 pb-1.5 mb-1 border-b border-[#a9874f]/60">
                      <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                        Deck Tools
                      </span>
                      <button
                        type="button"
                        onClick={() => setDeckMenuOpen(false)}
                        className="p-1 text-[#5a4325] hover:text-[#2a1606] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {activeDeck.cards.length >= 15 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setGauntletModalOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <BarChart3 className="w-4 h-4 text-[#1f5c3a] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Power Gauntlet (100 Battles)
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Headless statistical benchmark vs 20 standard archetypes
                          </div>
                        </div>
                      </button>
                    )}

                    {activeDeck.cards.length > 0 && onOpenBattleArena && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          onOpenBattleArena(activeDeck);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Swords className="w-4 h-4 text-[#9e2a1e] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Play in Battle Arena
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Test this deck virtually against AI or a friend
                          </div>
                        </div>
                      </button>
                    )}

                    {activeDeck.cards.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setCombosModalOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Zap className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            {combosLoading
                              ? 'Checking Combos...'
                              : comboAnalysis.allIncluded.length > 0
                                ? `Deck Combos (${comboAnalysis.allIncluded.length} found)`
                                : comboAnalysis.almostIncluded.length > 0
                                  ? `Deck Combos (${comboAnalysis.almostIncluded.length} near)`
                                  : 'Check Deck Combos'}
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            View included &amp; 1-card-away Commander combos
                          </div>
                        </div>
                      </button>
                    )}

                    {activeDeck.cards.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setTokensModalOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Sparkles className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            {(activeDeck.tokens || []).length > 0
                              ? `Manage Tokens (${(activeDeck.tokens || []).reduce((s, t) => s + t.quantity, 0)})`
                              : 'Find Deck Tokens'}
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Tokens &amp; emblems created by cards in this deck
                          </div>
                        </div>
                      </button>
                    )}

                    {((activeDeck.sourceUrl || activeDeck.archidektId) ||
                      (isPhysical && (onOpenScanPhysicalDeck || onOpenDeckValidator))) && (
                      <div className="arena-divider my-1" />
                    )}

                    {(activeDeck.sourceUrl || activeDeck.archidektId) && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setArchidektSyncOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dce8f5] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <RefreshCw className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#1d3c5c]">
                            Sync From Archidekt
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Pull latest edits &amp; review diff before saving
                          </div>
                        </div>
                      </button>
                    )}

                    {isPhysical && onOpenScanPhysicalDeck && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          onOpenScanPhysicalDeck(activeDeck);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Camera className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Scan Cards Into Deck
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Use your camera to add paper cards here
                          </div>
                        </div>
                      </button>
                    )}

                    {isPhysical && activeDeck.cards.length > 0 && onOpenDeckValidator && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          onOpenDeckValidator(activeDeck);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Verify Deck With Camera
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Check physical cards against this decklist
                          </div>
                        </div>
                      </button>
                    )}

                    <div className="arena-divider my-1" />

                    {(isPhysical || isFriend) && activeDeck.cards.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setPrintStatsCardOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Printer className="w-4 h-4 text-[#4a2c0c] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Print Stats Card (2.5&quot; × 3.5&quot;)
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Sleeve-sized Bracket, Curve, Mana &amp; Salt card
                          </div>
                        </div>
                      </button>
                    )}

                    {isFreeBuild && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setUpdateDecklistOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dce8f5] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <FileText className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#1d3c5c]">
                            Update From Decklist
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Paste or edit a text decklist to change cards
                          </div>
                        </div>
                      </button>
                    )}

                    {activeDeck.cards.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setVisualExportOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <ImageIcon className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Export Full Deck Image &amp; Paper Sheet
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Scrollable all-cards PNG/JPEG or printable paper sheet
                          </div>
                        </div>
                      </button>
                    )}

                    {activeDeck.cards.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          setArchidektExportOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Upload className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Export Decklist
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Copy an Archidekt-ready text list
                          </div>
                        </div>
                      </button>
                    )}

                    {/* Change Deck Classification (Physical / What-If / Sandbox / Friends' Decks) */}
                    {!isPhysical && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          void handleChangeDeckKind('collection');
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <ArrowRightLeft className="w-4 h-4 text-[#8a6518] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Promote to Physical Deck
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Sign out owned cards &amp; park missing in Maybeboard
                          </div>
                        </div>
                      </button>
                    )}

                    {!isWhatIf && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          void handleChangeDeckKind('whatif');
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dce8f5] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <GitBranch className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#1d3c5c]">
                            Move to What-If Decks
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Upgrade branch for testing physical deck changes
                          </div>
                        </div>
                      </button>
                    )}

                    {!isSandbox && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          void handleChangeDeckKind('sandbox');
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#d8f5ee] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <FlaskConical className="w-4 h-4 text-[#1b6355] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#12453b]">
                            Move to Sandbox Decks
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Screw around freely with any card
                          </div>
                        </div>
                      </button>
                    )}

                    {!isFriend && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDeckMenuOpen(false);
                          void handleChangeDeckKind('friend');
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#efe3ff] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Users className="w-4 h-4 text-[#5a2d82] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#431c66]">
                            Move to Friends&apos; Decks
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Classify as a playgroup / friend&apos;s deck
                          </div>
                        </div>
                      </button>
                    )}

                    {!isFriend && deckStats.missingEntries.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={async () => {
                          setDeckMenuOpen(false);
                          const count = await onSendMissingToWantList(activeDeck, deckStats.missingEntries);
                          showToast(`Added ${count} missing card(s) to "Cards I Want"!`);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#f8d7d0] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Heart className="w-4 h-4 text-[#9e2a1e] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#7a1b12]">
                            Send Missing to Want List ({deckStats.missingCardsCount})
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Add unowned cards from this deck to Want List
                          </div>
                        </div>
                      </button>
                    )}

                    {!isFriend && activeDeck.cards.length > 0 && deckStats.missingCardsCount > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={async () => {
                          setDeckMenuOpen(false);
                          if (
                            window.confirm(
                              `Add all ${deckStats.totalCards} cards in "${activeDeck.name}" to your Collection?`
                            )
                          ) {
                            const added = await onAddDeckToCollection(activeDeck);
                            showToast(`Added ${added} card(s) to your Collection!`);
                          }
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dff2e1] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Layers className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#1d4a25]">
                            Mark All Cards Owned
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Add every card in this deck to your Collection
                          </div>
                        </div>
                      </button>
                    )}

                    {/* Physical Deck Give Away Action (with 2-step confirmation modal) */}
                    {isPhysical && (
                      <>
                        <div className="arena-divider my-1" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setDeckMenuOpen(false);
                            setGiveAwayModalOpen(true);
                          }}
                          className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#f8d7d0] transition-colors flex items-start gap-2.5 cursor-pointer"
                        >
                          <Gift className="w-4 h-4 text-[#9e2a1e] mt-0.5 shrink-0" />
                          <div>
                            <div className="font-arena text-xs font-bold text-[#8f1d14]">
                              Give Away Deck...
                            </div>
                            <div className="text-[11px] text-[#6b2a22]">
                              Deletes deck &amp; removes its cards from Collection
                            </div>
                          </div>
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Physical Deck -> Existing What-If Copies quick strip */}
        {isPhysical && derivedWhatIfDecks.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-[2px] bg-[#dce8f5]/80 border border-[#2b5276]/60 px-3 py-2 text-xs text-[#1d3c5c]">
            <span className="font-arena text-[10px] font-bold uppercase tracking-wider flex items-center gap-1">
              <GitBranch className="w-3.5 h-3.5" />
              WHAT-IF COPIES:
            </span>
            {derivedWhatIfDecks.map((w) => (
              <span key={w.id} className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSelectDeck(w.id)}
                  className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] hover:bg-[#fff8e6] border border-[#2b5276] font-semibold text-[#1d3c5c] cursor-pointer"
                >
                  {w.name}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setApplyWhatIfState({
                      whatIfDeck: w,
                      defaultTargetDeckId: activeDeck.id,
                    })
                  }
                  title={`Choose owned cards from "${w.name}" to apply to "${activeDeck.name}"`}
                  className="px-2 py-0.5 rounded-[2px] bg-[#c9a24a] hover:brightness-105 border border-[#6e5018] font-arena text-[10px] font-bold text-[#2a1606] cursor-pointer"
                >
                  Apply Edits
                </button>
              </span>
            ))}
          </div>
        )}

        {/* What-If Deck -> Live Diff vs Source Physical Deck */}
        {isWhatIf && activeDeck.derivedFromDeckId && (
          <div className="rounded-[2px] bg-[#dce8f5]/85 border border-[#2b5276] px-3 py-2 space-y-2 text-xs text-[#1d3c5c]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <GitBranch className="w-4 h-4 text-[#2b5276] shrink-0" />
                <span>
                  What-If copy of{' '}
                  {sourcePhysicalDeck ? (
                    <button
                      type="button"
                      onClick={() => onSelectDeck(sourcePhysicalDeck.id)}
                      className="font-bold underline hover:text-[#2a1606] cursor-pointer"
                    >
                      {sourcePhysicalDeck.name}
                    </button>
                  ) : (
                    <strong>{activeDeck.derivedFromDeckName || 'Physical Deck'}</strong>
                  )}
                </span>

                {whatIfDiff && (
                  <button
                    type="button"
                    onClick={() => setWhatIfDiffOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#2b5276]/70 font-mono-num font-bold cursor-pointer hover:bg-[#fff8e6]"
                  >
                    <span className="text-[#2f6e3a]">+{whatIfDiff.addedTotal} added</span>
                    <span className="text-[#5a4325]">/</span>
                    <span className="text-[#9e2a1e]">-{whatIfDiff.cutTotal} cut</span>
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${whatIfDiffOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
              </div>

              {sourcePhysicalDeck && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setApplyWhatIfState({
                        whatIfDeck: activeDeck,
                        defaultTargetDeckId: sourcePhysicalDeck.id,
                      })
                    }
                    className="arena-btn-primary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                    title={`Pick which owned cards to take in and which cards to take out of "${sourcePhysicalDeck.name}"`}
                  >
                    <Check className="w-3 h-3" />
                    Apply Edits to Physical
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        window.confirm(
                          `Reset "${activeDeck.name}" back to match your current physical deck "${sourcePhysicalDeck.name}"?`
                        )
                      ) {
                        await onUpdateDeck(activeDeck.id, {
                          cards: sourcePhysicalDeck.cards.map((e) => ({
                            ...e,
                            card: { ...e.card },
                          })),
                        });
                        showToast(`Reset What-If deck to match "${sourcePhysicalDeck.name}"`);
                      }
                    }}
                    className="text-[11px] font-semibold text-[#1d3c5c] hover:text-[#9e2a1e] flex items-center gap-1 cursor-pointer"
                    title="Discard What-If edits and re-copy cards from the physical deck"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset to Physical
                  </button>
                </div>
              )}
            </div>

            {whatIfDiffOpen && whatIfDiff && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1.5 border-t border-[#2b5276]/40">
                <div className="rounded-[2px] bg-[#dcecd8]/75 border border-[#2f6e3a]/60 p-2 space-y-1">
                  <div className="font-arena text-[10px] font-bold uppercase text-[#1e4d26]">
                    ADDED IN WHAT-IF ({whatIfDiff.addedTotal})
                  </div>
                  {whatIfDiff.added.length === 0 ? (
                    <div className="text-[11px] italic text-[#4a3518]">No cards added yet</div>
                  ) : (
                    <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      {whatIfDiff.added.map((a) => (
                        <span
                          key={a.name}
                          className="px-1.5 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#2f6e3a]/50 text-[11px] font-semibold text-[#1e4d26]"
                        >
                          +{a.count} {a.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-[2px] bg-[#f8d7d0]/75 border border-[#9e2a1e]/60 p-2 space-y-1">
                  <div className="font-arena text-[10px] font-bold uppercase text-[#7a1d14]">
                    CUT FROM PHYSICAL ({whatIfDiff.cutTotal})
                  </div>
                  {whatIfDiff.cut.length === 0 ? (
                    <div className="text-[11px] italic text-[#4a3518]">No cards cut yet</div>
                  ) : (
                    <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      {whatIfDiff.cut.map((c) => (
                        <span
                          key={c.name}
                          className="px-1.5 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#9e2a1e]/50 text-[11px] font-semibold text-[#7a1d14] line-through"
                        >
                          -{c.count} {c.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {(deckStats.offColorCards.length > 0 || deckStats.duplicateViolations.length > 0) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {deckStats.offColorCards.length > 0 && (
              <div className="px-3 py-1.5 rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e] text-xs font-semibold text-[#6b160e] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#9e2a1e]" />
                {deckStats.offColorCards.length} card(s) outside Commander color identity:{' '}
                {deckStats.offColorCards.slice(0, 3).map((x) => x.card.name).join(', ')}
              </div>
            )}
            {deckStats.duplicateViolations.length > 0 && (
              <div className="px-3 py-1.5 rounded-[2px] bg-[#f7dfb8] border border-[#b57a20] text-xs font-semibold text-[#5c3608] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#8a5a10]" />
                Singleton duplicates: {deckStats.duplicateViolations.map((x) => x.card.name).join(', ')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* CLEAN CARD PICKER DRAWER */}
      {pickerOpen && (
        <div className="arena-panel-gold p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {isFreeBuild ? (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPickerSource('scryfall')}
                  className={`px-3 py-1.5 text-xs cursor-pointer ${
                    pickerSource === 'scryfall' ? 'arena-btn-cyan' : 'arena-btn-secondary'
                  }`}
                >
                  ALL MAGIC CARDS (SCRYFALL)
                </button>
                <button
                  onClick={() => setPickerSource('collection')}
                  className={`px-3 py-1.5 text-xs cursor-pointer ${
                    pickerSource === 'collection' ? 'arena-btn-primary' : 'arena-btn-secondary'
                  }`}
                >
                  MY COLLECTION ({Object.keys(collection).length})
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="w-4 h-4 text-[#7a5428]" />
                <span className="font-arena text-xs font-bold tracking-wider text-[#4a2c0c]">
                  MY COLLECTION ({Object.keys(collection).length} OWNED PRINTINGS)
                </span>
                {onOpenScanPhysicalDeck && (
                  <button
                    type="button"
                    onClick={() => onOpenScanPhysicalDeck(activeDeck)}
                    title="Scan paper cards with your camera straight into this deck (and sync to Collection)"
                    className="arena-btn-cyan px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Scan Cards In
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#2f6e3a] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={pickerOnlyLands}
                  onChange={(e) => setPickerOnlyLands(e.target.checked)}
                  className="accent-[#2f6e3a]"
                />
                Lands Only
              </label>
              {!isFreeBuild && (
                <label
                  className="flex items-center gap-1.5 text-xs font-semibold text-[#6e5018] cursor-pointer select-none"
                  title="Hide cards and land printings whose owned copies are all already in other physical decks"
                >
                  <input
                    type="checkbox"
                    checked={pickerFreeOnly}
                    onChange={(e) => setPickerFreeOnly(e.target.checked)}
                    className="accent-[#6e5018]"
                  />
                  Free Only
                </label>
              )}
              {isFreeBuild && pickerSource === 'scryfall' && (
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#2b5276] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pickerShowAllPrints}
                    onChange={(e) => setPickerShowAllPrints(e.target.checked)}
                    className="accent-[#2b5276]"
                  />
                  Show All Printings
                </label>
              )}
              {deckStats.commanderCount > 0 && (
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#2a1c0d] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pickerRespectIdentity}
                    onChange={(e) => setPickerRespectIdentity(e.target.checked)}
                    className="accent-[#7a5428]"
                  />
                  Commander Colors
                </label>
              )}
              <button
                onClick={() => setPickerOpen(false)}
                className="text-[#5a4325] hover:text-[#2a1c0d] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[220px]">
              <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder={
                  !isFreeBuild || pickerSource === 'collection'
                    ? 'Search your owned cards or lands by name, set, or type...'
                    : 'Search any card name or bottom code (e.g. "EOE M 0255", "Sol Ring", "is:commander")...'
                }
                className="parch-input w-full pl-9 pr-8 py-2 text-[15px]"
              />
              {pickerLoading && (
                <Loader2 className="w-4 h-4 animate-spin text-[#8a6518] absolute right-3 top-1/2 -translate-y-1/2" />
              )}
            </div>

            <div className="flex items-center gap-1 bg-[#e6d5ad] px-2 py-1 rounded-[3px] border border-[#a9874f]">
              {MANA_COLORS.map((m) => {
                const active = pickerColors.includes(m.code);
                return (
                  <button
                    key={m.code}
                    type="button"
                    onClick={() =>
                      setPickerColors((prev) =>
                        prev.includes(m.code) ? prev.filter((x) => x !== m.code) : [...prev, m.code]
                      )
                    }
                    className="w-6 h-6 rounded-full text-[10px] font-arena font-bold flex items-center justify-center cursor-pointer transition-all"
                    style={{
                      backgroundColor: active ? m.bg : '#f6ebd1',
                      color: active ? m.text : '#5a4325',
                      border: `1.5px solid ${active ? '#2a1c0d' : '#a9874f'}`,
                    }}
                  >
                    {m.code === 'C' ? '◇' : m.code}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Picker Grid on Woven Felt */}
          {(!isFreeBuild || pickerSource === 'collection') && collectionPickerEntries.length === 0 ? (
            <div className="py-8 text-center text-sm text-[#5a4325]">
              No cards in your Collection match these filters.{' '}
              {!isFreeBuild && (
                <span>
                  Add cards in the <strong className="text-[#2a1c0d]">Collection</strong> tab first, or move this deck to{' '}
                  <strong className="text-[#2b5276]">What-If Decks</strong> to test cards you don&apos;t own yet.
                </span>
              )}
            </div>
          ) : (
            <div className="felt-table p-3 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5 max-h-[500px] overflow-y-auto pb-3">
              {(!isFreeBuild || pickerSource === 'collection'
                ? collectionPickerEntries.map((e) => e.card)
                : pickerResults
              ).map((c) => {
                const isMulti = allowsMultipleCopies(c);
                const exactOwned = getExactOwnedCount(c.id, collection);
                const usedOther = !isFreeBuild ? usedInOtherPhysical.byPrintingId.get(c.id) || 0 : 0;
                const maxForThisDeck = !isFreeBuild ? Math.max(0, exactOwned - usedOther) : 99;
                const exactInDeck = activeDeck.cards.find((x) => x.card.id === c.id && !x.isMaybeboard);
                const anyNameInDeck = !isMulti ? findDeckEntryByCardName(c) : null;
                const inDeckQty = exactInDeck?.quantity || 0;
                const freeLeft = !isFreeBuild ? Math.max(0, maxForThisDeck - inDeckQty) : 99;
                const isLockedInOtherDeck = !isFreeBuild && maxForThisDeck <= 0 && !anyNameInDeck && inDeckQty <= 0;
                const otherDeckNames = otherDeckNamesByPrinting.get(c.id) || [];

                return (
                  <div
                    key={c.id}
                    className={`group flex flex-col gap-1 ${isLockedInOtherDeck ? 'opacity-55' : ''}`}
                    title={
                      usedOther > 0
                        ? `${c.name} (${c.setCode} #${c.collectorNumber}) — ${exactOwned} owned, ${usedOther} in ${otherDeckNames.join(', ')}`
                        : undefined
                    }
                  >
                    <div
                      onClick={() => {
                        if (isMulti) {
                          setBasicLandQtyInDeck(c, inDeckQty + 1);
                        } else {
                          toggleSingletonInDeck(c, false);
                        }
                      }}
                      className={`mtg-card-frame relative rounded-lg overflow-hidden aspect-[488/680] bg-[#140c06] border ${
                        isLockedInOtherDeck ? 'cursor-not-allowed border-[#7c623d]' : 'cursor-pointer'
                      } ${
                        anyNameInDeck || inDeckQty > 0
                          ? 'border-[#9fe0a8] ring-1 ring-[#9fe0a8]'
                          : isLockedInOtherDeck
                            ? ''
                            : 'border-[#6e5018]'
                      }`}
                    >
                      {c.imageNormal && (
                        <img
                          src={c.imageNormal}
                          alt={c.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      )}

                      {isMulti && inDeckQty > 0 ? (
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#2b5276] text-white border border-[#9cc7ea] text-[10px] font-mono-num font-bold">
                          In Deck ×{inDeckQty}
                        </span>
                      ) : anyNameInDeck ? (
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a] text-white border border-[#9fe0a8] text-[10px] font-bold flex items-center gap-0.5">
                          <Check className="w-2.5 h-2.5" /> In Deck
                        </span>
                      ) : isLockedInOtherDeck ? (
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#5c1e16]/95 text-[#ffe6df] border border-[#d9957d] text-[9px] font-bold">
                          In Other Deck
                        </span>
                      ) : usedOther > 0 ? (
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#4a2c0c]/90 text-[#f3dc8f] border border-[#c9a24a] text-[9px] font-mono-num font-bold">
                          {usedOther} Used
                        </span>
                      ) : null}

                      {isMulti && (
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded-[2px] bg-[#1f130a]/90 text-[#f3dc8f] text-[9px] font-mono-num font-bold border border-[#6e5018]">
                          {c.setCode} #{c.collectorNumber}
                        </span>
                      )}

                      {exactOwned > 0 && (
                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-[2px] bg-[#1f130a]/90 text-[#f3dc8f] text-[9px] font-mono-num font-bold border border-[#c9a24a]">
                          {!isFreeBuild && usedOther > 0 ? `Free ×${freeLeft}` : `Own ×${exactOwned}`}
                        </span>
                      )}

                      {/* Hover Overlay */}
                      <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-1.5 p-2 text-center">
                        {isLockedInOtherDeck ? (
                          <span className="px-2 py-1 rounded-[2px] bg-[#5c1e16] text-[#ffe6df] border border-[#d9957d] text-[10px] font-bold">
                            In {otherDeckNames[0] || 'Other Deck'}
                          </span>
                        ) : isMulti ? (
                          <span className="px-2 py-1 rounded-[2px] bg-[#2b5276] text-white border border-[#9cc7ea] text-[10px] font-bold">
                            {!isFreeBuild && inDeckQty >= maxForThisDeck
                              ? `All ${maxForThisDeck} Free In Deck`
                              : '+1 Copy'}
                          </span>
                        ) : anyNameInDeck ? (
                          <span className="px-2 py-1 rounded-[2px] bg-[#752718] text-white border border-[#d9957d] text-[10px] font-bold">
                            Click to Remove
                          </span>
                        ) : (
                          <span className="plaque-gilt px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider">
                            + Add (1)
                          </span>
                        )}

                        {!isLockedInOtherDeck && canBeCommander(c) && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSingletonInDeck(c, true);
                            }}
                            className="px-2 py-0.5 rounded-[2px] bg-[#3b2413] text-[#f3dc8f] border border-[#c9a24a] text-[9px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Crown className="w-2.5 h-2.5" /> Commander
                          </button>
                        )}
                      </div>
                    </div>

                    {isMulti && (
                      <div className="flex items-center gap-1 bg-[#1f130a] border border-[#6e5018] rounded-[2px] p-0.5">
                        <button
                          onClick={() => setBasicLandQtyInDeck(c, inDeckQty - 1)}
                          disabled={inDeckQty <= 0}
                          className="w-5 h-5 rounded-[2px] bg-[#3b2413] hover:bg-[#5c3a1c] disabled:opacity-30 text-[#f0e4c6] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-2.5 h-2.5" />
                        </button>
                        <span className="flex-1 text-center text-[10px] font-mono-num font-bold text-[#f3dc8f]">
                          {!isFreeBuild ? `${inDeckQty}/${maxForThisDeck}` : inDeckQty}
                        </span>
                        <button
                          onClick={() => setBasicLandQtyInDeck(c, inDeckQty + 1)}
                          disabled={!isFreeBuild && inDeckQty >= maxForThisDeck}
                          className="w-5 h-5 rounded-[2px] bg-[#2b5276] hover:bg-[#3c6f9c] disabled:opacity-30 text-white flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                        {!isFreeBuild && maxForThisDeck > 1 && inDeckQty < maxForThisDeck && (
                          <button
                            onClick={() => setBasicLandQtyInDeck(c, maxForThisDeck)}
                            title={`Put all ${maxForThisDeck} free owned copies in deck`}
                            className="px-1 py-0.5 rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[9px] font-bold text-[#2a1c0d] cursor-pointer"
                          >
                            Max
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ALL DECK STATS AT THE TOP (Legality, Bracket, Salt Score, Types, Mana Curve, Pips, Roles) */}
      <DeckStatsTopBar stats={deckStats} />

      {/* SIMULATED POWER GAUNTLET RESULTS (Persisted directly on the deck) */}
      {activeDeck.gauntletReport && (
        <DeckGauntletCard
          report={activeDeck.gauntletReport}
          deckCards={activeDeck.cards}
          onOpenGauntlet={() => setGauntletModalOpen(true)}
          onClearReport={async () => {
            if (window.confirm('Remove the saved Gauntlet simulation stats from this deck?')) {
              await onUpdateDeck(activeDeck.id, { gauntletReport: null });
              try {
                localStorage.removeItem(`mtg_gauntlet_report_v1:${activeDeck.id}`);
              } catch {
                // ignore
              }
              showToast('Removed saved Gauntlet stats.');
            }
          }}
        />
      )}

      {/* Ownership & Maybeboard Filter Strip */}
      <div className="arena-panel p-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-[#e6d5ad] p-1 rounded-[3px] border border-[#a9874f] text-xs">
          {(['all', 'owned', 'missing'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setOwnershipFilter(mode)}
              className={`px-3 py-1 rounded-[2px] capitalize font-semibold cursor-pointer ${
                ownershipFilter === mode
                  ? 'bg-[#c9a24a] text-[#2a1c0d] font-bold'
                  : 'text-[#4a2c0c] hover:bg-[#f6ebd1]'
              }`}
            >
              {mode === 'all'
                ? `All (${deckStats.totalCards})`
                : mode === 'owned'
                  ? `Owned (${deckStats.ownedCardsCount})`
                  : `Missing (${deckStats.missingCardsCount})`}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {deckStats.maybeboardCount > 0 && (
            <button
              onClick={() => setShowMaybeboard((v) => !v)}
              className={`px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer ${
                showMaybeboard ? 'arena-btn-cyan' : 'arena-btn-secondary'
              }`}
            >
              <span>
                {showMaybeboard
                  ? `Viewing Maybeboard (${deckStats.maybeboardCount})`
                  : `Maybeboard (${deckStats.maybeboardCount})`}
              </span>
              {isPhysical && maybeboardReadyPlan && maybeboardReadyPlan.movedCount > 0 && !showMaybeboard && (
                <span className="px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a] text-white text-[10px] font-bold">
                  {maybeboardReadyPlan.movedCount} ready
                </span>
              )}
            </button>
          )}
          <span className="text-xs italic text-[#5a4325] hidden sm:inline">
            Hover any card to inspect it in the side preview; click to switch printings.
          </span>
        </div>
      </div>

      {/* Physical Deck Maybeboard Sign-Out Check-In Banner */}
      {showMaybeboard && isPhysical && deckStats.maybeboardCount > 0 && (
        <div
          className={`rounded-[3px] px-4 py-3 border flex flex-wrap items-center justify-between gap-3 ${
            maybeboardReadyPlan && maybeboardReadyPlan.movedCount > 0
              ? 'bg-[#e5f3e2] border-[#2f6e3a]/70 text-[#1e4d26]'
              : 'bg-[#fbf3dc] border-[#a9874f] text-[#4a2c0c]'
          }`}
        >
          <div className="text-xs space-y-0.5">
            {maybeboardReadyPlan && maybeboardReadyPlan.movedCount > 0 ? (
              <>
                <div className="font-arena font-bold uppercase tracking-wider flex items-center gap-1.5 text-[#1e4d26]">
                  <CheckCircle2 className="w-4 h-4 text-[#2f6e3a]" />
                  {maybeboardReadyPlan.movedCount} MAYBEBOARD CARD{maybeboardReadyPlan.movedCount === 1 ? '' : 'S'} NOW FREE IN YOUR COLLECTION!
                </div>
                <div>
                  Move them into the Mainboard to sign out your owned copies ({maybeboardReadyPlan.movedNames.slice(0, 4).join(', ')}
                  {maybeboardReadyPlan.movedNames.length > 4 ? ` +${maybeboardReadyPlan.movedNames.length - 4} more` : ''}).
                </div>
              </>
            ) : (
              <>
                <div className="font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                  WAITING ON {deckStats.maybeboardCount} CARD{deckStats.maybeboardCount === 1 ? '' : 'S'} (NOT SIGNED OUT YET)
                </div>
                <div>
                  Your owned Mainboard cards are signed out so you won&apos;t pull them into another deck. Add these cards to your Collection (or free them from other decks) to move them into Mainboard.
                </div>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {maybeboardReadyPlan && maybeboardReadyPlan.movedCount > 0 && (
              <button
                type="button"
                onClick={() => void handlePullOwnedFromMaybeboard()}
                className="arena-btn-primary px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Move {maybeboardReadyPlan.movedCount} Owned to Mainboard
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowMaybeboard(false)}
              className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
            >
              Back to Mainboard
            </button>
          </div>
        </div>
      )}

      {/* FULL GRID WORKSPACE + ALWAYS-VISIBLE, NON-SCROLLING PINNED CARD PREVIEW */}
      <DeckWorkspace
        activeDeck={activeDeck}
        collection={collection}
        hasVisibleCards={visibleDeckCards.length > 0 || (!showMaybeboard && commanders.length > 0)}
        commanders={commanders}
        typeGroups={typeGroups}
        showMaybeboard={showMaybeboard}
        isFreeBuild={isFreeBuild}
        isFriend={isFriend}
        collectionIndex={collectionIndex}
        offColorIdSet={offColorIdSet}
        onInspectEntry={handleInspectEntry}
        onSetBasicLandQty={setBasicLandQtyInDeck}
        onRemoveEntry={removeDeckEntry}
        onToggleCommander={toggleCommanderStatus}
        onMoveFromMaybeboard={handlePullOwnedFromMaybeboard}
        onInspectDeckCard={onInspectDeckCard}
        onSwapPrinting={swapDeckCardPrinting}
      />

      {/* DECK TOKENS SHELF (Separate from 100-card Commander count) */}
      {(activeDeck.tokens || []).length > 0 && (
        <section className="arena-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#8a6518]" />
              <h3 className="font-arena text-sm font-bold uppercase tracking-wider text-[#2a1606]">
                DECK TOKENS (
                {(activeDeck.tokens || []).reduce((s, t) => s + t.quantity, 0)} Total •{' '}
                {(activeDeck.tokens || []).length}{' '}
                {(activeDeck.tokens || []).length === 1 ? 'Type' : 'Types'})
              </h3>
              <span className="text-[11px] italic text-[#5a4325] hidden sm:inline">
                Tracked separately from your 100-card Commander deck
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTokensModalOpen(true)}
              className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#f3dc8f]" />
              Scan / Manage Tokens
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3">
            {(activeDeck.tokens || []).map((tok) => (
              <div
                key={tok.card.id}
                className="parch-inset p-2 flex flex-col gap-1.5 group"
              >
                <div
                  onClick={() =>
                    onInspectDeckCard(tok.card, 'details', (newCard) => {
                      void handleSwapDeckTokenPrinting(tok.card.id, newCard);
                    })
                  }
                  className="relative aspect-[488/680] rounded-[6px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shadow-sm cursor-pointer mtg-card-frame"
                  title={`${tok.card.name} — Made by: ${tok.createdBy.join(', ')}`}
                >
                  {tok.card.imageNormal || tok.card.imageSmall ? (
                    <img
                      src={tok.card.imageNormal || tok.card.imageSmall}
                      alt={tok.card.name}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center p-2 text-center text-xs text-[#f0e4c6]">
                      {tok.card.name}
                    </div>
                  )}
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-[2px] bg-[#2a1606]/90 border border-[#c9a24a] text-[#f6e6bb] font-mono-num text-[11px] font-black shadow">
                    {tok.quantity}x
                  </span>
                </div>

                <div className="min-w-0 space-y-0.5">
                  <div
                    className="font-arena text-xs font-bold text-[#2a1606] truncate"
                    title={tok.card.name}
                  >
                    {tok.card.name}
                  </div>
                  <div
                    className="text-[10px] text-[#5a4325] truncate"
                    title={`Made by: ${tok.createdBy.join(', ')}`}
                  >
                    {tok.createdBy.join(', ')}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-1 pt-1 border-t border-[#a9874f]/40">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleAdjustDeckTokenQty(tok.card.id, -1)}
                      className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] flex items-center justify-center text-[#2a1c0d] cursor-pointer"
                      title="Remove 1 copy"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAdjustDeckTokenQty(tok.card.id, 1)}
                      className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] flex items-center justify-center text-[#2a1c0d] cursor-pointer"
                      title="Add 1 copy"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveDeckToken(tok.card.id)}
                    className="p-1 text-[#7a1d14] hover:bg-[#f8d7d0] rounded-[2px] cursor-pointer"
                    title="Remove token from deck"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {applyWhatIfState && (
        <Suspense fallback={null}>
          <ApplyWhatIfModal
            open={Boolean(applyWhatIfState)}
            whatIfDeck={applyWhatIfState.whatIfDeck}
            physicalDecks={physicalDecks}
            defaultTargetDeckId={applyWhatIfState.defaultTargetDeckId}
            collection={collection}
            allDecks={decks}
            onClose={() => setApplyWhatIfState(null)}
            onApplyToPhysical={handleApplyWhatIfToPhysical}
          />
        </Suspense>
      )}

      {tokensModalOpen && (
        <Suspense fallback={null}>
          <DeckTokensModal
            open={tokensModalOpen}
            deck={activeDeck}
            onClose={() => setTokensModalOpen(false)}
            onSaveTokens={handleSaveDeckTokens}
            onInspectCard={(card) =>
              onInspectDeckCard(card, 'details', () => {
                /* read-only preview from token scanner */
              })
            }
          />
        </Suspense>
      )}

      {archidektExportOpen && (
        <Suspense fallback={null}>
          <ArchidektExportModal
            open={archidektExportOpen}
            deck={activeDeck}
            onClose={() => setArchidektExportOpen(false)}
          />
        </Suspense>
      )}

      {combosModalOpen && (
        <Suspense fallback={null}>
          <DeckCombosModal
            open={combosModalOpen}
            deck={activeDeck}
            collection={collection}
            comboAnalysis={comboAnalysis}
            loading={combosLoading}
            onClose={() => setCombosModalOpen(false)}
            onAddCardToDeck={handleAddSuggestedCardToDeck}
            onAddToWantList={async (card) => {
              const count = await onSendMissingToWantList(activeDeck, [
                {
                  entry: {
                    card,
                    quantity: 1,
                    category: getPrimaryCardType(card.typeLine),
                    isCommander: false,
                    isMaybeboard: false,
                  },
                  needed: 1,
                },
              ]);
              showToast(count > 0 ? `Added ${card.name} to "Cards I Want"!` : `${card.name} is already on your Want List.`);
            }}
            onInspectCard={(card) =>
              onInspectDeckCard(card, 'details', () => {
                /* preview from combos modal */
              })
            }
          />
        </Suspense>
      )}

      {optimizerModalOpen && isFreeBuild && deckStats && (
        <Suspense fallback={null}>
          <DeckOptimizerModal
            open={optimizerModalOpen}
            deck={activeDeck}
            deckStats={deckStats}
            collection={collection}
            comboAnalysis={comboAnalysis}
            onClose={() => setOptimizerModalOpen(false)}
            onAddCardToDeck={handleAddSuggestedCardToDeck}
            onRemoveEntryFromDeck={removeDeckEntry}
            onInspectCard={(card) =>
              onInspectDeckCard(card, 'details', () => {
                /* preview from optimizer modal */
              })
            }
          />
        </Suspense>
      )}

      {collectionUpgradesOpen && isPhysical && (
        <Suspense fallback={null}>
          <CollectionUpgradesModal
            open={collectionUpgradesOpen}
            deck={activeDeck}
            allDecks={decks}
            collection={collection}
            cardMeta={cardMeta}
            onClose={() => setCollectionUpgradesOpen(false)}
            onInspectCard={(card) => onInspectCard(card, 'details')}
            onApplySwap={async (addCard, cutEntry) => {
              let nextCards = [...activeDeck.cards];
              if (cutEntry) {
                if (cutEntry.quantity > 1) {
                  nextCards = nextCards.map((c) =>
                    c.card.id === cutEntry.card.id && Boolean(c.isMaybeboard) === Boolean(cutEntry.isMaybeboard)
                      ? { ...c, quantity: c.quantity - 1 }
                      : c
                  );
                } else {
                  nextCards = nextCards.filter(
                    (c) => !(c.card.id === cutEntry.card.id && Boolean(c.isMaybeboard) === Boolean(cutEntry.isMaybeboard))
                  );
                }
              }
              const existsIdx = nextCards.findIndex(
                (c) => !c.isMaybeboard && c.card.name.toLowerCase() === addCard.name.toLowerCase()
              );
              if (existsIdx === -1) {
                nextCards.push({
                  card: addCard,
                  quantity: 1,
                  category: getPrimaryCardType(addCard.typeLine),
                  isCommander: false,
                });
              }
              await onUpdateDeck(activeDeck.id, { cards: nextCards });
              showToast(
                cutEntry
                  ? `Swapped ${addCard.name} in for ${cutEntry.card.name}!`
                  : `Added ${addCard.name} to ${activeDeck.name}!`
              );
            }}
            onTestInWhatIf={async (swaps) => {
              await onCreateWhatIfWithSwaps(activeDeck, swaps);
              setGalleryTab('whatif');
            }}
          />
        </Suspense>
      )}

      {giveAwayModalOpen && isPhysical && deckStats && (
        <Suspense fallback={null}>
          <GiveAwayDeckModal
            open={giveAwayModalOpen}
            deck={activeDeck}
            estimatedValue={deckStats.estimatedValue}
            onClose={() => setGiveAwayModalOpen(false)}
            onConfirmGiveAway={async (targetDeck) => {
              await onGiveAwayDeck(targetDeck);
            }}
          />
        </Suspense>
      )}

      {printStatsCardOpen && (isPhysical || isFriend) && deckStats && (
        <Suspense fallback={null}>
          <PrintDeckStatsCardModal
            open={printStatsCardOpen}
            deck={activeDeck}
            deckStats={deckStats}
            onClose={() => setPrintStatsCardOpen(false)}
          />
        </Suspense>
      )}

      {updateDecklistOpen && isFreeBuild && (
        <Suspense fallback={null}>
          <UpdateWhatIfDecklistModal
            open={updateDecklistOpen}
            deck={activeDeck}
            collection={collection}
            onClose={() => setUpdateDecklistOpen(false)}
            onApplyCards={async (nextCards, summary) => {
              await onUpdateDeck(activeDeck.id, { cards: nextCards });
              const parts: string[] = [];
              if (summary.addedTotal > 0) parts.push(`+${summary.addedTotal} added`);
              if (summary.removedTotal > 0) parts.push(`−${summary.removedTotal} removed`);
              if (summary.changedCount > 0) parts.push(`${summary.changedCount} qty updated`);
              showToast(
                parts.length > 0
                  ? `Updated ${isFriend ? "Friend's" : isWhatIf ? 'What-If' : 'Sandbox'} deck (${parts.join(', ')})!`
                  : `${isFriend ? "Friend's" : isWhatIf ? 'What-If' : 'Sandbox'} decklist updated!`
              );
            }}
          />
        </Suspense>
      )}

      {visualExportOpen && deckStats && (
        <Suspense fallback={null}>
          <DeckVisualExportModal
            open={visualExportOpen}
            deck={activeDeck}
            deckStats={deckStats}
            onClose={() => setVisualExportOpen(false)}
          />
        </Suspense>
      )}

      {gauntletModalOpen && (
        <Suspense fallback={null}>
          <DeckGauntletModal
            open={gauntletModalOpen}
            deck={activeDeck}
            onSaveReport={async (summary) => {
              await onUpdateDeck(activeDeck.id, { gauntletReport: summary });
              showToast(
                `Saved Gauntlet stats to "${activeDeck.name}" (Power ${summary.powerScore}/100 · ${summary.effectiveWinRate.toFixed(1)}% WR).`
              );
            }}
            onClose={() => setGauntletModalOpen(false)}
          />
        </Suspense>
      )}

      {promoteModalOpen && !isPhysical && (
        <Suspense fallback={null}>
          <PromoteToPhysicalModal
            open={promoteModalOpen}
            deck={activeDeck}
            collection={collection}
            allDecks={decks}
            onClose={() => setPromoteModalOpen(false)}
            onConfirmPromote={handleConfirmPromoteToPhysical}
          />
        </Suspense>
      )}

      {archidektSyncOpen && (activeDeck.sourceUrl || activeDeck.archidektId) && (
        <Suspense fallback={null}>
          <ArchidektSyncModal
            open={archidektSyncOpen}
            deck={activeDeck}
            collection={collection}
            onClose={() => setArchidektSyncOpen(false)}
            onApplySync={async (preview, options) => {
              const patch: Partial<CommanderDeck> = {
                cards: preview.cards,
                sourceUrl: preview.sourceUrl || activeDeck.sourceUrl,
                archidektId: preview.archidektId || activeDeck.archidektId,
                coverArt: preview.coverArt || activeDeck.coverArt,
              };
              if (options.updateName && preview.name) {
                patch.name = preview.name;
              }
              await onUpdateDeck(activeDeck.id, patch);

              let extraParts: string[] = [];
              if (options.addNewToCollection && options.addedEntries.length > 0) {
                const addedToCol = await onAddDeckToCollection({
                  ...activeDeck,
                  cards: options.addedEntries,
                });
                if (addedToCol > 0) extraParts.push(`+${addedToCol} added to Collection`);
              } else if (options.sendMissingToWantList) {
                const missingList: { entry: DeckCardEntry; needed: number }[] = [];
                for (const e of preview.cards) {
                  if (e.isMaybeboard) continue;
                  const own = getIndexedOwnershipSummary(e.card, collectionIndex).anyPrintingTotal;
                  const needed = Math.max(0, e.quantity - own);
                  if (needed > 0) missingList.push({ entry: e, needed });
                }
                if (missingList.length > 0) {
                  const wantAdded = await onSendMissingToWantList(activeDeck, missingList);
                  if (wantAdded > 0) extraParts.push(`${wantAdded} sent to Want List`);
                }
              }

              const addedTotal = options.addedEntries.reduce((s, e) => s + e.quantity, 0);
              const diffParts: string[] = [];
              if (addedTotal > 0) diffParts.push(`+${addedTotal} added`);
              if (options.removedCount > 0) diffParts.push(`−${options.removedCount} removed`);
              if (options.changedCount > 0) diffParts.push(`${options.changedCount} updated`);
              const summary = diffParts.length > 0 ? diffParts.join(', ') : 'synced';
              showToast(
                `Updated from Archidekt (${summary})${extraParts.length > 0 ? ` • ${extraParts.join(', ')}` : ''}!`
              );
            }}
          />
        </Suspense>
      )}

      {preconDeconstructState.open && (
        <Suspense fallback={null}>
          <PreconDeconstructModal
            open={preconDeconstructState.open}
            collection={collection}
            decks={decks}
            cardMeta={cardMeta}
            initialWhatIfDeck={preconDeconstructState.initialDeck}
            onClose={() => setPreconDeconstructState({ open: false, initialDeck: null })}
            onInspectCard={(card) => onInspectCard(card, 'details')}
            onSaveWhatIfDeck={async (payload) => {
              await onSavePreconDeconstructDeck(payload);
              setGalleryTab('sandbox');
            }}
            onFinalizedVault={(nextVault, summaryText, deletedDeckId) => {
              onFinalizedPreconVault(nextVault, summaryText, deletedDeckId);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
