# Battle Arena (Browser-Native Ironsmith WebAssembly)

The Battle Arena runs entirely inside the browser via a Web Worker powered by the **Ironsmith** MTG rules engine compiled to WebAssembly (`ironsmith-wasm`).

- **No Java, no Forge, no separate sidecar daemon or systemd service** — Express serves `arena/web/` directly at `/arena/` behind your existing `VAULT_PASSWORD`.
- **One-time pinned download** (`ironsmith-wasm@1.0.4`, ~25 MB, stored in `arena/web/vendor/ironsmith/`, gitignored — never auto-updates after initial setup).
- **Human & Built-in AI only** — external agent seats and third-party PeerJS WebRTC brokering are disabled by default.

## Setup (One-Time)

```bash
npm run arena:setup
# or on Linux/macOS:
bash arena/scripts/setup.sh
```

Pass `--force` to reinstall.

## Attribution & License

- Tabletop UI & browser runtime adapted from [mtg_agent_arena (`ironsmith-browser`)](https://github.com/Coletronix/mtg_agent_arena/tree/ironsmith-browser).
- Rules engine: [ironsmith](https://github.com/Chiplis/ironsmith) (`ironsmith-wasm`, downloaded at setup time, available under AGPL-3.0 / non-commercial BSL).
