import React from 'react';
import { Search, X } from 'lucide-react';
import { MANA_COLORS } from '../../utils/mtg';

export interface FilterState {
  search: string;
  colors: string[];
  cmc: string; // '' | '0'..'6' | '7+'
  type: string; // '' | 'creature' | 'instant' | ...
  rarity: string; // '' | 'common' | 'uncommon' | 'rare' | 'mythic'
  sort: string;
}

interface ArenaFilterBarProps {
  filters: FilterState;
  onChange: (next: FilterState) => void;
  placeholder?: string;
  onSubmitSearch?: () => void;
  sortOptions?: { value: string; label: string }[];
  extraRight?: React.ReactNode;
  suggestions?: string[];
  onSelectSuggestion?: (name: string) => void;
}

const CMC_OPTIONS = ['0', '1', '2', '3', '4', '5', '6', '7+'];
const TYPE_OPTIONS = [
  { value: '', label: 'All Types' },
  { value: 'legendary creature', label: 'Legendary Creature' },
  { value: 'creature', label: 'Creature' },
  { value: 'instant', label: 'Instant' },
  { value: 'sorcery', label: 'Sorcery' },
  { value: 'artifact', label: 'Artifact' },
  { value: 'enchantment', label: 'Enchantment' },
  { value: 'planeswalker', label: 'Planeswalker' },
  { value: 'land', label: 'Land' },
];
const RARITY_OPTIONS = [
  { value: '', label: 'All Rarities' },
  { value: 'mythic', label: 'Mythic' },
  { value: 'rare', label: 'Rare' },
  { value: 'uncommon', label: 'Uncommon' },
  { value: 'common', label: 'Common' },
];

export const ArenaFilterBar: React.FC<ArenaFilterBarProps> = ({
  filters,
  onChange,
  placeholder = 'Search cards by name, text, set, or type...',
  onSubmitSearch,
  sortOptions,
  extraRight,
  suggestions,
  onSelectSuggestion,
}) => {
  const toggleColor = (code: string) => {
    const exists = filters.colors.includes(code);
    const next = exists
      ? filters.colors.filter((c) => c !== code)
      : [...filters.colors, code];
    onChange({ ...filters, colors: next });
  };

  const hasActiveFilters =
    filters.search || filters.colors.length > 0 || filters.cmc || filters.type || filters.rarity;

  return (
    <div className="arena-panel p-3 sm:p-4 space-y-3">
      {/* Row 1: Search Input + WUBRG Mana Buttons + Extra */}
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[220px]">
          <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filters.search}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && onSubmitSearch) onSubmitSearch();
            }}
            placeholder={placeholder}
            className="parch-input w-full pl-9 pr-8 py-2 text-[15px]"
          />
          {filters.search && (
            <button
              onClick={() => onChange({ ...filters, search: '' })}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#5a4325] hover:text-[#2a1c0d] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Autocomplete Dropdown */}
          {suggestions && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-[3px] bg-[#fbf3dc] border border-[#6e5018] shadow-xl overflow-hidden max-h-60 overflow-y-auto">
              {suggestions.slice(0, 8).map((s) => (
                <button
                  key={s}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelectSuggestion?.(s);
                  }}
                  className="w-full text-left px-3 py-2 text-sm text-[#2a1c0d] hover:bg-[#e3c575] transition-colors cursor-pointer border-b border-[#a9874f]/30 last:border-b-0"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* WUBRG + C Mana Filter Buttons */}
        <div className="flex items-center gap-1.5 bg-[#e6d5ad] px-2.5 py-1.5 rounded-[3px] border border-[#a9874f]">
          {MANA_COLORS.map((m) => {
            const active = filters.colors.includes(m.code);
            return (
              <button
                key={m.code}
                type="button"
                title={`Filter ${m.name}`}
                onClick={() => toggleColor(m.code)}
                className="w-7 h-7 rounded-full font-arena font-bold text-xs flex items-center justify-center transition-all cursor-pointer select-none shadow-sm"
                style={{
                  backgroundColor: active ? m.bg : '#f6ebd1',
                  color: active ? m.text : '#5a4325',
                  border: `1.5px solid ${active ? '#2a1c0d' : '#a9874f'}`,
                  boxShadow: active ? '0 0 0 1px #c9a24a' : undefined,
                }}
              >
                {m.code === 'C' ? '◇' : m.code}
              </button>
            );
          })}
        </div>

        {extraRight}
      </div>

      {/* Row 2: Mana Curve CMC Pills + Type + Rarity + Sort */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* CMC Pills */}
        <div className="flex items-center gap-1 flex-wrap">
          <span className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#5a4325] mr-1">
            Mana
          </span>
          {CMC_OPTIONS.map((c) => {
            const active = filters.cmc === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => onChange({ ...filters, cmc: active ? '' : c })}
                className={`min-w-[28px] h-7 px-2 rounded-[2px] text-xs font-mono-num font-bold transition-all cursor-pointer border ${
                  active
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d] border-[#5a4012] shadow-sm'
                    : 'bg-[#fbf3dc] text-[#2a1c0d] border-[#a9874f] hover:bg-[#ead9b1] hover:border-[#6e5018]'
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>

        {/* Selectors */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filters.type}
            onChange={(e) => onChange({ ...filters, type: e.target.value })}
            className="parch-input px-2.5 py-1.5 text-sm"
          >
            {TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>

          <select
            value={filters.rarity}
            onChange={(e) => onChange({ ...filters, rarity: e.target.value })}
            className="parch-input px-2.5 py-1.5 text-sm"
          >
            {RARITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>

          {sortOptions && (
            <select
              value={filters.sort}
              onChange={(e) => onChange({ ...filters, sort: e.target.value })}
              className="parch-input px-2.5 py-1.5 text-sm"
            >
              {sortOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  Sort: {o.label}
                </option>
              ))}
            </select>
          )}

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() =>
                onChange({
                  search: '',
                  colors: [],
                  cmc: '',
                  type: '',
                  rarity: '',
                  sort: filters.sort,
                })
              }
              className="arena-btn-pink px-2.5 py-1.5 text-xs cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
