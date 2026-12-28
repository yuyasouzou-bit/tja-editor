/**
 * 「差分」のウィンドウ。今の譜面と、別の版（保存した時・ほかのタブ・選んだファイル）を行ごとに比べる。
 * 変わった所をクリックするとその行へ移り、「戻す」でその所だけ元の版に戻せる（Ctrl+Z で取り消せる）。
 */
import type { Workspace } from '../editor/workspace';
import type { EditorDocument } from '../editor/document';
import { SourceFile } from '../core/sourcefile';
import { BRANCH_NAMES } from '../core/timing';
import { courseName } from '../check/chartCheck';
import { diffHunks, locateLine, revertChange, type DiffHunk } from '../core/diff';
import { pickTja } from '../io/files';

export interface DiffHooks {
  /** その行へ移る（コース・分岐も切り替える） */
  jump(line: number, section: number, chart: number, branch: number): void;
}

/** 比べる相手 */
type Base = { kind: 'saved' } | { kind: 'doc'; id: string } | { kind: 'file'; name: string; text: string };

/** 一度に描く変更のまとまりの数（多すぎると重いので） */
const MAX_SHOWN = 300;

export class DiffPanel {
  readonly element: HTMLElement;
  private readonly baseSel: HTMLSelectElement;
  private readonly summary: HTMLElement;
  private readonly list: HTMLElement;
  private base: Base = { kind: 'saved' };
  private files: { name: string; text: string }[] = [];
  private ignoreSpace = false;
  private timer = 0;
  /** 最後に比べた結果（テスト用） */
  hunks: DiffHunk[] = [];
  /** 比べたときの譜面の版（その後に書き換わったら、戻す前に比べ直す） */
  private version = -1;

  constructor(
    private readonly ws: Workspace,
    private readonly hooks: DiffHooks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'check-panel diff-panel';
    const bar = document.createElement('div');
    bar.className = 'check-bar';
    const label = document.createElement('span');
    label.textContent = '比べる相手';
    label.className = 'check-opt';
    this.baseSel = document.createElement('select');
    this.baseSel.title = '今の譜面と比べる版';
    this.baseSel.addEventListener('change', () => void this.onSelect());
    const sp = document.createElement('label');
    sp.className = 'check-opt';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => {
      this.ignoreSpace = cb.checked;
      this.refresh();
    });
    sp.title = '行の前後の空白・タブの違いは、変わっていないことにする';
    sp.append(cb, ' 前後の空白を無視');
    this.summary = document.createElement('span');
    this.summary.className = 'check-summary';
    bar.append(label, this.baseSel, sp, this.summary);
    this.list = document.createElement('div');
    this.list.className = 'check-list';
    this.element.append(bar, this.list);

    ws.events.on('active', () => this.refresh());
    ws.events.on('docs', () => this.refresh());
    ws.events.on('saved', () => this.refresh());
    ws.events.on('change', () => this.queue());
    this.refresh();
  }

  private queue() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), 500);
  }

  private fillSelect() {
    const doc = this.ws.active;
    const sel = this.baseSel;
    sel.replaceChildren();
    const add = (value: string, text: string) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.append(o);
    };
    add('saved', '保存した（開いた）時');
    for (const d of this.ws.docs) if (d !== doc) add(`doc:${d.id}`, `タブ: ${d.name}`);
    this.files.forEach((f, i) => add(`file:${i}`, `ファイル: ${f.name}`));
    add('pick', 'ファイルを選ぶ…');
    const cur = this.base;
    let v = 'saved';
    if (cur.kind === 'doc' && this.ws.docs.some((d) => d.id === cur.id && d !== doc)) v = `doc:${cur.id}`;
    else if (cur.kind === 'file') v = `file:${this.files.findIndex((f) => f.text === cur.text)}`;
    else this.base = { kind: 'saved' };
    sel.value = v;
  }

  private async onSelect() {
    const v = this.baseSel.value;
    this.baseSel.blur();
    if (v === 'pick') {
      const set = await pickTja();
      const f = set?.tjas[0];
      if (f) {
        const src = SourceFile.fromBytes(f.bytes, { asciiDefault: this.ws.settings.defaultEncoding });
        const item = { name: f.name, text: src.text };
        this.files.unshift(item);
        if (this.files.length > 5) this.files.pop();
        this.base = { kind: 'file', ...item };
      } else if (set) this.ws.toast('tja ファイルが選ばれていません（.tja のファイルを選んでください）', 'warn');
    } else if (v.startsWith('doc:')) this.base = { kind: 'doc', id: v.slice(4) };
    else if (v.startsWith('file:')) this.base = { kind: 'file', ...this.files[Number(v.slice(5))] };
    else this.base = { kind: 'saved' };
    this.refresh();
  }

  private baseText(doc: EditorDocument): string | null {
    const b = this.base;
    if (b.kind === 'saved') return doc.savedText;
    if (b.kind === 'file') return b.text;
    const other = this.ws.docs.find((d) => d.id === b.id);
    return other ? other.text : null;
  }

  refresh(): void {
    clearTimeout(this.timer);
    this.fillSelect();
    const doc = this.ws.active;
    this.list.replaceChildren();
    if (!doc) {
      this.hunks = [];
      this.summary.textContent = '';
      this.list.append(this.note('tja を開くと、保存した時やほかの版との違いをここに出します'));
      return;
    }
    const baseText = this.baseText(doc);
    if (baseText === null) {
      this.hunks = [];
      this.summary.textContent = '';
      return;
    }
    const norm = (s: string) => {
      const ls = s.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
      return this.ignoreSpace ? ls.map((l) => l.trim()) : ls;
    };
    const a = baseText.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
    const b = doc.lines;
    const hunks = diffHunks(norm(baseText), norm(doc.text));
    // 空白を無視したときも、見せるのは元の文字
    for (const h of hunks) for (const l of h.lines) l.text = l.kind === 'del' ? a[l.a] : b[l.b];
    this.hunks = hunks;
    this.version = doc.version;
    const adds = hunks.reduce((s, h) => s + h.lines.filter((l) => l.kind === 'add').length, 0);
    const dels = hunks.reduce((s, h) => s + h.lines.filter((l) => l.kind === 'del').length, 0);
    this.summary.textContent = hunks.length ? `${hunks.length} か所（＋${adds} 行・−${dels} 行）` : '';
    if (hunks.length === 0) {
      this.list.append(this.note(this.base.kind === 'saved' ? '保存した時から変わっていません' : '違いはありません'));
      return;
    }
    const p = doc.parsed;
    for (const h of hunks.slice(0, MAX_SHOWN)) this.list.append(this.renderHunk(doc, h, p));
    if (hunks.length > MAX_SHOWN) this.list.append(this.note(`ほかに ${hunks.length - MAX_SHOWN} か所あります（多いので省きました）`));
  }

  private renderHunk(doc: EditorDocument, h: DiffHunk, p: EditorDocument['parsed']): HTMLElement {
    const box = document.createElement('div');
    box.className = 'diff-hunk';
    const head = document.createElement('div');
    head.className = 'diff-head';
    const line = Math.min(h.bStart, Math.max(0, doc.lines.length - 1));
    const loc = locateLine(p, line);
    const parts: string[] = [];
    parts.push(loc.section < 0 ? 'ヘッダー' : courseName(p, loc.section, loc.chart));
    if (loc.measure > 0) parts.push(`${loc.measure}小節目`);
    if (loc.branch >= 0) parts.push(BRANCH_NAMES[loc.branch]);
    parts.push(`${line + 1}行`);
    const go = document.createElement('button');
    go.className = 'diff-go';
    go.textContent = parts.join(' ');
    go.title = 'クリックでその行へ移ります（小節は書かれた順の番号）';
    go.addEventListener('click', () => this.hooks.jump(line, loc.section, loc.chart, loc.branch));
    const revert = document.createElement('button');
    revert.className = 'diff-revert';
    revert.textContent = '戻す';
    revert.title = 'この所だけ、比べる相手の版の書き方に戻す（Ctrl+Z で取り消せます）';
    revert.addEventListener('click', () => this.revert(doc, h));
    head.append(go, revert);
    const body = document.createElement('div');
    body.className = 'diff-body';
    for (const l of h.lines) {
      const row = document.createElement('div');
      row.className = `diff-line ${l.kind}`;
      const mark = l.kind === 'add' ? '＋' : l.kind === 'del' ? '−' : '　';
      row.textContent = `${mark} ${l.text}`;
      body.append(row);
    }
    box.append(head, body);
    return box;
  }

  /** その所だけ相手の版に戻す */
  private revert(doc: EditorDocument, h: DiffHunk) {
    const baseText = this.baseText(doc);
    if (baseText === null || this.ws.active !== doc) return;
    if (doc.version !== this.version) {
      this.refresh();
      this.ws.toast('譜面が書き換わったので比べ直しました。もう一度押してください', 'warn');
      return;
    }
    const a = baseText.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
    const { from, to, insert } = revertChange(doc.text, a, h);
    doc.dispatch({ changes: { from, to, insert }, userEvent: 'input.revert' });
    this.ws.toast('その所を戻しました（Ctrl+Z で取り消せます）');
  }

  private note(text: string) {
    const d = document.createElement('div');
    d.className = 'check-note';
    d.textContent = text;
    return d;
  }
}
