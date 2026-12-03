import type { WantListItem } from '../types';

export type SellerId = 'tcgplayer' | 'cardkingdom' | 'manapool' | 'cardmarket';

export interface SellerDefinition {
  id: SellerId;
  name: string;
  subtitle: string;
  directPrefill: boolean;
  buildUrl: (items: WantListItem[]) => string;
  formatList: (items: WantListItem[]) => string;
}

// Most seller mass-entry tools expect the front face name for double-faced cards
function cleanSellerCardName(name: string): string {
  const parts = (name || '').split(' // ');
  return (parts[0] || name || '').trim();
}

function formatTcgplayerLine(item: WantListItem): string {
  const name = cleanSellerCardName(item.card.name);
  if (item.anyPrinting || !item.card.setCode) {
    return `${item.quantity} ${name}`;
  }
  const num = item.card.collectorNumber ? ` ${item.card.collectorNumber}` : '';
  return `${item.quantity} ${name} [${item.card.setCode.toUpperCase()}]${num}`;
}

function formatTcgplayerLines(items: WantListItem[]): string {
  return items.map(formatTcgplayerLine).join('\n');
}

function formatCardKingdomLines(items: WantListItem[]): string {
  return items
    .map((item) => `${item.quantity} ${cleanSellerCardName(item.card.name)}`)
    .join('\n');
}

function formatManaPoolLines(items: WantListItem[]): string {
  return items
    .map((item) => {
      const name = cleanSellerCardName(item.card.name);
      const foil = item.preferFoil ? ' *F*' : '';
      if (item.anyPrinting || !item.card.setCode) {
        return `${item.quantity} ${name}${foil}`;
      }
      const num = item.card.collectorNumber ? ` ${item.card.collectorNumber}` : '';
      return `${item.quantity} ${name} [${item.card.setCode.toUpperCase()}]${num}${foil}`;
    })
    .join('\n');
}

function formatCardmarketLines(items: WantListItem[]): string {
  return items
    .map((item) => `${item.quantity} ${cleanSellerCardName(item.card.name)}`)
    .join('\n');
}

export const CARD_SELLERS: SellerDefinition[] = [
  {
    id: 'tcgplayer',
    name: 'TCGplayer',
    subtitle: 'Pre-fills Mass Entry cart directly',
    directPrefill: true,
    formatList: formatTcgplayerLines,
    buildUrl: (items) => {
      const encoded = encodeURIComponent(items.map(formatTcgplayerLine).join('||'));
      return `https://www.tcgplayer.com/massentry?productline=Magic&c=${encoded}`;
    },
  },
  {
    id: 'cardkingdom',
    name: 'Card Kingdom',
    subtitle: 'Copies list & opens Deck Builder',
    directPrefill: false,
    formatList: formatCardKingdomLines,
    buildUrl: () => 'https://www.cardkingdom.com/builder',
  },
  {
    id: 'manapool',
    name: 'Mana Pool',
    subtitle: 'Copies list w/ set & foil, opens Mass Entry',
    directPrefill: false,
    formatList: formatManaPoolLines,
    buildUrl: () => 'https://manapool.com/add-deck',
  },
  {
    id: 'cardmarket',
    name: 'Cardmarket',
    subtitle: 'Copies list & opens Cardmarket (EU)',
    directPrefill: false,
    formatList: formatCardmarketLines,
    buildUrl: () => 'https://www.cardmarket.com/en/Magic',
  },
];

export function estimateWantItemsUsd(items: WantListItem[]): number {
  return items.reduce((sum, item) => {
    const unit = item.preferFoil
      ? item.card.priceUsdFoil ?? item.card.priceUsd ?? 0
      : item.card.priceUsd ?? item.card.priceUsdFoil ?? 0;
    return sum + unit * item.quantity;
  }, 0);
}
