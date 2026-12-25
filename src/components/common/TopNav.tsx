import React from 'react';
import {
  Layers,
  Swords,
  Hammer,
  Palette,
  Flame,
  Search,
  Heart,
  Home,
} from 'lucide-react';
import type { ActiveTab } from '../../types';

interface TopNavProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  collectionCount: number;
  decksCount: number;
  proxiesCount?: number;
  wantListCount: number;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  onSelectTab,
  collectionCount,
  decksCount,
  proxiesCount,
  wantListCount,
}) => {
  const navItems: {
    id: ActiveTab;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
    badge?: number;
  }[] = [
    { id: 'home', label: 'Home', shortLabel: 'Home', icon: <Home className="w-4 h-4" /> },
    { id: 'collection', label: 'Collection', shortLabel: 'Cards', icon: <Layers className="w-4 h-4" />, badge: collectionCount },
    { id: 'decks', label: 'Decks', shortLabel: 'Decks', icon: <Swords className="w-4 h-4" />, badge: decksCount },
    { id: 'deckbuilding', label: 'Deckbuilder', shortLabel: 'Build', icon: <Hammer className="w-4 h-4" /> },
    { id: 'proxies', label: 'Proxies', shortLabel: 'Proxy', icon: <Palette className="w-4 h-4" />, badge: proxiesCount },
    { id: 'arena', label: 'Arena', shortLabel: 'Arena', icon: <Flame className="w-4 h-4" /> },
    { id: 'explorer', label: 'Search', shortLabel: 'Search', icon: <Search className="w-4 h-4" /> },
    { id: 'wantlist', label: 'Want List', shortLabel: 'Want', icon: <Heart className="w-4 h-4" />, badge: wantListCount },
  ];

  return (
    <>
      <header className="sticky top-0 z-40 wood-bar pt-safe">
        <div className="max-w-[1680px] mx-auto px-3 sm:px-4 lg:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4">
          {/* Top-Left: Brand Mark */}
          <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
            <button
              onClick={() => onSelectTab('home')}
              className="flex items-center gap-2.5 shrink-0 cursor-pointer group"
            >
              <span className="brand-gem" />
              <span className="font-arena text-sm sm:text-base lg:text-lg font-black text-[#f3dc8f] tracking-[0.09em] drop-shadow-[0_1px_0_#000] group-hover:text-[#fff2c2] transition-colors">
                MY MTG COLLECTION
              </span>
            </button>
          </div>

          {/* Right/Center Nav Links (Desktop / Tablet) */}
          <nav className="hidden md:flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onSelectTab(item.id)}
                  className={`px-3 lg:px-3.5 py-1.5 rounded-[3px] flex items-center gap-2 font-arena text-xs font-bold tracking-wider transition-all cursor-pointer shrink-0 border ${
                    active
                      ? 'bg-gradient-to-b from-[#fff0b8] via-[#c9a24a] to-[#a07a28] text-[#2a1c0d] border-[#6b4c14] shadow-[inset_0_1px_0_rgba(255,255,255,.45),0_1px_3px_rgba(0,0,0,.45)]'
                      : 'border-transparent text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-[#5c3a1c]/60 hover:border-[#6e5018]'
                  }`}
                >
                  <span className={active ? 'text-[#2a1c0d]' : 'text-[#c9a24a]'}>
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] leading-none ${
                        active
                          ? 'bg-[#2a1c0d] text-[#f3dc8f]'
                          : 'bg-[#1f130a] text-[#f3dc8f] border border-[#6e5018]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Mobile Bottom Tab Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t-2 border-[#6e5018] bg-gradient-to-b from-[#3b2413] to-[#1f130a] pb-safe">
        <div className="grid grid-cols-8 h-14">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                  active ? 'text-[#f3dc8f]' : 'text-[#d8c49a]'
                }`}
              >
                {active && (
                  <span className="absolute top-0 left-3 right-3 h-[2px] bg-[#f3dc8f]" />
                )}
                <div className="relative">
                  {item.icon}
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="absolute -top-1.5 -right-3 px-1 min-w-[16px] h-4 flex items-center justify-center rounded-[2px] text-[9px] font-mono-num font-bold bg-[#c9a24a] text-[#2a1c0d] border border-[#5a4012]">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span className="font-arena text-[9px] font-bold tracking-wider">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
};
