// TabLens: tiny IndexedDB wrapper for the page-text index (background only).
(function (g) {
  const TL = (g.TL = g.TL || {});
  const DB_NAME = "tablens";
  const STORE = "pages";
  let dbPromise = null;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const os = db.createObjectStore(STORE, { keyPath: "url" });
            os.createIndex("fetchedAt", "fetchedAt");
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { dbPromise = null; reject(req.error); };
      });
    }
    return dbPromise;
  }

  function tx(mode, fn) {
    return open().then(
      (db) =>
        new Promise((resolve, reject) => {
          const t = db.transaction(STORE, mode);
          const os = t.objectStore(STORE);
          let out;
          Promise.resolve(fn(os, (v) => (out = v))).catch(reject);
          t.oncomplete = () => resolve(out);
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error);
        })
    );
  }

  const store = {
    get(url) {
      return tx("readonly", (os, set) => {
        const r = os.get(url);
        r.onsuccess = () => set(r.result || null);
      });
    },
    getMany(urls) {
      return tx("readonly", (os, set) => {
        const out = {};
        let left = urls.length;
        if (!left) return set(out);
        for (const u of urls) {
          const r = os.get(u);
          r.onsuccess = () => {
            if (r.result) out[u] = r.result;
            if (--left === 0) set(out);
          };
        }
      });
    },
    put(rec) {
      return tx("readwrite", (os) => { os.put(rec); });
    },
    // delete entries for URLs not currently open that are older than maxAgeMs
    purge(openUrls, maxAgeMs) {
      const keep = new Set(openUrls);
      const cutoff = Date.now() - maxAgeMs;
      return tx("readwrite", (os, set) => {
        let removed = 0;
        const req = os.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return set(removed);
          const v = cur.value;
          if (!keep.has(v.url) && v.fetchedAt < cutoff) { cur.delete(); removed++; }
          cur.continue();
        };
      });
    },
    clear() {
      return tx("readwrite", (os) => { os.clear(); });
    },
    count() {
      return tx("readonly", (os, set) => {
        const r = os.count();
        r.onsuccess = () => set(r.result);
      });
    },
  };

  TL.store = store;
})(typeof globalThis !== "undefined" ? globalThis : self);
