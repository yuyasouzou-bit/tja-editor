/**
 * 開いている1つの tja 文書。
 *
 * - 文章（CodeMirror の EditorState）が「正本」。テキスト欄での入力も、レーンエディタでの編集も、
 *   すべてこの文章への変更（トランザクション）として行う。Undo/Redo の履歴も1本。
 * - 解析結果・時刻計算は文章から作り直す（キャッシュする）。
 */
import { EditorState, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state';
import { SourceFile } from '../core/sourcefile';
import { parseTja, type ParsedTja } from '../core/parser';
import { computeTiming, type CompatMode, type TimedChart } from '../core/timing';
import { Emitter } from './emitter';

let nextId = 1;

function makeKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

export interface DocumentEvents extends Record<string, unknown> {
  change: readonly Transaction[];
  selection: EditorState;
  course: void;
  saved: void;
}

export class EditorDocument {
  readonly id = `doc${nextId++}`;
  /** 自動保存の名前（ブラウザを閉じても同じ） */
  key: string = makeKey();
  name: string;
  source: SourceFile;
  fileHandle: FileSystemFileHandle | null = null;
  dirHandle: FileSystemDirectoryHandle | null = null;
  state: EditorState;
  version = 0;
  /** 最後に保存（または読み込み）したときの文章 */
  savedText: string;
  /** 表示中のコース（parsed.sections の番号）・譜面ブロック・分岐 */
  sectionIndex = 0;
  chartIndex = 0;
  branch = 0;
  /** 曲の音声 */
  audioName: string | null = null;
  audioBuffer: AudioBuffer | null = null;
  /** ほかのタブに切り替えたときの再生位置（戻ってきたらそこから） */
  lastTime: number | null = null;
  readonly events = new Emitter<DocumentEvents>();

  private viewSink: ((trs: readonly Transaction[]) => void) | null = null;
  private _text: string | null = null;
  private _lines: string[] | null = null;
  private _parsed: ParsedTja | null = null;
  private timingCache = new Map<string, TimedChart>();

  constructor(name: string, source: SourceFile, extensions: Extension) {
    this.name = name;
    this.source = source;
    this.savedText = source.text;
    this.state = EditorState.create({ doc: source.text, extensions });
    this.pickDefaultCourse();
  }

  /** テキスト欄（EditorView）をつなぐ。変更は view にも流す */
  attachView(sink: (trs: readonly Transaction[]) => void): void {
    this.viewSink = sink;
  }

  detachView(sink: (trs: readonly Transaction[]) => void): void {
    if (this.viewSink === sink) this.viewSink = null;
  }

  dispatchTransactions(trs: readonly Transaction[]): void {
    if (trs.length === 0) return;
    const before = this.state;
    this.state = trs[trs.length - 1].state;
    this.viewSink?.(trs);
    const docChanged = trs.some((t) => t.docChanged);
    if (docChanged) {
      this.version++;
      this._text = null;
      this._lines = null;
      this._parsed = null;
      this.timingCache.clear();
      this.clampCourse();
      this.events.emit('change', trs);
    }
    if (!before.selection.eq(this.state.selection) || docChanged) this.events.emit('selection', this.state);
  }

  dispatch(spec: TransactionSpec): void {
    this.dispatchTransactions([this.state.update(spec)]);
  }

  get text(): string {
    return (this._text ??= this.state.doc.toString());
  }

  get lines(): string[] {
    return (this._lines ??= this.text.split('\n'));
  }

  get parsed(): ParsedTja {
    return (this._parsed ??= parseTja(this.text));
  }

  get dirty(): boolean {
    return this.text !== this.savedText;
  }

  /** 表示中のコースの時刻計算 */
  timing(compat: CompatMode | 'auto'): TimedChart | null {
    const p = this.parsed;
    const sec = p.sections[this.sectionIndex];
    if (!sec || !sec.charts[this.chartIndex]) return null;
    return this.timingFor(this.sectionIndex, this.chartIndex, compat);
  }

  timingFor(sectionIndex: number, chartIndex: number, compat: CompatMode | 'auto'): TimedChart | null {
    const p = this.parsed;
    const sec = p.sections[sectionIndex];
    if (!sec || !sec.charts[chartIndex]) return null;
    const key = `${sectionIndex}/${chartIndex}/${compat}`;
    let t = this.timingCache.get(key);
    if (!t) {
      t = computeTiming(p, sec, chartIndex, compat === 'auto' ? {} : { compat, forceCompat: true });
      this.timingCache.set(key, t);
    }
    return t;
  }

  setCourse(sectionIndex: number, chartIndex = 0): void {
    this.sectionIndex = sectionIndex;
    this.chartIndex = chartIndex;
    this.clampCourse();
    this.events.emit('course', undefined);
  }

  setBranch(b: number): void {
    this.branch = Math.max(0, Math.min(2, b));
    this.events.emit('course', undefined);
  }

  markSaved(text: string, source?: SourceFile): void {
    this.savedText = text;
    if (source) this.source = source;
    this.events.emit('saved', undefined);
  }

  /** 最初はいちばん難しいコース（おに・裏）を表示する */
  private pickDefaultCourse() {
    const secs = this.parsed.sections;
    let best = 0;
    let bestScore = -1;
    secs.forEach((s, i) => {
      if (s.charts.length === 0) return;
      const score = s.difficulty === 4 ? 10 : s.difficulty === 3 ? 9 : s.difficulty;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    this.sectionIndex = best;
    this.chartIndex = 0;
  }

  private clampCourse() {
    const secs = this.parsed.sections;
    if (this.sectionIndex >= secs.length) this.sectionIndex = Math.max(0, secs.length - 1);
    const charts = secs[this.sectionIndex]?.charts.length ?? 0;
    if (this.chartIndex >= charts) this.chartIndex = Math.max(0, charts - 1);
  }
}
