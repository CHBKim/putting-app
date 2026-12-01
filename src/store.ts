// Step 4-3: putts saved on the phone (IndexedDB). Nothing leaves the device.
// If the browser blocks storage (e.g. some private modes) it falls back to
// memory for this visit and says so.
import type { PuttRecord } from './stats';

const DB = 'putting-app';
const STORE = 'putts';

let memory: PuttRecord[] | null = null; // fallback when IndexedDB is unavailable
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      s.createIndex('session', 'sessionId');
      s.createIndex('at', 'at');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r.result);
    t.onerror = () => reject(t.error);
  }));
}

/** true when putts are kept only until the page closes */
export function memoryOnly(): boolean { return memory !== null; }

export async function addPutt(r: PuttRecord): Promise<void> {
  if (memory) { memory.push({ ...r, id: memory.length + 1 }); return; }
  try { await tx('readwrite', (s) => s.add(r)); } catch { memory = [{ ...r, id: 1 }]; }
}

export async function allPutts(): Promise<PuttRecord[]> {
  if (memory) return [...memory];
  try {
    const rs = await tx<PuttRecord[]>('readonly', (s) => s.getAll());
    return rs.sort((a, b) => a.at - b.at);
  } catch { memory = []; return []; }
}

export async function clearPutts(): Promise<void> {
  if (memory) { memory = []; return; }
  await tx('readwrite', (s) => s.clear());
}

/** Delete the putts of one practice (the reset button). */
export async function deleteSession(sessionId: string): Promise<void> {
  if (memory) { memory = memory.filter((r) => r.sessionId !== sessionId); return; }
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    const req = t.objectStore(STORE).index('session').openCursor(IDBKeyRange.only(sessionId));
    req.onsuccess = () => { const c = req.result; if (c) { c.delete(); c.continue(); } };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
