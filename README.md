# My MTG Collection

A local-first **Magic: The Gathering** collection manager, smart card scanner, and Commander deck-building studio built with React, TypeScript, Vite, Express, and Electron.

Works as a desktop app (Windows, macOS, Linux) or as a mobile-friendly web app on your local network.

## Features

- **Collection Manager & Per-Copy Cost Tracking**
  - Track exact printings (non-foil & foil), market prices synced from Scryfall / Card Kingdom, and individual **What I Paid** prices per copy with automatic Gain/Loss reporting.
  - Precon / bulk cost splitting, Sell Picker for spare cards not in physical decks, and one-click JSON vault backup & restore.
- **Smart Card Scanner (100% Local Vision & OCR)**
  - **Moss Machine RGB-DCT pHash + OCR Engine:** Index sets into a local IndexedDB perceptual-hash database for instant exact-printing recognition (including basic lands), plus 2-line bottom collector code (`#267/269` + `AKH`) OCR & manual lookup — completely free with no cloud AI keys required.
  - **Camera Calibration:** Built-in webcam calibration check for resolution, brightness, sharpness, and card framing.
  - **Bulk Lot & Single Card Modes:** Scan a stack of cards and split a single bulk purchase price evenly across every card in the lot.
- **Commander Deck Studio (Physical & What-If Playground)**
  - Separate **Physical Decks** (strictly tracks copies you own across decks) and **What-If Playground Decks** (freely experiment with any card, view live added/cut diffs, and selectively apply owned edits back to your physical deck).
  - **Deck Combos Finder (All Decks):** Powered by Commander Spellbook — view complete combos already assembled in your deck and 1-card-away color-legal combos with 1-click Add or Want List actions.
  - **What-If Deck Optimizer:** Audits Commander deck health (Lands, Ramp, Card Draw, Removal, Board Wipes, Protection, Mana Curve, and Mana Pip vs. Source balance), surfaces `$0` upgrades you already own, 1-card combo upgrades, Commander-synergy Scryfall/EDHREC suggestions, and top-heavy cut candidates.
  - **Bracket & Salt Estimator, Token Scanner, and Archidekt Import/Export.**
- **Commander Search & Want List**
  - Search all of Scryfall with WUBRG color-identity, mana value, rarity, and type filters.
  - Organize cards you want by priority and target deck with seller cart formatting.
- **Mobile-Friendly UI**
  - Responsive layouts, safe-area mobile bottom navigation bar, touch-friendly modals, and horizontal scroll containers for phones and tablets.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 18+ (20+ recommended)

### Install & Run (Web / Dev Mode)

```bash
npm install
npm run dev
```

- Frontend dev server: `http://localhost:5173`
- Local Express API server: `http://localhost:3001`

### Production Build & Run

```bash
npm run build
npm start
```

### Run as Desktop App (Electron)

```bash
npm run build
npm run desktop
```

### Package Standalone Desktop Installers

```bash
npm run dist:win    # Windows (NSIS + Portable)
npm run dist:mac    # macOS (DMG + ZIP)
npm run dist:linux  # Linux (AppImage + DEB)
```

### Virtual Battle Arena (Optional Sidecar — Forge AI & Human)

Pit your **Physical Decks** and **What-If Decks** against each other or against **Forge AI** (or pilot them yourself as **Human**) on a live rules-enforced tabletop inside **Decks → Battle Arena** (or **Battle** inside any deck).

- Uses a pinned, one-time local installation of **Java 21 + Forge 2.0.16** (`arena/vendor/`, gitignored — **never auto-updates** after initial setup).
- External AI agent seats are disabled by default; only **Human** and **Forge AI** seats are enabled.
- Served automatically under `/arena/` through the Express server (so it shares your `VAULT_PASSWORD` login with no extra exposed port).

**Linux / Nginx Server:**
```bash
# 1. One-time download of pinned JDK 21 + Forge 2.0.16 (~500 MB) & compile
bash arena/scripts/setup.sh

# 2. Run as a local sidecar alongside mtg-collection (binds to 127.0.0.1:8080)
pm2 start arena/scripts/run.sh --name mtg-arena
```
*(In your Nginx `location /` block proxying to `mtg-collection`, set `proxy_read_timeout 120s;` so Forge deck loading and human-seat long-polling never time out.)*

**Windows Local:**
```powershell
npm run arena:setup   # one-time download (skipped automatically if Forge is already installed)
npm run arena:start   # starts sidecar on 127.0.0.1:8080
```

### Deploy as Your Personal Website (Render, Railway, Fly.io, or Docker)

This repo includes a production [Dockerfile](./Dockerfile) and [render.yaml](./render.yaml) ready for single-user personal hosting over HTTPS (so the mobile Camera Scanner works on your phone too):

1. Connect this GitHub repo to **Render**, **Railway**, **Fly.io**, or any Docker host.
2. Attach a **persistent disk/volume** mounted at `/var/data` (so `vault.json` survives redeploys) and set `VAULT_DATA_DIR=/var/data`.
3. Set `VAULT_PASSWORD=<your-password>` in your host's environment variables to lock the entire site with built-in HTTP Basic Auth (leave it unset when running locally).
4. Once live, open **Collection → Import / Tools → Restore Vault Backup** to upload your local `vault.json` backup.

## Project Structure

```text
├── assets/                 # App icons (.ico, .png)
├── electron/               # Electron desktop wrapper
├── scripts/                # Platform launchers & Windows shortcut creator
├── server/                 # Local Express API (vault persistence, Scryfall, Spellbook, Archidekt)
└── src/
    ├── components/
    │   ├── common/         # TopNav, ManaCost, ArenaFilterBar, PaidCostDialog
    │   ├── collection/     # CardModal, PreconCostModal, SellListModal
    │   ├── deck/           # DeckGallery, DeckStatsPanel, DeckCombosModal, DeckOptimizerModal, ...
    │   └── scanner/        # CameraScannerModal (local vision + OCR)
    ├── utils/              # MTG stats/rules, card vision, Moss RGB-DCT pHash, seller exports
    └── views/              # HomeView, CollectionView, DecksView, ExplorerView, WantListView
```

## Privacy & Local Storage

- Your collection, decks, and want list are stored locally in `data/vault.json` (excluded from git via `.gitignore`).
- No account, API keys, or cloud sync are required.

## Legal Notice

Magic: The Gathering is a trademark of Wizards of the Coast LLC. This project is an unofficial fan tool and is not affiliated with, endorsed, sponsored, or specifically approved by Wizards of the Coast. Card data and pricing are provided by [Scryfall](https://scryfall.com/), [Commander Spellbook](https://commanderspellbook.com/), and [Archidekt](https://archidekt.com/).

## License

[MIT](./LICENSE)
