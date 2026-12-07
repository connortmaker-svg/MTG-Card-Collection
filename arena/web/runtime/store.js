// Durable storage for the host: card data cache, decks played here before, game records, counters. In the browser
// this is IndexedDB (it survives reloads and restarts); tests can install another backend with setBackend().

const DB_NAME = "mtg-agent-arena";
const STORES = ["cards", "decks", "games", "events", "meta"];

class MemoryBackend {
  constructor() { this.m = new Map(STORES.map((s) => [s, new Map()])); }
  async get(store, key) { return this.m.get(store).get(key); }
  async put(store, key, value) { this.m.get(store).set(key, value); }
  async del(store, key) { this.m.get(store).delete(key); }
  async all(store) { return [...this.m.get(store).entries()].map(([key, value]) => ({ key, value })); }
  async getMany(store, keys) { return keys.map((k) => this.m.get(store).get(k)); }
}

class IdbBackend {
  constructor() {
    this.db = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async tx(store, mode, f) {
    const db = await this.db;
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const os = t.objectStore(store);
      let out;
      Promise.resolve(f(os)).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  req(r) { return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); }
  async get(store, key) { return this.tx(store, "readonly", (os) => this.req(os.get(key))); }
  async put(store, key, value) { return this.tx(store, "readwrite", (os) => { os.put(value, key); }); }
  async del(store, key) { return this.tx(store, "readwrite", (os) => { os.delete(key); }); }
  async getMany(store, keys) { return this.tx(store, "readonly", (os) => Promise.all(keys.map((k) => this.req(os.get(k))))); }
  async all(store) {
    return this.tx(store, "readonly", async (os) => {
      const [keys, values] = await Promise.all([this.req(os.getAllKeys()), this.req(os.getAll())]);
      return keys.map((key, i) => ({ key, value: values[i] }));
    });
  }
}

let backend = null;
function be() {
  if (!backend) {
    try { backend = typeof indexedDB !== "undefined" ? new IdbBackend() : new MemoryBackend(); }
    catch { backend = new MemoryBackend(); }
  }
  return backend;
}

export function setBackend(b) { backend = b; }
export { MemoryBackend };

// a failing store never breaks a game: reads come back empty, writes are dropped
export const store = {
  async get(s, k) { try { return await be().get(s, k); } catch { return undefined; } },
  async put(s, k, v) { try { await be().put(s, k, v); } catch { /* storage full or blocked */ } },
  async del(s, k) { try { await be().del(s, k); } catch { /* ignore */ } },
  async all(s) { try { return await be().all(s); } catch { return []; } },
  async getMany(s, ks) { try { return await be().getMany(s, ks); } catch { return ks.map(() => undefined); } },
};
