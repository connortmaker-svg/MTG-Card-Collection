import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Swords, Plus, Link2, Trash2, Crown, X, FlaskConical, GitBranch, Wand2, Camera, Gift, ChevronDown, Hammer, Users } from 'lucide-react';
import type { ArchidektCardMeta, CollectionEntry, CommanderDeck, DeckKind } from '../../types';
import { ColorIdentityPips } from '../common/ManaCost';
import { buildDeckOwnershipPools, computeDeckStats, formatUsd, getDeckKind } from '../../utils/mtg';

interface DeckGalleryProps {
  decks: CommanderDeck[];
  collection: Record<string, CollectionEntry>;
  cardMeta: Record<string, ArchidektCardMeta>;
  galleryTab: DeckKind;
  onChangeGalleryTab: (tab: DeckKind) => void;
  onSelectDeck: (deckId: string) => void;
  onCreateDeck: (name: string, kind: DeckKind, ownerName?: string) => Promise<void>;
  onCreateWhatIfDeck: (sourceDeck: CommanderDeck) => Promise<void>;
  onDeleteDeck: (deckId: string) => Promise<void>;
  onOpenArchidektImport: (defaultKind?: DeckKind) => void;
  onOpenBulkInsertDeck?: () => void;
  onOpenDeckbuilder?: () => void;
  onOpenSynergyBuilder: () => void;
  onOpenPreconDeconstruct: () => void;
  onOpenScanPhysicalDeck: () => void;
  onOpenBattleArena: (deck?: CommanderDeck | null) => void;
}

const MINI_BAR_SEGMENTS = [
  { k: 'Creatures', c: '#2f6e3a' },
  { k: 'Instants', c: '#2b5276' },
  { k: 'Sorceries', c: '#b54a24' },
  { k: 'Artifacts', c: '#6b7280' },
  { k: 'Enchantments', c: '#7c3f8a' },
  { k: 'Planeswalkers', c: '#b8861d' },
  { k: 'Lands', c: '#7a5428' },
] as const;

export const DeckGallery: React.FC<DeckGalleryProps> = ({
  decks,
  collection,
  cardMeta,
  galleryTab,
  onChangeGalleryTab,
  onSelectDeck,
  onCreateDeck,
  onCreateWhatIfDeck,
  onDeleteDeck,
  onOpenArchidektImport,
  onOpenBulkInsertDeck,
  onOpenDeckbuilder,
  onOpenSynergyBuilder,
  onOpenPreconDeconstruct,
  onOpenScanPhysicalDeck,
  onOpenBattleArena,
}) => {
  const [newDeckModal, setNewDeckModal] = useState(false);
  const [newDeckName, setNewDeckName] = useState('');
  const [newDeckOwner, setNewDeckOwner] = useState('');
  const [newDeckKind, setNewDeckKind] = useState<DeckKind>('collection');
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setToolsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [toolsOpen]);

  const collectionDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'collection'),
    [decks]
  );
  const whatIfDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'whatif'),
    [decks]
  );
  const sandboxDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'sandbox'),
    [decks]
  );
  const friendDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'friend'),
    [decks]
  );
  const displayedDecks =
    galleryTab === 'collection'
      ? collectionDecks
      : galleryTab === 'whatif'
        ? whatIfDecks
        : galleryTab === 'sandbox'
          ? sandboxDecks
          : friendDecks;

  // Memoize stats per deck with shared ownership pools so N decks never rescan the full collection N times
  const statsByDeckId = useMemo(() => {
    const pools = buildDeckOwnershipPools(collection);
    const map = new Map<string, ReturnType<typeof computeDeckStats>>();
    for (const d of decks) {
      map.set(d.id, computeDeckStats(d, collection, cardMeta, undefined, pools));
    }
    return map;
  }, [decks, collection, cardMeta]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeckName.trim()) return;
    await onCreateDeck(
      newDeckName.trim(),
      newDeckKind,
      newDeckKind === 'friend' && newDeckOwner.trim() ? newDeckOwner.trim() : undefined
    );
    setNewDeckName('');
    setNewDeckOwner('');
    setNewDeckModal(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            {galleryTab === 'collection' ? (
              <Swords className="w-6 h-6 text-[#c9a24a]" />
            ) : galleryTab === 'whatif' ? (
              <GitBranch className="w-6 h-6 text-[#9cc7ea]" />
            ) : galleryTab === 'sandbox' ? (
              <FlaskConical className="w-6 h-6 text-[#8be3cf]" />
            ) : (
              <Users className="w-6 h-6 text-[#d5b4ff]" />
            )}
            {galleryTab === 'collection'
              ? 'PHYSICAL DECKS'
              : galleryTab === 'whatif'
                ? 'WHAT-IF DECKS (FROM PHYSICAL)'
                : galleryTab === 'sandbox'
                  ? 'SANDBOX DECKS'
                  : "FRIENDS' DECKS"}
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            {galleryTab === 'collection'
              ? 'Your real paper Commander decks built from cards you own (signed out from your Collection).'
              : galleryTab === 'whatif'
                ? 'What-If copies & upgrade tests branched from your Physical Decks — compare diffs and apply owned changes back.'
                : galleryTab === 'sandbox'
                  ? 'Your free-play sandbox to screw around with any Commander idea — promote to Physical anytime to sign out owned cards.'
                  : "Your playgroup's Commander decks — track brackets, study matchups, and pit them in Battle Arena."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setNewDeckKind(galleryTab);
              setNewDeckOwner('');
              setNewDeckModal(true);
            }}
            className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {galleryTab === 'collection'
              ? 'New Physical Deck'
              : galleryTab === 'whatif'
                ? 'New What-If Deck'
                : galleryTab === 'sandbox'
                  ? 'New Sandbox Deck'
                  : "New Friend's Deck"}
          </button>

          <button
            onClick={() => onOpenArchidektImport(galleryTab)}
            className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Link2 className="w-4 h-4 text-[#f3dc8f]" />
            {galleryTab === 'friend' ? "Import Friend's Deck" : 'Import Deck'}
          </button>

          {/* Clean Consolidated Deck Tools Dropdown */}
          <div ref={toolsRef} className="relative">
            <button
              type="button"
              onClick={() => setToolsOpen((v) => !v)}
              aria-expanded={toolsOpen}
              aria-haspopup="menu"
              className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <span>Tools</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#f3dc8f] transition-transform ${toolsOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {toolsOpen && (
              <>
                <div
                  className="sm:hidden fixed inset-0 bg-black/55 z-40"
                  onClick={() => setToolsOpen(false)}
                />
                <div
                  role="menu"
                  className="arena-panel-gold fixed inset-x-3 bottom-20 max-h-[70dvh] overflow-y-auto sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-72 sm:max-h-none p-2 sm:p-1.5 z-50 space-y-1 shadow-2xl"
                >
                  <div className="sm:hidden flex items-center justify-between px-2 pb-1.5 mb-1 border-b border-[#a9874f]/60">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                      Deck Tools
                    </span>
                    <button
                      type="button"
                      onClick={() => setToolsOpen(false)}
                      className="p-1 text-[#5a4325] hover:text-[#2a1606] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {onOpenBulkInsertDeck && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenBulkInsertDeck();
                      }}
                      className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dff2e1] transition-colors flex items-start gap-2.5 cursor-pointer"
                    >
                      <Gift className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                      <div>
                        <div className="font-arena text-xs font-bold text-[#1d4a25]">
                          Bulk Insert / Gifted Deck
                        </div>
                        <div className="text-[11px] text-[#5a4325]">
                          Receive a deck via list, Precon, or link &amp; add all cards
                        </div>
                      </div>
                    </button>
                  )}

                  {onOpenDeckbuilder && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenDeckbuilder();
                      }}
                      className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                    >
                      <Hammer className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                      <div>
                        <div className="font-arena text-xs font-bold text-[#2a1606]">
                          Open Commander Deckbuilder
                        </div>
                        <div className="text-[11px] text-[#5a4325]">
                          Pick a Commander &amp; scan matching owned cards
                        </div>
                      </div>
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenScanPhysicalDeck();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Scan Physical Deck With Camera
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Build a real deck by scanning cards in a row
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenSynergyBuilder();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Wand2 className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Auto-Build Strongest What-If
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Generate a 100-card deck from your owned cards
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenPreconDeconstruct();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Gift className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Precon Deconstruct &amp; Giveaway
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Keep cards from a precon &amp; rebuild the rest
                      </div>
                    </div>
                  </button>

                  <div className="arena-divider my-1" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenBattleArena();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Swords className="w-4 h-4 text-[#9e2a1e] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Battle Arena
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Playtest your decks against AI or a friend
                      </div>
                    </div>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Category Switcher: PHYSICAL | WHAT-IF (FROM PHYSICAL) | SANDBOX | FRIENDS' DECKS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <button
          onClick={() => onChangeGalleryTab('collection')}
          className={`p-3.5 text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
            galleryTab === 'collection'
              ? 'arena-panel-gold ring-2 ring-[#f3dc8f]'
              : 'arena-panel opacity-80 hover:opacity-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-[3px] bg-[#c9a24a]/30 border border-[#6e5018] flex items-center justify-center shrink-0">
              <Swords className="w-5 h-5 text-[#4a2c0c]" />
            </div>
            <div className="min-w-0">
              <div className="font-arena text-xs font-bold tracking-wider text-[#2a1606] truncate">
                PHYSICAL DECKS
              </div>
              <div className="text-[11px] text-[#5a4325] leading-snug">
                Owned paper decks &amp; signed-out cards
              </div>
            </div>
          </div>
          <span className="plaque-gilt px-2 py-0.5 text-sm font-mono-num font-bold shrink-0">
            {collectionDecks.length}
          </span>
        </button>

        <button
          onClick={() => onChangeGalleryTab('whatif')}
          className={`p-3.5 text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
            galleryTab === 'whatif'
              ? 'arena-panel-gold ring-2 ring-[#9cc7ea]'
              : 'arena-panel opacity-80 hover:opacity-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-[3px] bg-[#2b5276] border border-[#1d3c5c] flex items-center justify-center shrink-0">
              <GitBranch className="w-5 h-5 text-[#e8f4ff]" />
            </div>
            <div className="min-w-0">
              <div className="font-arena text-xs font-bold tracking-wider text-[#1d3c5c] truncate">
                WHAT-IF (PHYSICAL)
              </div>
              <div className="text-[11px] text-[#5a4325] leading-snug">
                Upgrade branches &amp; diffs from physical
              </div>
            </div>
          </div>
          <span className="px-2 py-0.5 rounded-[2px] bg-[#2b5276] border border-[#1d3c5c] text-sm font-mono-num font-bold text-[#f3f7fc] shrink-0">
            {whatIfDecks.length}
          </span>
        </button>

        <button
          onClick={() => onChangeGalleryTab('sandbox')}
          className={`p-3.5 text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
            galleryTab === 'sandbox'
              ? 'arena-panel-gold ring-2 ring-[#8be3cf]'
              : 'arena-panel opacity-80 hover:opacity-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-[3px] bg-[#1b6355] border border-[#104238] flex items-center justify-center shrink-0">
              <FlaskConical className="w-5 h-5 text-[#e6fff9]" />
            </div>
            <div className="min-w-0">
              <div className="font-arena text-xs font-bold tracking-wider text-[#12453b] truncate">
                SANDBOX DECKS
              </div>
              <div className="text-[11px] text-[#5a4325] leading-snug">
                Screw around freely with any card
              </div>
            </div>
          </div>
          <span className="px-2 py-0.5 rounded-[2px] bg-[#1b6355] border border-[#104238] text-sm font-mono-num font-bold text-[#ecfffb] shrink-0">
            {sandboxDecks.length}
          </span>
        </button>

        <button
          onClick={() => onChangeGalleryTab('friend')}
          className={`p-3.5 text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
            galleryTab === 'friend'
              ? 'arena-panel-gold ring-2 ring-[#cfa8ff]'
              : 'arena-panel opacity-80 hover:opacity-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-[3px] bg-[#5a2d82] border border-[#3a1959] flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-[#f3e8ff]" />
            </div>
            <div className="min-w-0">
              <div className="font-arena text-xs font-bold tracking-wider text-[#431c66] truncate">
                FRIENDS&apos; DECKS
              </div>
              <div className="text-[11px] text-[#5a4325] leading-snug">
                Pod lists for matchups &amp; Arena
              </div>
            </div>
          </div>
          <span className="px-2 py-0.5 rounded-[2px] bg-[#5a2d82] border border-[#3a1959] text-sm font-mono-num font-bold text-[#f7f0ff] shrink-0">
            {friendDecks.length}
          </span>
        </button>
      </div>

      {/* Deck Boxes Grid */}
      {displayedDecks.length === 0 ? (
        <div className="arena-panel py-16 px-6 text-center space-y-4">
          <div className="w-16 h-16 mx-auto rounded-full bg-[#e6d5ad] border border-[#8a682a] flex items-center justify-center">
            {galleryTab === 'collection' ? (
              <Swords className="w-8 h-8 text-[#7a5428]" />
            ) : galleryTab === 'whatif' ? (
              <GitBranch className="w-8 h-8 text-[#2b5276]" />
            ) : galleryTab === 'sandbox' ? (
              <FlaskConical className="w-8 h-8 text-[#1b6355]" />
            ) : (
              <Users className="w-8 h-8 text-[#5a2d82]" />
            )}
          </div>
          <div className="space-y-1">
            <h2 className="font-arena text-xl font-bold text-[#2a1606]">
              {galleryTab === 'collection'
                ? 'No Physical Decks Yet'
                : galleryTab === 'whatif'
                  ? 'No What-If Decks Yet'
                  : galleryTab === 'sandbox'
                    ? 'No Sandbox Decks Yet'
                    : "No Friends' Decks Yet"}
            </h2>
            <p className="text-[15px] text-[#5a4325] max-w-lg mx-auto">
              {galleryTab === 'collection'
                ? 'Create a physical Commander deck using cards from your Collection, or promote a Sandbox deck to sign out the cards you already own.'
                : galleryTab === 'whatif'
                  ? 'Open any Physical Deck and click "What-If Copy" to test swaps and upgrades without touching your paper deck.'
                  : galleryTab === 'sandbox'
                    ? 'Build wild deck ideas freely with any Commander card — when you decide to build one in paper, promote it to Physical to sign out owned cards and put missing ones in Maybeboard.'
                    : "Save your playgroup's Commander decks by Archidekt link or pasted decklist — they won't touch your Collection, and you can test against them in Battle Arena."}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            {galleryTab === 'collection' && (
              <button
                onClick={onOpenScanPhysicalDeck}
                className="arena-btn-cyan px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                SCAN PHYSICAL DECK WITH CAMERA
              </button>
            )}
            {(galleryTab === 'whatif' || galleryTab === 'sandbox') && (
              <>
                <button
                  onClick={onOpenSynergyBuilder}
                  className="arena-btn-pink px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
                >
                  <Wand2 className="w-4 h-4" />
                  AUTO-BUILD FROM MY PHYSICAL CARDS
                </button>
                <button
                  onClick={onOpenPreconDeconstruct}
                  className="arena-btn-cyan px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
                >
                  <Gift className="w-4 h-4" />
                  DECONSTRUCT A PRECON FOR GIVEAWAY
                </button>
              </>
            )}
            <button
              onClick={() => {
                setNewDeckKind(galleryTab);
                setNewDeckOwner('');
                setNewDeckModal(true);
              }}
              className="arena-btn-primary px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {galleryTab === 'collection'
                ? 'CREATE PHYSICAL DECK'
                : galleryTab === 'whatif'
                  ? 'CREATE WHAT-IF DECK'
                  : galleryTab === 'sandbox'
                    ? 'CREATE SANDBOX DECK'
                    : "CREATE FRIEND'S DECK"}
            </button>
            <button
              onClick={() => onOpenArchidektImport(galleryTab)}
              className="arena-btn-secondary px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
            >
              <Link2 className="w-4 h-4" />
              {galleryTab === 'friend' ? "IMPORT FRIEND'S DECK" : 'IMPORT COMMANDER DECK'}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {displayedDecks.map((deck) => {
            const st = statsByDeckId.get(deck.id)!;
            const kind = getDeckKind(deck);
            const commanders = deck.cards.filter((c) => c.isCommander);
            const cover =
              deck.coverArt ||
              commanders[0]?.card.artCrop ||
              deck.cards[0]?.card.artCrop ||
              deck.cards[0]?.card.imageNormal;
            const pct = Math.min(100, Math.round((st.totalCards / 100) * 100));
            const ownPct = st.totalCards > 0 ? Math.round((st.ownedCardsCount / st.totalCards) * 100) : 0;

            return (
              <div
                key={deck.id}
                onClick={() => onSelectDeck(deck.id)}
                className="rounded-[3px] overflow-hidden group cursor-pointer transition-transform hover:-translate-y-1 flex flex-col border-2 border-[#6e5018] hover:border-[#f3dc8f] shadow-[0_8px_22px_rgba(0,0,0,.6)] bg-[#f0e4c6]"
              >
                <div className="relative h-44 bg-[#1a1007] overflow-hidden">
                  {cover ? (
                    <img
                      src={cover}
                      alt={deck.name}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#2b5440] to-[#0c1b13]">
                      {kind === 'whatif' ? (
                        <GitBranch className="w-12 h-12 text-[#9cc7ea]/45" />
                      ) : kind === 'sandbox' ? (
                        <FlaskConical className="w-12 h-12 text-[#8be3cf]/45" />
                      ) : kind === 'friend' ? (
                        <Users className="w-12 h-12 text-[#d5b4ff]/45" />
                      ) : (
                        <Swords className="w-12 h-12 text-[#c9a24a]/45" />
                      )}
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#1a1007] via-[#1a1007]/45 to-transparent" />

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm(`Delete "${deck.name}"?`)) {
                        onDeleteDeck(deck.id);
                      }
                    }}
                    title="Delete Deck"
                    className="absolute top-2.5 right-2.5 p-1.5 rounded-[2px] bg-[#1f130a]/85 text-[#f0e4c6] hover:text-white hover:bg-[#752718] opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>

                  <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                    <div className="bg-[#1f130a]/90 px-2 py-1 rounded-[2px] border border-[#6e5018]">
                      <ColorIdentityPips colors={st.colorIdentity} size="sm" />
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-[2px] font-arena text-[9px] font-bold uppercase tracking-wider border ${
                        deck.preconDeconstruct
                          ? 'bg-[#2f6e3a] text-[#ecffef] border-[#9fe0a8]'
                          : kind === 'whatif'
                            ? 'bg-[#2b5276] text-[#f3f7fc] border-[#9cc7ea]'
                            : kind === 'sandbox'
                              ? 'bg-[#1b6355] text-[#ecfffb] border-[#8be3cf]'
                              : kind === 'friend'
                                ? 'bg-[#5a2d82] text-[#f7f0ff] border-[#d5b4ff]'
                                : 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                      }`}
                    >
                      {deck.preconDeconstruct
                        ? deck.preconDeconstruct.finalizedAt
                          ? 'Precon Gift ✓'
                          : 'Precon Giveaway'
                        : kind === 'whatif'
                          ? 'What-If'
                          : kind === 'sandbox'
                            ? 'Sandbox'
                            : kind === 'friend'
                              ? deck.ownerName
                                ? `Friend · ${deck.ownerName}`
                                : 'Friend'
                              : st.maybeboardCount > 0
                                ? `In Progress (${st.maybeboardCount} waiting)`
                                : 'Physical'}
                    </span>
                  </div>

                  <div className="absolute bottom-2.5 left-3.5 right-3.5">
                    <h3 className="font-arena text-lg font-bold text-[#f3dc8f] truncate drop-shadow-[0_1px_2px_#000]">
                      {deck.name}
                    </h3>
                    <div className="text-xs text-[#f0e4c6] truncate flex items-center gap-1">
                      <Crown className="w-3 h-3 text-[#f3dc8f] shrink-0" />
                      {commanders.length > 0
                        ? commanders.map((c) => c.card.name).join(' & ')
                        : 'No Commander Assigned'}
                    </div>
                  </div>
                </div>

                <div className="p-3.5 space-y-2.5 flex-1 flex flex-col justify-between bg-gradient-to-b from-[#f0e4c6] to-[#e0cba0] border-t border-[#6e5018]">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono-num">
                      <span className={st.totalCards === 100 ? 'text-[#2f6e3a] font-bold' : 'text-[#8a5a10] font-bold'}>
                        {st.totalCards} / 100 Cards
                      </span>
                      <span className="text-[11px] text-[#2b5276] font-bold">
                        Avg {st.avgCmc.toFixed(1)} MV
                      </span>
                      <span className="text-[#2f6e3a] font-bold">{formatUsd(st.estimatedValue)}</span>
                    </div>

                    {st.totalCards > 0 ? (
                      <div className="space-y-1.5">
                        <div className="h-2 rounded-full bg-[#d4be8e] border border-[#8a682a]/60 overflow-hidden flex">
                          {MINI_BAR_SEGMENTS.map((seg) => {
                            const count = st.typeCounts[seg.k] || 0;
                            if (count <= 0) return null;
                            return (
                              <div
                                key={seg.k}
                                title={`${seg.k}: ${count}`}
                                style={{ width: `${(count / st.totalCards) * 100}%`, backgroundColor: seg.c }}
                              />
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#5a4325] font-mono-num">
                          <span><strong className="text-[#2f6e3a]">{st.typeCounts['Creatures'] || 0}</strong> Cr</span>
                          <span><strong className="text-[#2b5276]">{(st.typeCounts['Instants'] || 0) + (st.typeCounts['Sorceries'] || 0)}</strong> Sp</span>
                          <span><strong className="text-[#7c3f8a]">{(st.typeCounts['Artifacts'] || 0) + (st.typeCounts['Enchantments'] || 0)}</strong> Art/Ench</span>
                          <span><strong className="text-[#7a5428]">{st.landCount}</strong> Land</span>
                        </div>
                      </div>
                    ) : (
                      <div className="h-1.5 rounded-full bg-[#d4be8e] overflow-hidden">
                        <div className="h-full rounded-full bg-[#8a5a14]" style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] pt-1.5 border-t border-[#a9874f]/60 text-[#5a4325]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded-[2px] font-arena text-[9px] font-bold border ${
                          st.legality.isLegal
                            ? 'bg-[#dcecd8] border-[#2f6e3a] text-[#1e4d26]'
                            : 'bg-[#f8d7d0] border-[#9e2a1e] text-[#7a1d14]'
                        }`}
                      >
                        {st.legality.isLegal ? 'Legal' : 'Not Legal'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-[2px] font-arena text-[9px] font-bold bg-[#f6e3b0] border border-[#8a6518] text-[#5c3a08]">
                        Bracket {st.bracket.level}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-[2px] font-mono-num text-[10px] font-bold bg-[#fbf3dc] border border-[#a9874f] text-[#7a1d14]">
                        Salt {st.saltScore.toFixed(2)}
                      </span>
                      {deck.gauntletReport && (
                        <span
                          title={`Gauntlet Power ${deck.gauntletReport.powerScore}/100 (${deck.gauntletReport.wins}W-${deck.gauntletReport.losses}L${
                            deck.gauntletReport.draws > 0 ? `-${deck.gauntletReport.draws}D` : ''
                          } across ${deck.gauntletReport.completedGames} battles)`}
                          className={`px-1.5 py-0.5 rounded-[2px] font-arena text-[9px] font-bold border ${
                            deck.gauntletReport.powerScore >= 73
                              ? 'bg-[#1a402b] border-[#4ade80] text-[#ecfdf5]'
                              : deck.gauntletReport.powerScore >= 54
                                ? 'bg-[#1b3557] border-[#60a5fa] text-[#eff6ff]'
                                : 'bg-[#4d3515] border-[#f59e0b] text-[#fffbeb]'
                          }`}
                        >
                          Sim {deck.gauntletReport.powerScore} · {deck.gauntletReport.effectiveWinRate.toFixed(0)}%
                        </span>
                      )}
                    </div>
                    {kind === 'collection' ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCreateWhatIfDeck(deck);
                        }}
                        title="Create a What-If Deck copy to add/cut cards freely"
                        className="px-2 py-0.5 rounded-[2px] bg-[#2b5276] hover:bg-[#3c6f9c] text-[#f3f7fc] border border-[#1d3c5c] text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <GitBranch className="w-3 h-3" />
                        What-If
                      </button>
                    ) : kind === 'friend' ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenBattleArena(deck);
                        }}
                        title="Playtest against this friend's deck in Battle Arena"
                        className="px-2 py-0.5 rounded-[2px] bg-[#5a2d82] hover:bg-[#703ba0] text-[#f7f0ff] border border-[#3a1959] text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Swords className="w-3 h-3" />
                        Battle
                      </button>
                    ) : deck.derivedFromDeckName ? (
                      <span className="text-[10px] font-semibold text-[#1d3c5c] truncate max-w-[140px]" title={`Derived from ${deck.derivedFromDeckName}`}>
                        From: {deck.derivedFromDeckName}
                      </span>
                    ) : st.missingCardsCount > 0 ? (
                      <span className="text-[#9e2a1e] font-bold">{st.missingCardsCount} missing</span>
                    ) : st.totalCards > 0 ? (
                      <span className="text-[#2f6e3a] font-bold">{ownPct}% Owned</span>
                    ) : (
                      <span className="italic">Empty</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          <button
            onClick={() => {
              setNewDeckKind(galleryTab);
              setNewDeckOwner('');
              setNewDeckModal(true);
            }}
            className="rounded-[3px] border-2 border-dashed border-[#c9a24a]/60 hover:border-[#f3dc8f] bg-[#2c1a0c]/75 hover:bg-[#3b2413]/90 min-h-[260px] flex flex-col items-center justify-center gap-2.5 text-[#f0e4c6] hover:text-[#f3dc8f] transition-colors cursor-pointer"
          >
            <div className="w-12 h-12 rounded-full bg-[#3b2413] border border-[#c9a24a] flex items-center justify-center">
              <Plus className="w-6 h-6 text-[#f3dc8f]" />
            </div>
            <span className="font-arena text-sm font-bold tracking-wider">
              {galleryTab === 'collection'
                ? 'NEW PHYSICAL DECK'
                : galleryTab === 'whatif'
                  ? 'NEW WHAT-IF DECK'
                  : galleryTab === 'sandbox'
                    ? 'NEW SANDBOX DECK'
                    : "NEW FRIEND'S DECK"}
            </span>
          </button>
        </div>
      )}

      {/* Create New Deck Modal */}
      {newDeckModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => setNewDeckModal(false)}
        >
          <form
            onSubmit={handleCreateSubmit}
            onClick={(e) => e.stopPropagation()}
            className="arena-panel-gold w-full max-w-md rounded-[3px] overflow-hidden"
          >
            <div className="px-5 py-3.5 wood-bar flex items-center justify-between">
              <h3 className="font-arena text-base font-bold text-[#f3dc8f] tracking-wider">
                CREATE NEW COMMANDER DECK
              </h3>
              <button
                type="button"
                onClick={() => setNewDeckModal(false)}
                className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c] mb-1.5">
                  Deck Category
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewDeckKind('collection')}
                    className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                      newDeckKind === 'collection'
                        ? 'bg-[#f8e7b8] border-[#6b4c14] text-[#2a1c0d] ring-1 ring-[#c9a24a]'
                        : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                    }`}
                  >
                    <div className="font-arena text-[11px] font-bold flex items-center gap-1 text-[#4a2c0c]">
                      <Swords className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                      PHYSICAL
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-0.5">
                      Owned cards &amp; signed-out copies
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewDeckKind('whatif')}
                    className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                      newDeckKind === 'whatif'
                        ? 'bg-[#dce8f5] border-[#2b5276] text-[#172b3e] ring-1 ring-[#2b5276]'
                        : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                    }`}
                  >
                    <div className="font-arena text-[11px] font-bold flex items-center gap-1 text-[#1d3c5c]">
                      <GitBranch className="w-3.5 h-3.5 text-[#2b5276] shrink-0" />
                      WHAT-IF (PHYSICAL)
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-0.5">
                      Upgrade tests from your physical decks
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewDeckKind('sandbox')}
                    className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                      newDeckKind === 'sandbox'
                        ? 'bg-[#d8f5ee] border-[#1b6355] text-[#0e362e] ring-1 ring-[#1b6355]'
                        : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                    }`}
                  >
                    <div className="font-arena text-[11px] font-bold flex items-center gap-1 text-[#12453b]">
                      <FlaskConical className="w-3.5 h-3.5 text-[#1b6355] shrink-0" />
                      SANDBOX
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-0.5">
                      Screw around freely with any card
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewDeckKind('friend')}
                    className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                      newDeckKind === 'friend'
                        ? 'bg-[#efe3ff] border-[#5a2d82] text-[#2c1245] ring-1 ring-[#5a2d82]'
                        : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                    }`}
                  >
                    <div className="font-arena text-[11px] font-bold flex items-center gap-1 text-[#431c66]">
                      <Users className="w-3.5 h-3.5 text-[#5a2d82] shrink-0" />
                      FRIEND&apos;S
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-0.5">
                      Pod / matchup list for Arena
                    </div>
                  </button>
                </div>
              </div>

              {newDeckKind === 'friend' && (
                <div>
                  <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#431c66] mb-1.5">
                    Friend&apos;s Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={newDeckOwner}
                    onChange={(e) => setNewDeckOwner(e.target.value)}
                    placeholder="e.g., Alex, Sam, Jordan..."
                    className="parch-input w-full px-3.5 py-2 text-[15px]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c] mb-1.5">
                  Deck Name
                </label>
                <input
                  type="text"
                  autoFocus
                  value={newDeckName}
                  onChange={(e) => setNewDeckName(e.target.value)}
                  placeholder="e.g., Zimone X-Spells, Atraxa Superfriends..."
                  className="parch-input w-full px-3.5 py-2 text-[15px]"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewDeckModal(false)}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  CANCEL
                </button>
                <button
                  type="submit"
                  disabled={!newDeckName.trim()}
                  className="arena-btn-primary px-5 py-2 text-xs cursor-pointer"
                >
                  CREATE
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
