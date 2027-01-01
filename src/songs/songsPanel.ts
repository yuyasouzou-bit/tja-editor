/**
 * 「曲一覧」のウィンドウ。Songs フォルダを選ぶと、中の tja をジャンルごとに一覧にする。
 * 曲名で探して、クリックで開ける（同じフォルダの曲の音声も一緒に読む）。
 * フォルダの中身はこの端末の中で読むだけで、どこにも送らない。
 */
import type { Workspace } from '../editor/workspace';
import { SourceFile } from '../core/sourcefile';
import { canOpenFolder, ensurePermission, isAudio, isTja, type OpenedSet } from '../io/files';
import { getHandle, putHandle } from '../io/idb';
import { coursesLabel, foldForSearch, genreFromDef, readSongInfo, type SongInfo } from './songIndex';

export interface SongsHooks {
  open(set: OpenedSet): Promise<void>;
}

interface SongRow extends SongInfo {
  fileName: string;
  /** Songs から見たフォルダの道すじ（「01 Pop/千本桜」など） */
  folder: string;
  /** フォルダから決めたジャンル（box.def・genre.ini、無ければいちばん上のフォルダ名） */
  boxGenre: string;
  /** 探すための文字（曲名・サブタイトル・ファイル名・フォルダ名） */
  key: string;
  load(): Promise<OpenedSet>;
  handle: FileSystemFileHandle | null;
}

const MAX_ROWS = 400;
const HANDLE_KEY = 'songs-root';

type DirEntries = AsyncIterable<[string, FileSystemHandle]>;
const entriesOf = (d: FileSystemDirectoryHandle) => (d as unknown as { entries(): DirEntries }).entries();

export class SongsPanel {
  readonly element: HTMLElement;
  private readonly status: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly genreSel: HTMLSelectElement;
  private readonly list: HTMLElement;
  private readonly againBtn: HTMLButtonElement;
  private rows: SongRow[] = [];
  private scanning = 0;
  private busy = false;
  private rootName = '';

  constructor(
    private readonly ws: Workspace,
    private readonly hooks: SongsHooks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'check-panel songs-panel';
    const bar = document.createElement('div');
    bar.className = 'check-bar songs-bar';
    const pick = document.createElement('button');
    pick.textContent = 'Songs フォルダを選ぶ';
    pick.title = '太鼓の Songs フォルダ（ジャンルのフォルダが並んでいる所）を選ぶと、中の曲を一覧にします';
    pick.addEventListener('click', () => void this.pickRoot());
    this.againBtn = document.createElement('button');
    this.againBtn.hidden = true;
    this.againBtn.addEventListener('click', () => void this.reopen());
    this.search = document.createElement('input');
    this.search.type = 'search';
    this.search.placeholder = '曲名で探す';
    this.search.className = 'songs-search';
    this.search.addEventListener('input', () => this.render());
    // 文字を打っている間は、全体のショートカット（再生など）を効かせない
    this.search.addEventListener('keydown', (e) => e.stopPropagation());
    this.genreSel = document.createElement('select');
    this.genreSel.title = 'ジャンルでしぼる';
    this.genreSel.addEventListener('change', () => {
      this.genreSel.blur();
      this.render();
    });
    this.status = document.createElement('span');
    this.status.className = 'check-summary';
    bar.append(pick, this.againBtn, this.search, this.genreSel, this.status);
    this.list = document.createElement('div');
    this.list.className = 'check-list';
    this.element.append(bar, this.list);
    this.render();
    void this.loadRemembered();
  }

  /** 前に選んだフォルダがあれば、「前回のフォルダ」ボタンを出す */
  private async loadRemembered() {
    if (!canOpenFolder()) return;
    const h = (await getHandle(HANDLE_KEY).catch(() => null)) as FileSystemDirectoryHandle | null;
    if (!h) return;
    this.againBtn.textContent = `前回のフォルダ（${h.name}）`;
    this.againBtn.title = '前に選んだ Songs フォルダをもう一度読む（読む許可を聞かれたら「許可」を押してください）';
    this.againBtn.hidden = false;
    this.againBtn.onclick = null;
    this.remembered = h;
  }
  /** いま開いている Songs フォルダ（別名保存の画面を開く場所に使う） */
  root: FileSystemDirectoryHandle | null = null;
  private remembered: FileSystemDirectoryHandle | null = null;

  /** まだ曲を読んでいないか（読み込み直しても失うものがないか） */
  get isEmpty(): boolean {
    return !this.busy && this.rows.length === 0;
  }

  private async reopen() {
    const h = this.remembered;
    if (!h) return;
    if (!(await ensurePermission(h, 'readwrite'))) {
      this.ws.toast('フォルダを読む許可がありませんでした', 'warn');
      return;
    }
    await this.scanHandle(h);
  }

  private async pickRoot() {
    const w = window as unknown as { showDirectoryPicker?: (o?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle> };
    if (w.showDirectoryPicker) {
      let dir: FileSystemDirectoryHandle;
      try {
        dir = await w.showDirectoryPicker({ id: 'songs', mode: 'readwrite' });
      } catch {
        return;
      }
      await putHandle(HANDLE_KEY, dir).catch(() => {});
      void this.loadRemembered();
      await this.scanHandle(dir);
      return;
    }
    // iPad など：フォルダの中のファイルをまとめて選ぶ
    const files = await new Promise<File[]>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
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
    if (files.length) await this.scanFiles(files);
  }

  private begin(name: string): number {
    this.rows = [];
    this.rootName = name;
    this.busy = true;
    this.render();
    return ++this.scanning;
  }

  private progress(id: number) {
    if (id !== this.scanning) return;
    this.status.textContent = `読んでいます… ${this.rows.length} 曲`;
  }

  private finish(id: number) {
    if (id !== this.scanning) return;
    this.busy = false;
    this.rows.sort((a, b) => a.folder.localeCompare(b.folder, 'ja'));
    this.render();
    this.ws.toast(`${this.rootName} から ${this.rows.length} 曲を見つけました`);
  }

  private async scanHandle(root: FileSystemDirectoryHandle) {
    this.root = root;
    const id = this.begin(root.name);
    let last = performance.now();
    const walk = async (dir: FileSystemDirectoryHandle, path: string[], genre: string) => {
      const files: [string, FileSystemFileHandle][] = [];
      const dirs: [string, FileSystemDirectoryHandle][] = [];
      for await (const [name, h] of entriesOf(dir)) {
        if (id !== this.scanning) return;
        if (name.startsWith('.') || name.startsWith('_tja-editor-backup')) continue;
        if (h.kind === 'file') files.push([name, h as FileSystemFileHandle]);
        else dirs.push([name, h as FileSystemDirectoryHandle]);
      }
      let g = genre;
      for (const [name, h] of files) {
        const low = name.toLowerCase();
        if (low === 'box.def' || low === 'genre.ini') {
          const t = SourceFile.fromBytes(new Uint8Array(await (await h.getFile()).arrayBuffer())).text;
          g = genreFromDef(t) ?? g;
        }
      }
      if (!g && path.length > 0) g = path[0];
      for (const [name, h] of files) {
        if (!isTja(name)) continue;
        try {
          const file = await h.getFile();
          const text = SourceFile.fromBytes(new Uint8Array(await file.arrayBuffer()), { asciiDefault: this.ws.settings.defaultEncoding }).text;
          this.add(text, name, path, g, h, async () => {
            const f = await h.getFile();
            return { tjas: [{ name, bytes: new Uint8Array(await f.arrayBuffer()), handle: h, file: f }], audios: new Map(), dir };
          });
        } catch {
          // 読めないファイルは飛ばす
        }
        if (performance.now() - last > 120) {
          last = performance.now();
          this.progress(id);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      for (const [name, h] of dirs) await walk(h, [...path, name], g);
    };
    await walk(root, [], '');
    this.finish(id);
  }

  private async scanFiles(files: File[]) {
    const rel = (f: File) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).split('/');
    const rootName = rel(files[0])[0] ?? '';
    const id = this.begin(rootName);
    // フォルダごとに分ける（いちばん上は Songs そのもの）
    const byDir = new Map<string, File[]>();
    for (const f of files) {
      const parts = rel(f).slice(1, -1);
      const k = parts.join('/');
      if (!byDir.has(k)) byDir.set(k, []);
      byDir.get(k)!.push(f);
    }
    const genres = new Map<string, string>();
    const dirKeys = [...byDir.keys()].sort();
    for (const k of dirKeys) {
      for (const f of byDir.get(k)!) {
        const low = f.name.toLowerCase();
        if (low === 'box.def' || low === 'genre.ini') {
          const g = genreFromDef(SourceFile.fromBytes(new Uint8Array(await f.arrayBuffer())).text);
          if (g) genres.set(k, g);
        }
      }
    }
    const genreOf = (path: string[]) => {
      for (let i = path.length; i > 0; i--) {
        const g = genres.get(path.slice(0, i).join('/'));
        if (g) return g;
      }
      return path[0] ?? '';
    };
    let last = performance.now();
    for (const k of dirKeys) {
      const list = byDir.get(k)!;
      const path = k ? k.split('/') : [];
      const audios = new Map<string, File>();
      for (const f of list) if (isAudio(f.name)) audios.set(f.name, f);
      for (const f of list) {
        if (!isTja(f.name)) continue;
        if (id !== this.scanning) return;
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const text = SourceFile.fromBytes(bytes, { asciiDefault: this.ws.settings.defaultEncoding }).text;
          this.add(text, f.name, path, genreOf(path), null, async () => ({
            tjas: [{ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), handle: null, file: f }],
            audios,
            dir: null,
          }));
        } catch {
          // 読めないファイルは飛ばす
        }
        if (performance.now() - last > 120) {
          last = performance.now();
          this.progress(id);
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }
    this.finish(id);
  }

  private add(text: string, fileName: string, path: string[], boxGenre: string, handle: FileSystemFileHandle | null, load: () => Promise<OpenedSet>) {
    const info = readSongInfo(text);
    const folder = path.join('/');
    this.rows.push({
      ...info,
      fileName,
      folder,
      boxGenre: boxGenre || info.genre || '（ジャンルなし）',
      key: foldForSearch(`${info.title} ${info.subtitle} ${fileName} ${folder}`),
      load,
      handle,
    });
  }

  private async openRow(r: SongRow) {
    // もう開いているなら、そのタブに切り替える
    for (const d of this.ws.docs) {
      const h = d.fileHandle as (FileSystemFileHandle & { isSameEntry?(o: FileSystemHandle): Promise<boolean> }) | null;
      if (h && r.handle && h.isSameEntry && (await h.isSameEntry(r.handle))) {
        this.ws.setActive(d);
        return;
      }
    }
    try {
      await this.hooks.open(await r.load());
    } catch {
      this.ws.toast(`${r.fileName} を開けませんでした（フォルダの読む許可が切れたかもしれません。もう一度フォルダを選んでください）`, 'error');
    }
  }

  private render() {
    // ジャンルの選択肢
    const genres = [...new Set(this.rows.map((r) => r.boxGenre))];
    const cur = this.genreSel.value;
    this.genreSel.replaceChildren();
    const add = (v: string, t: string) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      this.genreSel.append(o);
    };
    add('', 'すべてのジャンル');
    for (const g of genres) add(g, g);
    this.genreSel.value = genres.includes(cur) ? cur : '';
    this.genreSel.hidden = genres.length === 0;

    this.list.replaceChildren();
    if (this.rows.length === 0) {
      this.status.textContent = '';
      this.list.append(
        this.note(
          this.busy
            ? '読んでいます…'
            : '「Songs フォルダを選ぶ」で太鼓の Songs フォルダを選ぶと、中の曲をここに並べます。曲名で探して、クリックで開けます（中身はこの端末の中で読むだけです）。',
        ),
      );
      return;
    }
    const q = foldForSearch(this.search.value);
    const g = this.genreSel.value;
    const hits = this.rows.filter((r) => (!g || r.boxGenre === g) && (!q || r.key.includes(q)));
    this.status.textContent = q || g ? `${hits.length} / ${this.rows.length} 曲` : `${this.rows.length} 曲`;
    let lastGenre = '';
    for (const r of hits.slice(0, MAX_ROWS)) {
      if (r.boxGenre !== lastGenre && !g) {
        lastGenre = r.boxGenre;
        const h = document.createElement('div');
        h.className = 'songs-genre';
        h.textContent = r.boxGenre;
        this.list.append(h);
      }
      const row = document.createElement('button');
      row.className = 'check-row songs-row';
      row.title = `${r.folder ? r.folder + '/' : ''}${r.fileName}\nクリックで開きます`;
      const t = document.createElement('span');
      t.className = 'check-msg';
      t.textContent = r.title || r.fileName;
      if (r.subtitle) {
        const s = document.createElement('span');
        s.className = 'songs-sub';
        s.textContent = ` ${r.subtitle}`;
        t.append(s);
      }
      const c = document.createElement('span');
      c.className = 'check-where songs-courses';
      c.textContent = coursesLabel(r.courses);
      row.append(t, c);
      row.addEventListener('click', () => void this.openRow(r));
      this.list.append(row);
    }
    if (hits.length > MAX_ROWS) this.list.append(this.note(`ほかに ${hits.length - MAX_ROWS} 曲あります。曲名で探すとしぼれます`));
    if (hits.length === 0) this.list.append(this.note('見つかりませんでした'));
  }

  private note(text: string) {
    const d = document.createElement('div');
    d.className = 'check-note';
    d.textContent = text;
    return d;
  }
}
