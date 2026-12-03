// Persistent Import History & Blueprint Library Store (IndexedDB + localStorage fallback)

window.HistoryStore = (() => {
  const DB_NAME = 'RedstoneBlueprintHistoryDB';
  const DB_VER = 1;
  const STORE = 'records';
  const LS_KEY = 'rbs_history_fallback_v1';

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function formatNow() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  async function readUserRecords() {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        return JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      } catch {
        return [];
      }
    }
  }

  async function writeUserRecord(rec) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      const all = await readUserRecords();
      const idx = all.findIndex(x => x.id === rec.id);
      if (idx >= 0) all[idx] = rec; else all.unshift(rec);
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(all.slice(0, 12)));
      } catch {}
    }
  }

  async function removeUserRecord(id) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      const all = (await readUserRecords()).filter(x => x.id !== id);
      try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch {}
    }
  }

  async function clearUserHistory() {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      try { localStorage.removeItem(LS_KEY); } catch {}
    }
  }

  // Returns merged list: user-imported records (newest first) + preloaded LibraryPresets
  async function listAll() {
    const userRecs = await readUserRecords();
    userRecs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const presets = (window.LibraryPresets || []).map(p => ({
      ...p,
      isPreset: true,
    }));

    // Avoid duplicating a preset if user saved edits under a different ID
    return [...userRecs, ...presets];
  }

  async function saveImportedSong({ id, song, fileName, settings, customEdits, measureCount, noteCount }) {
    const now = Date.now();
    const rec = {
      id: id || `hist_${now}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'song',
      isPreset: false,
      title: song.title || '未命名红石曲目',
      sourceType: song.sourceType || '已导入',
      fileName: fileName || '',
      savedAt: formatNow(),
      updatedAt: now,
      measureCount: measureCount || 0,
      noteCount: noteCount || 0,
      summary: `${measureCount || 0} 小节 · ${noteCount || 0} 音符盒 · ${Math.round(song.bpm || 120)} BPM`,
      song,
      settings: settings ? { ...settings } : null,
      customEdits: customEdits ? { ...customEdits } : {},
    };
    await writeUserRecord(rec);
    return rec;
  }

  async function updateRecordState(id, patch) {
    if (!id || id.startsWith('preset_')) return null;
    const all = await readUserRecords();
    const existing = all.find(x => x.id === id);
    if (!existing) return null;
    const updated = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    await writeUserRecord(updated);
    return updated;
  }

  return {
    listAll,
    saveImportedSong,
    updateRecordState,
    removeUserRecord,
    clearUserHistory,
  };
})();
