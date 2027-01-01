/**
 * ファイルを開く・保存する。
 * - Windows の Chrome / Edge: ファイルやフォルダを直接開いて保存できる（File System Access API）。
 * - iPad の Safari など: ファイルを選んで開き、保存はダウンロード（「ファイル」アプリに入る）。
 */

interface OpenPickerOptions {
  multiple?: boolean;
  types?: { description: string; accept: Record<string, string[]> }[];
  excludeAcceptAllOption?: boolean;
  id?: string;
}
interface SavePickerOptions {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
  id?: string;
  startIn?: FileSystemHandle;
}
interface FsWindow {
  showOpenFilePicker?: (o?: OpenPickerOptions) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o?: SavePickerOptions) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (o?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
}
type PermissionHandle = FileSystemHandle & {
  queryPermission?: (o: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
};

/**
 * iPhone・iPad か（iPad の Safari は Mac と名乗るので、タッチできるかでも見分ける）。
 */
export const isIos = (n: { userAgent: string; platform?: string; maxTouchPoints?: number } = navigator) =>
  /iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === 'MacIntel' && (n.maxTouchPoints ?? 0) > 1);

const fsw = (): FsWindow => window as unknown as FsWindow;

export const canOpenDirect = () => typeof fsw().showOpenFilePicker === 'function';
export const canSaveDirect = () => typeof fsw().showSaveFilePicker === 'function';
export const canOpenFolder = () => typeof fsw().showDirectoryPicker === 'function';

export const AUDIO_EXT = ['.ogg', '.mp3', '.wav', '.m4a', '.opus', '.flac'];
const TJA_TYPES = [{ description: 'tja 譜面', accept: { 'text/plain': ['.tja'] } }];

export interface OpenedFile {
  name: string;
  bytes: Uint8Array;
  handle: FileSystemFileHandle | null;
  file: File;
}

export interface OpenedSet {
  tjas: OpenedFile[];
  /** 一緒に選ばれた音声ファイル（名前 → File） */
  audios: Map<string, File>;
  dir: FileSystemDirectoryHandle | null;
}

export const isTja = (name: string) => name.toLowerCase().endsWith('.tja');
export const isAudio = (name: string) => AUDIO_EXT.some((e) => name.toLowerCase().endsWith(e));

async function readFile(file: File, handle: FileSystemFileHandle | null): Promise<OpenedFile> {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), handle, file };
}

/** File の一覧（ドラッグ＆ドロップや input で選んだもの）をまとめる */
export async function collectFiles(files: Iterable<File>, handles?: (FileSystemFileHandle | null)[]): Promise<OpenedSet> {
  const set: OpenedSet = { tjas: [], audios: new Map(), dir: null };
  let i = 0;
  for (const f of files) {
    const h = handles?.[i] ?? null;
    i++;
    if (isTja(f.name)) set.tjas.push(await readFile(f, h));
    else if (isAudio(f.name)) set.audios.set(f.name, f);
  }
  return set;
}

/**
 * input type=file の accept（iPhone・iPad の Safari など、showOpenFilePicker がないときに使う）。
 * - tja: 何も指定しない。iOS は accept を「知っているファイルの種類」に置きかえるので、
 *   .tja のような知らない拡張子を書くと、ファイル選択の画面で tja が灰色になって選べない。
 *   すべてのファイルを選べるようにして、読み込むときに拡張子で tja と音声を分ける（collectFiles）。
 * - audio: 音声の種類は iOS も知っているので、今まで通り絞りこむ。
 */
export function inputAccept(kind: 'tja' | 'audio'): string {
  return kind === 'tja' ? '' : AUDIO_EXT.join(',') + ',audio/*';
}

/** input type=file で選ぶ（iPad など） */
function pickWithInput(accept: string, multiple: boolean, directory = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (accept) input.accept = accept;
    input.multiple = multiple;
    if (directory) (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.style.display = 'none';
    document.body.append(input);
    input.addEventListener('change', () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    input.click();
  });
}

/** tja（と音声）を選んで開く */
export async function pickTja(): Promise<OpenedSet | null> {
  const w = fsw();
  // iOS では拡張機能などが showOpenFilePicker を足していても使わない（.tja で絞りこむと灰色になるため）
  if (w.showOpenFilePicker && !isIos()) {
    let handles: FileSystemFileHandle[];
    try {
      handles = await w.showOpenFilePicker({
        id: 'tja',
        multiple: true,
        types: [{ description: 'tja 譜面と音声', accept: { 'text/plain': ['.tja'], 'audio/*': AUDIO_EXT } }],
      });
    } catch {
      return null; // キャンセル
    }
    const files = await Promise.all(handles.map((h) => h.getFile()));
    return collectFiles(files, handles);
  }
  const files = await pickWithInput(inputAccept('tja'), true);
  if (files.length === 0) return null;
  return collectFiles(files);
}

/** 曲のフォルダを開く（tja と音声をまとめて読む） */
export async function pickFolder(): Promise<OpenedSet | null> {
  const w = fsw();
  if (w.showDirectoryPicker) {
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await w.showDirectoryPicker({ id: 'song', mode: 'readwrite' });
    } catch {
      return null;
    }
    const set: OpenedSet = { tjas: [], audios: new Map(), dir };
    for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (h.kind !== 'file') continue;
      const fh = h as FileSystemFileHandle;
      if (isTja(name)) set.tjas.push(await readFile(await fh.getFile(), fh));
      else if (isAudio(name)) set.audios.set(name, await fh.getFile());
    }
    set.tjas.sort((a, b) => a.name.localeCompare(b.name));
    return set;
  }
  const files = await pickWithInput('', true, true);
  if (files.length === 0) return null;
  return collectFiles(files);
}

export async function pickAudio(): Promise<File | null> {
  const w = fsw();
  if (w.showOpenFilePicker) {
    try {
      const [h] = await w.showOpenFilePicker({ id: 'audio', types: [{ description: '曲の音声', accept: { 'audio/*': AUDIO_EXT } }] });
      return await h.getFile();
    } catch {
      return null;
    }
  }
  const [f] = await pickWithInput(inputAccept('audio'), false);
  return f ?? null;
}

/** WAVE: の名前に合う音声を探す（大文字小文字は区別しない） */
export function findAudio(audios: Map<string, File>, wave: string | undefined): File | null {
  if (audios.size === 0) return null;
  if (wave) {
    const want = wave.trim().toLowerCase();
    for (const [name, f] of audios) if (name.toLowerCase() === want) return f;
  }
  return audios.size === 1 ? [...audios.values()][0] : null;
}

/** フォルダから WAVE の音声を読む */
export async function findAudioInDir(dir: FileSystemDirectoryHandle, wave: string | undefined): Promise<File | null> {
  if (!wave) return null;
  try {
    const h = await dir.getFileHandle(wave.trim());
    return await h.getFile();
  } catch {
    const want = wave.trim().toLowerCase();
    for await (const [name, h] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      if (h.kind === 'file' && name.toLowerCase() === want) return (h as FileSystemFileHandle).getFile();
    }
    return null;
  }
}

export async function ensurePermission(h: FileSystemHandle, mode: 'read' | 'readwrite'): Promise<boolean> {
  const ph = h as PermissionHandle;
  if (!ph.queryPermission) return true;
  if ((await ph.queryPermission({ mode })) === 'granted') return true;
  return (await ph.requestPermission?.({ mode })) === 'granted';
}

async function writeHandle(h: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const w = await (h as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
  await w.write(bytes as unknown as BufferSource);
  await w.close();
}

/**
 * 別名保存の画面を最初に開く場所。
 * - Songs フォルダを開いていないとき：開いたファイル（なければ開いたフォルダ）の場所。
 * - 開いているとき：譜面が Songs の中のものならその曲のフォルダ、ほかは Songs フォルダ。
 */
export async function saveStart(
  file: FileSystemFileHandle | null,
  dir: FileSystemDirectoryHandle | null,
  songs: FileSystemDirectoryHandle | null,
): Promise<FileSystemHandle | null> {
  const own = file ?? dir;
  if (!songs || !own) return songs ?? own;
  try {
    return (await songs.resolve(own)) ? own : songs;
  } catch {
    return songs;
  }
}

/** 別名で保存。保存先のファイルを返す（ダウンロードのときは null） */
export async function saveAs(
  name: string,
  bytes: Uint8Array,
  startIn?: FileSystemHandle | null,
  beforeWrite?: (h: FileSystemFileHandle) => Promise<void>,
): Promise<{ handle: FileSystemFileHandle | null; name: string } | null> {
  const w = fsw();
  if (w.showSaveFilePicker) {
    let h: FileSystemFileHandle;
    try {
      h = await w.showSaveFilePicker({ suggestedName: name, types: TJA_TYPES, id: 'tja', ...(startIn ? { startIn } : {}) });
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
      throw e;
    }
    await beforeWrite?.(h);
    await writeHandle(h, bytes);
    return { handle: h, name: h.name };
  }
  download(name, bytes);
  return { handle: null, name };
}

export function download(name: string, bytes: Uint8Array): void {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 上書き保存。先に今のファイルの中身をバックアップする:
 * - ブラウザの中（いつでも）
 * - フォルダを開いているときは、そのフォルダの `_tja-editor-backup` にも
 */
export async function overwrite(
  handle: FileSystemFileHandle,
  dir: FileSystemDirectoryHandle | null,
  bytes: Uint8Array,
  backupToBrowser: (name: string, bytes: Uint8Array) => Promise<void>,
): Promise<{ backupFile: string | null }> {
  if (!(await ensurePermission(handle, 'readwrite'))) throw new Error('ファイルへの書き込みが許可されませんでした');
  const old = new Uint8Array(await (await handle.getFile()).arrayBuffer());
  await backupToBrowser(handle.name, old);
  let backupFile: string | null = null;
  if (dir) {
    try {
      const bdir = await dir.getDirectoryHandle('_tja-editor-backup', { create: true });
      const dot = handle.name.lastIndexOf('.');
      const base = dot > 0 ? handle.name.slice(0, dot) : handle.name;
      backupFile = `${base}.${stamp()}.tja`;
      const bh = await bdir.getFileHandle(backupFile, { create: true });
      await writeHandle(bh, old);
      backupFile = `_tja-editor-backup/${backupFile}`;
    } catch {
      backupFile = null;
    }
  }
  await writeHandle(handle, bytes);
  return { backupFile };
}
