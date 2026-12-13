/**
 * ブラウザ内の保存場所（IndexedDB）。自動保存とバックアップに使う。
 * 譜面はこの端末のブラウザの中だけに保存され、どこにも送られない。
 */
const DB_NAME = 'tja-editor';
const DB_VERSION = 3;

export interface AutosaveRecord {
  key: string;
  name: string;
  text: string;
  encoding: 'shift_jis' | 'utf-8';
  /** 読み込んだときのファイルの中身（触っていない行を1文字も変えずに保存するため） */
  originalBytes: Uint8Array;
  savedText: string;
  fileHandle?: FileSystemFileHandle | null;
  updatedAt: number;
}

export interface BackupRecord {
  id?: number;
  name: string;
  savedAt: number;
  bytes: Uint8Array;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('autosave')) db.createObjectStore('autosave', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('backups')) {
        const s = db.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
        s.createIndex('name', 'name');
      }
      if (!db.objectStoreNames.contains('sounds')) db.createObjectStore('sounds', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: 'autosave' | 'backups' | 'sounds' | 'handles', mode: IDBTransactionMode) {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export async function putAutosave(r: AutosaveRecord): Promise<void> {
  try {
    await wrap((await store('autosave', 'readwrite')).put(r));
  } catch (e) {
    // ファイルの扱い（handle）が保存できないブラウザでは handle なしで保存する
    if (r.fileHandle) await wrap((await store('autosave', 'readwrite')).put({ ...r, fileHandle: null }));
    else throw e;
  }
}

export async function deleteAutosave(key: string): Promise<void> {
  await wrap((await store('autosave', 'readwrite')).delete(key));
}

export async function listAutosaves(): Promise<AutosaveRecord[]> {
  const all = (await wrap((await store('autosave', 'readonly')).getAll())) as AutosaveRecord[];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

const MAX_BACKUPS_PER_NAME = 20;

export async function addBackup(name: string, bytes: Uint8Array): Promise<void> {
  const s = await store('backups', 'readwrite');
  await wrap(s.add({ name, savedAt: Date.now(), bytes } satisfies BackupRecord));
  // 古いものから消す（同じ名前で20個まで）
  const s2 = await store('backups', 'readwrite');
  const list = (await wrap(s2.index('name').getAll(name))) as BackupRecord[];
  list.sort((a, b) => a.savedAt - b.savedAt);
  for (let i = 0; i < list.length - MAX_BACKUPS_PER_NAME; i++) await wrap(s2.delete(list[i].id!));
}

export async function listBackups(): Promise<BackupRecord[]> {
  const all = (await wrap((await store('backups', 'readonly')).getAll())) as BackupRecord[];
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

// ---------------------------------------------------------------- ドン・カッの音（自分で選んだもの）

export interface SoundRecord {
  key: 'don' | 'ka';
  name: string;
  bytes: ArrayBuffer;
}

export async function putSound(r: SoundRecord): Promise<void> {
  await wrap((await store('sounds', 'readwrite')).put(r));
}

export async function deleteSound(key: 'don' | 'ka'): Promise<void> {
  await wrap((await store('sounds', 'readwrite')).delete(key));
}

export async function listSounds(): Promise<SoundRecord[]> {
  try {
    return (await wrap((await store('sounds', 'readonly')).getAll())) as SoundRecord[];
  } catch {
    return [];
  }
}

/** 前に選んだフォルダを覚えておく（次に開くときにもう一度選ばなくてよいように） */
export async function putHandle(key: string, handle: FileSystemHandle): Promise<void> {
  await wrap((await store('handles', 'readwrite')).put({ key, handle }));
}

export async function getHandle(key: string): Promise<FileSystemHandle | null> {
  const r = (await wrap((await store('handles', 'readonly')).get(key))) as { handle: FileSystemHandle } | undefined;
  return r?.handle ?? null;
}
