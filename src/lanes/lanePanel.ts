/**
 * レーンエディタのウィンドウ（PeepoDrumKit のような横向きのレーン）。
 *
 * - 横軸は時刻。上から 小節番号 / BPM / 拍子 / SCROLL / その他(DELAYなど) / ゴーゴー / 小節線 / ノーツ / 歌詞。
 * - 編集はすべて tja の文字の書き換え（ops.ts → edit.ts）として行う。テキスト欄・プレビューにすぐ反映され、
 *   Undo/Redo もテキスト欄と同じ1本の履歴になる。
 * - 編集の位置（カーソル）は再生位置と共有する。
 */
import { isolateHistory } from '@codemirror/commands';
import { MapMode, Transaction } from '@codemirror/state';
import { Emitter } from '../editor/emitter';
import { actionOf } from '../app/keys';
import { peaksOf, type Peaks } from '../audio/peaks';
import { hasOnsets, onsetsOf } from '../audio/onsets';
import type { Workspace } from '../editor/workspace';
import { BRANCH_NAMES, type TimedChart, type TimedEvent, type TimedEventType, type TimedNote } from '../core/timing';
import { BranchEditError, blockAtLine, branchBlocks, contentLine, makeBranchEdits, removeBranchEdits } from '../core/branches';
import { MeasureOpError, repeatEdits, resampleEdits } from '../core/measureOps';
import { BUILTIN_RHYTHMS, rhythmLabel, sanitizeRhythms, type Rhythm, type RhythmItem } from './rhythms';
import { EditError, editCommandArg, toOffsets, type TextEdit } from '../core/edit';
import { fracAdd, fracCmp, fracSub, ZERO, type Frac } from '../core/frac';
import { NoteKind } from '../core/notes';
import { formatTime, stateAtTime } from '../editor/query';
import { copyMarkers, cutMarkerEdits, deleteMarkerEdits, eventWhole, findPlaced, isCopyable, pasteMarkers, type MarkerItem } from './markers';
import { laneModel, notePos, posKey, type LaneModel, type Pos } from './model';
import { fitRowHeights } from './rowHeights';
import { buildLaneEdits, DEFAULT_BALLOON, type EditContext, type LaneChange, type NotePlace } from './ops';
import {
  EASE_LABELS,
  GimmickError,
  alternateScroll,
  ALTERNATE_UNIT_LABELS,
  type AlternateUnit,
  clearGimmicks,
  clearGimmicksOfNotes,
  eventPos,
  hispeedSection,
  keepVisualSpeed,
  modeAt,
  num,
  perNoteScroll,
  readScroll,
  reverseScroll,
  scrollAt,
  scrollCurve,
  scrollForVisual,
  scrollText,
  verticalScroll,
  visualBpm,
  type Ease,
} from '../gimmick/scrollOps';
import { bpmPointAt, ScrollMode } from '../core/timing';
import type { Complex } from '../core/numbers';
import type { ParsedTja } from '../core/parser';
import { themeColor } from '../ui/themeColors';

type FormField =
  | { kind: 'text'; key: string; label: string; value: string }
  | { kind: 'select'; key: string; label: string; value: string; options: [string, string][] }
  | { kind: 'check'; key: string; label: string; value: boolean }
  | { kind: 'info'; text: string; key?: string };

export const GRIDS = [4, 8, 12, 16, 24, 32, 48, 64, 96, 192] as const;

type Tool = 'select' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | 'erase';
const TOOLS: { id: Tool; label: string; title: string }[] = [
  { id: 'select', label: '選択', title: '選択（ドラッグで範囲選択・ノーツをつかんで移動）' },
  { id: '1', label: 'ドン', title: 'ドンを置く（同じものをクリックで消す）' },
  { id: '2', label: 'カッ', title: 'カッを置く' },
  { id: '3', label: '大ドン', title: '大ドンを置く' },
  { id: '4', label: '大カッ', title: '大カッを置く' },
  { id: '5', label: '連打', title: '連打（ドラッグで長さ）' },
  { id: '6', label: '大連打', title: '大連打（ドラッグで長さ）' },
  { id: '7', label: '風船', title: '風船（ドラッグで長さ。打数はBALLOONに自動で入る）' },
  { id: 'erase', label: '消しゴム', title: 'ノーツを消す（ドラッグでまとめて）' },
];

/** 段が低いときは、文字も小さくする */
const rowFont = (r: { h: number }) => `${Math.max(8, Math.min(11, r.h - 1))}px system-ui, sans-serif`;

type LaneId = 'ruler' | 'bpm' | 'measure' | 'scroll' | 'gimmick' | 'gogo' | 'barline' | 'notes' | 'branchview' | 'lyric' | 'wave';
interface Row {
  id: LaneId;
  label: string;
  y: number;
  h: number;
  /** 分岐の3段表示のとき、その段の分岐（0=普通 1=玄人 2=達人） */
  branch?: number;
}

const LANE_OF: Partial<Record<TimedEventType, LaneId>> = {
  bpm: 'bpm',
  measure: 'measure',
  scroll: 'scroll',
  hispeed: 'scroll',
  gogostart: 'gogo',
  gogoend: 'gogo',
  barlineon: 'barline',
  barlineoff: 'barline',
  lyric: 'lyric',
};
const laneOfEvent = (e: TimedEvent): LaneId => LANE_OF[e.type] ?? 'gimmick';

const LW = 64; // 左の見出しの幅

/** 色。多くはテーマ（styles.css の変数）で変わる */
const COL = {
  get bg() {
    return themeColor('--canvas-bg', '#16171c');
  },
  get head() {
    return themeColor('--canvas-bg2', '#1e1f26');
  },
  get laneA() {
    return themeColor('--lane-a', '#1b1c22');
  },
  get laneB() {
    return themeColor('--lane-b', '#202128');
  },
  get notesBg() {
    return themeColor('--lane-notes', '#23242c');
  },
  get measure() {
    return themeColor('--lane-measure', 'rgba(255,255,255,0.55)');
  },
  get beat() {
    return themeColor('--lane-beat', 'rgba(255,255,255,0.16)');
  },
  get grid() {
    return themeColor('--lane-grid', 'rgba(255,255,255,0.06)');
  },
  get text() {
    return themeColor('--canvas-text', '#d8d8e0');
  },
  get text2() {
    return themeColor('--canvas-text2', '#9a9aa8');
  },
  get don() {
    return themeColor('--note-don', '#f2492e');
  },
  get ka() {
    return themeColor('--note-ka', '#43b9d4');
  },
  get roll() {
    return themeColor('--note-roll', '#f6c018');
  },
  get balloon() {
    return themeColor('--note-balloon', '#f57f17');
  },
  get other() {
    return themeColor('--canvas-text2', '#9a9aa8');
  },
  get cursor() {
    return themeColor('--cursor', '#4fd6ff');
  },
  get playhead() {
    return themeColor('--playhead', '#ffe14a');
  },
  sel: 'rgba(79,214,255,0.16)',
  selWeak: 'rgba(79,214,255,0.05)',
  gogo: 'rgba(242,120,46,0.55)',
  get barOff() {
    return themeColor('--grid-line', 'rgba(255,255,255,0.10)');
  },
  get branchBg() {
    return themeColor('--lane-branch', '#1d1e25');
  },
  branchBand: 'rgba(246,192,24,0.06)',
  branchLine: 'rgba(246,192,24,0.8)',
};

interface Clip {
  items: RhythmItem[];
  /** BPM・SCROLL などのマーカー */
  markers: MarkerItem[];
}
let clipboard: Clip | null = null;

type Drag =
  | { k: 'box'; x0: number; t0: number; x1: number; y0: number; y1: number; add: boolean; moved: boolean }
  | { k: 'move'; anchorW: Frac; x0: number; delta: Frac | null; moved: boolean }
  | { k: 'rollEnd'; head: number; target: Pos | null }
  | { k: 'rollNew'; ch: string; head: Pos; end: Pos | null }
  | { k: 'erase'; done: Set<string> }
  | { k: 'scrub' }
  | { k: 'pan'; x0: number; v0: number };

export class LanePanel {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly info: HTMLElement;
  private readonly gridSel: HTMLSelectElement;
  private readonly toolBtns = new Map<Tool, HTMLButtonElement>();
  private w = 0;
  private h = 0;
  private dpr = 1;
  private rows: Row[] = [];
  /** レーンの並びを決めたときの状態（変わったら並べ直す） */
  private layoutKey = '';
  private readonly branchBar: HTMLElement;
  private readonly branchBtns: HTMLButtonElement[] = [];
  private readonly rowsBtn: HTMLButtonElement;
  private readonly onsetBtn: HTMLButtonElement;
  private onsetPending = false;
  private readonly unbranchBtn: HTMLButtonElement;
  /** 3段表示で使う、ほかの分岐のノーツ */
  private otherModels = new WeakMap<TimedChart, (LaneModel | undefined)[]>();
  private queued = false;
  private looping = false;

  private tool: Tool = 'select';
  /** 左端の時刻(ms) */
  private viewStart = -500;
  /** 選んだノーツ（posKey） */
  private selection = new Set<string>();
  /** 範囲（Shift+←→ やドラッグで作る） */
  private range: { a: Pos; b: Pos } | null = null;
  /** 二重スクロールで前に選んだ切り替えの単位 */
  private altUnit = 'notes';
  /** 二重スクロールで前に選んだオプション */
  private altHeads = false;
  private altBig = false;
  private rangeAnchor: Pos | null = null;
  /** 選んだ命令＝マーカー（行番号） */
  private selEvents = new Set<number>();
  /** 範囲を囲んだレーン（rows での番号）。null ならノーツのレーンだけ */
  private rangeRows: [LaneId, LaneId] | null = null;
  private cursor: Pos | null = null;
  private drag: Drag | null = null;
  private hoverX = -1;
  private popover: HTMLElement | null = null;

  /** リアルタイム打ち込み（録音）中か */
  recording = false;
  /** 試し打ち中に 8キーを押したとき（main.ts がつなぐ）。試し打ちで使ったら true */
  trialKey: ((pad: 'don' | 'ka', repeat: boolean) => boolean) | null = null;
  readonly events = new Emitter<{ recording: boolean }>();
  private recGroupTime = 0;
  private recNewGroup = true;
  private recCommitting = false;
  private recLast: { act: 'don' | 'ka'; code: string; time: number; p: Pos } | null = null;

  constructor(private readonly ws: Workspace) {
    this.element = document.createElement('div');
    this.element.className = 'lane-panel';
    this.element.tabIndex = 0;
    this.element.setAttribute('aria-label', 'レーンエディタ');

    const bar = document.createElement('div');
    bar.className = 'lane-toolbar';
    bar.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') e.preventDefault();
    });
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.textContent = t.label;
      b.title = t.title;
      b.dataset.tool = t.id;
      b.addEventListener('click', () => this.setTool(t.id));
      this.toolBtns.set(t.id, b);
      bar.append(b);
    }
    const gl = document.createElement('label');
    gl.className = 'lane-grid';
    gl.title = 'グリッド（↑↓で切り替え）';
    gl.append('グリッド ');
    this.gridSel = document.createElement('select');
    for (const g of GRIDS) {
      const o = document.createElement('option');
      o.value = String(g);
      o.textContent = `${g}分`;
      this.gridSel.append(o);
    }
    this.gridSel.value = String(ws.settings.laneGrid);
    this.gridSel.addEventListener('change', () => {
      ws.updateSettings({ laneGrid: Number(this.gridSel.value) });
      this.gridSel.blur();
      this.element.focus();
    });
    gl.append(this.gridSel);
    bar.append(gl);

    // 分岐（普通・玄人・達人）
    this.branchBar = document.createElement('span');
    this.branchBar.className = 'lane-branch';
    const mk = (label: string, title: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', () => {
        fn();
        this.element.focus();
      });
      return b;
    };
    BRANCH_NAMES.forEach((name, i) => {
      const b = mk(name, `${name}の譜面を編集する（Alt+${i + 1}）`, () => this.ws.active?.setBranch(i));
      b.classList.add('branch-btn');
      this.branchBtns.push(b);
      this.branchBar.append(b);
    });
    this.rowsBtn = mk('3段', '普通・玄人・達人のノーツを3段に並べて見せる（ほかの段をクリックするとその分岐に切り替わる）', () =>
      ws.updateSettings({ laneBranchRows: !ws.settings.laneBranchRows }),
    );
    this.unbranchBtn = mk('分岐をやめる', 'カーソルのある分岐をやめて、いま表示中の分岐の譜面だけを残す（Ctrl+Z で戻せます）', () => this.removeBranch());
    const makeBtn = mk('分岐を作る', '選んだ範囲（なければカーソルの小節）を分岐にする。普通・玄人・達人に同じ譜面が写されます', () => this.makeBranch());
    this.branchBar.append(this.rowsBtn, makeBtn, this.unbranchBtn);
    bar.append(this.branchBar);

    // 小節・リズムの操作
    const mbar = document.createElement('span');
    mbar.className = 'lane-branch';
    const rhythmBtn = mk('リズム', 'リズム辞書：よく使うリズムをカーソルの位置に置く／選んだノーツを登録する', () => {});
    rhythmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openRhythms(rhythmBtn);
    });
    mbar.append(
      rhythmBtn,
      mk('面⇔縁', '選んだノーツ（なければカーソルの位置）の面（ドン）と縁（カッ）を入れ替える（W）。Ctrl+A で全部選べます', () => {
        const cur = this.current();
        if (cur) this.flip(cur.model, this.cursorPos(cur.model));
      }),
      mk('くり返し', '選んだ小節（なければカーソルの小節）を、命令やコメントごと後ろに写す', () => void this.repeatMeasures()),
      mk('細かく×2', '選んだ小節（なければカーソルの小節）の文字数を2倍にする（ノーツの時刻は変わりません）', () => this.resample(2)),
      mk('粗く÷2', '選んだ小節（なければカーソルの小節）の文字数を半分にする（1つおきの位置がすべて 0 のときだけ）', () => this.resample(0.5)),
    );
    this.onsetBtn = mk('立ち上がり', '波形の上に、曲の音が鳴り始めた位置の印（オレンジの線）を出す。ノーツと曲のずれを見るのに使います', () =>
      ws.updateSettings({ laneOnsets: !ws.settings.laneOnsets }),
    );
    mbar.append(this.onsetBtn);
    const gimmickBtn = mk('ギミック', 'スクロールのギミック：ノーツごとの SCROLL・二重スクロール・カーブ・見た目の速さの計算・停止や逆走のひな形', () => {});
    gimmickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openGimmicks(gimmickBtn);
    });
    mbar.append(gimmickBtn);
    bar.append(mbar);
    this.info = document.createElement('span');
    this.info.className = 'lane-info';
    bar.append(this.info);
    this.element.append(bar);

    const wrap = document.createElement('div');
    wrap.className = 'lane-canvas';
    this.canvas = document.createElement('canvas');
    wrap.append(this.canvas);
    this.element.append(wrap);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.setTool('select');

    new ResizeObserver(() => this.resize()).observe(wrap);
    const redraw = () => this.invalidate();
    ws.events.on('active', () => {
      this.clearSelection();
      this.cursor = null;
      redraw();
    });
    ws.events.on('change', ({ doc, trs }) => {
      if (doc !== ws.active) return;
      // レーンでの操作なら、選んだマーカーの行番号を書き換えに合わせてずらす。テキスト欄で書き換えたときは外す
      if (trs.some((t) => t.isUserEvent('input.lane'))) this.remapSelEvents(trs);
      else this.selEvents.clear();
      if (!this.recCommitting) this.newRecordGroup();
      redraw();
    });
    ws.events.on('course', () => {
      this.clearSelection();
      redraw();
    });
    ws.events.on('settings', (s) => {
      this.gridSel.value = String(s.laneGrid);
      redraw();
    });
    ws.playback.events.on('seek', () => {
      this.ensureVisible(ws.playback.time);
      redraw();
    });
    ws.playback.events.on('state', (p) => {
      this.newRecordGroup();
      if (p) this.loop();
      else redraw();
    });
    ws.playback.events.on('loop', redraw);
    ws.playback.events.on('seek', () => this.newRecordGroup());

    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', () => {
      this.drag = null;
      redraw();
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverX = -1;
      redraw();
    });
    this.canvas.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.element.addEventListener('keydown', (e) => this.onKey(e));
  }

  focus(): void {
    this.element.focus();
  }

  /** 選んだ範囲の時刻（区間ループに使う） */
  rangeTimes(): { start: number; end: number } | null {
    const cur = this.current();
    if (!cur || !this.range || cur.model.cmp(this.range.a, this.range.b) >= 0) return null;
    return { start: cur.model.timeAt(this.range.a), end: cur.model.timeAt(this.range.b) };
  }

  toggleRecording(): void {
    this.recording = !this.recording;
    this.newRecordGroup();
    this.element.classList.toggle('recording', this.recording);
    if (this.recording) {
      // テキスト欄に文字が入らないように、レーンに移る
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.cm-editor')) this.element.focus();
      this.ws.toast('リアルタイム打ち込み：再生中に 8キーで叩くと、グリッドの近い位置にノーツが入ります（もう一度で終わり）');
    } else this.ws.toast('リアルタイム打ち込みを終わりました');
    this.events.emit('recording', this.recording);
    this.invalidate();
  }

  private newRecordGroup() {
    this.recGroupTime = Date.now();
    this.recNewGroup = true;
    this.recLast = null;
  }

  /** 録音中に叩いたキー */
  recordHit(act: 'don' | 'ka', code: string, shift: boolean): void {
    const cur = this.current();
    if (!cur) return;
    const { model } = cur;
    const st = this.ws.settings;
    const pb = this.ws.playback;
    pb.playHit(act);
    const time = pb.time - st.recordLatencyMs * pb.speed;
    const p = model.snap(time, this.grid);
    if (!p) return;
    const last = this.recLast;
    if (st.recordBigOnDouble && last && last.act === act && last.code !== code && Math.abs(time - last.time) <= st.recordDoubleMs * pb.speed) {
      // 同じ色をほぼ同時に2つ → 大音符
      this.recLast = null;
      this.commit(model, { notes: [{ p: last.p, ch: act === 'don' ? '3' : '4' }] }, true);
      return;
    }
    const big = shift;
    this.recLast = { act, code, time, p };
    this.commit(model, { notes: [{ p, ch: act === 'don' ? (big ? '3' : '1') : big ? '4' : '2' }] }, true);
  }

  // ================================================================ 状態

  private get grid(): number {
    return this.ws.settings.laneGrid;
  }
  private get zoom(): number {
    return this.ws.settings.laneZoom;
  }

  private current(): { t: TimedChart; model: LaneModel } | null {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return null;
    return { t, model: laneModel(t, doc.branch) };
  }

  private setTool(t: Tool) {
    this.tool = t;
    for (const [id, b] of this.toolBtns) b.classList.toggle('on', id === t);
    this.canvas.style.cursor = t === 'select' ? 'default' : t === 'erase' ? 'not-allowed' : 'crosshair';
  }

  private clearSelection() {
    this.selection.clear();
    this.range = null;
    this.rangeAnchor = null;
    this.rangeRows = null;
    this.selEvents.clear();
  }

  private remapSelEvents(trs: readonly Transaction[]) {
    for (const t of trs) {
      if (!t.docChanged || this.selEvents.size === 0) continue;
      const next = new Set<number>();
      for (const line of this.selEvents) {
        if (line >= t.startState.doc.lines) continue;
        // 行の終わりで追う（行の頭は、すぐ前に入った命令との境目になるため）
        const pos = t.changes.mapPos(t.startState.doc.line(line + 1).to, -1, MapMode.TrackDel);
        if (pos !== null) next.add(t.state.doc.lineAt(pos).number - 1);
      }
      this.selEvents = next;
    }
  }

  /** 編集の位置。再生位置がグリッドの上にあればそこ、なければいちばん近いグリッド */
  private cursorPos(model: LaneModel): Pos | null {
    const time = this.ws.playback.time;
    if (this.cursor && model.byTm.has(this.cursor.tm) && Math.abs(model.timeAt(this.cursor) - time) < 0.5) return this.cursor;
    return model.snap(time, this.grid);
  }

  private setCursor(model: LaneModel, p: Pos) {
    this.cursor = p;
    this.ws.seek(model.timeAt(p));
  }

  private x(time: number): number {
    return LW + ((time - this.viewStart) * this.zoom) / 1000;
  }
  private time(x: number): number {
    return this.viewStart + ((x - LW) * 1000) / this.zoom;
  }

  private ensureVisible(time: number) {
    const span = ((this.w - LW) * 1000) / this.zoom;
    if (this.ws.playback.isPlaying) return;
    if (time < this.viewStart + span * 0.05 || time > this.viewStart + span * 0.95) this.viewStart = time - span * 0.25;
  }

  private row(id: LaneId): Row {
    return this.rows.find((r) => r.id === id)!;
  }
  private rowAt(y: number): Row | null {
    return this.rows.find((r) => y >= r.y && y < r.y + r.h) ?? null;
  }

  // ================================================================ 描画

  private resize() {
    const wrap = this.canvas.parentElement!;
    const r = wrap.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, Math.floor(r.width));
    this.h = Math.max(1, Math.floor(r.height));
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.layoutKey = '';
    this.draw();
  }

  /** 分岐を3段で見せるか（見せるなら表示中の分岐） */
  private branchRowsOn(): boolean {
    const t = this.ws.timing(this.ws.active);
    return !!t?.hasBranches && this.ws.settings.laneBranchRows;
  }

  private ensureLayout() {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    const key = `${this.h}/${this.branchRowsOn()}/${t?.hasBranches ? doc!.branch : -1}`;
    if (key === this.layoutKey) return;
    this.layoutKey = key;
    this.layoutRows();
  }

  private layoutRows() {
    const doc = this.ws.active;
    const branched = !!this.ws.timing(doc)?.hasBranches;
    const active = doc?.branch ?? 0;
    // [段, 見出し, ふだんの高さ, 縮めたときの高さ, 分岐]
    const defs: [LaneId, string, number, number, number?][] = [
      ['ruler', '小節', 20, 14],
      ['bpm', 'BPM', 20, 10],
      ['measure', '拍子', 20, 10],
      ['scroll', 'SCROLL', 20, 10],
      ['gimmick', 'その他', 20, 10],
      ['gogo', 'ゴーゴー', 14, 9],
      ['barline', '小節線', 14, 9],
    ];
    if (branched && this.branchRowsOn()) {
      // 普通・玄人・達人を上から順に。編集する分岐の段を広く、ほかは細く
      const rest = defs.reduce((a, d) => a + d[2], 0) + 20 + 44;
      const other = Math.max(22, Math.floor((this.h - rest) * 0.2));
      for (let b = 0; b < 3; b++) {
        if (b === active) defs.push(['notes', `▶ ${BRANCH_NAMES[b]}`, 40, 34, b]);
        else defs.push(['branchview', BRANCH_NAMES[b], other, 13, b]);
      }
    } else defs.push(['notes', branched ? `ノーツ ${BRANCH_NAMES[active]}` : 'ノーツ', 48, 42]);
    defs.push(['lyric', '歌詞', 20, 10], ['wave', '波形', 44, 28]);
    const hs = fitRowHeights(
      defs.map((d) => ({ full: d[2], min: d[3] })),
      defs.findIndex((d) => d[0] === 'notes'),
      this.h,
    );
    let y = 0;
    this.rows = defs.map(([id, label, , , branch], i) => {
      const r: Row = branch === undefined ? { id, label, y, h: hs[i] } : { id, label, y, h: hs[i], branch };
      y += r.h;
      return r;
    });
  }

  invalidate(): void {
    if (this.queued || this.looping) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  private loop() {
    if (this.looping) return;
    this.looping = true;
    const step = () => {
      this.draw();
      if (this.ws.playback.isPlaying) requestAnimationFrame(step);
      else {
        this.looping = false;
        this.draw();
      }
    };
    requestAnimationFrame(step);
  }

  private draw() {
    if (this.w <= 1) return;
    this.ensureLayout();
    if (this.rows.length === 0) return;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = COL.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    const cur = this.current();
    const playing = this.ws.playback.isPlaying;
    const now = this.ws.playback.time;
    const span = ((this.w - LW) * 1000) / this.zoom;
    if (playing && this.ws.settings.followPlayback) this.viewStart = now - span * 0.2;

    // レーンの背景
    this.rows.forEach((r, i) => {
      ctx.fillStyle = r.id === 'notes' ? COL.notesBg : r.id === 'branchview' ? COL.branchBg : i % 2 ? COL.laneB : COL.laneA;
      ctx.fillRect(LW, r.y, this.w - LW, r.h);
    });

    if (cur) {
      const { t, model } = cur;
      ctx.save();
      ctx.beginPath();
      ctx.rect(LW, 0, this.w - LW, this.h);
      ctx.clip();
      this.drawGrid(model);
      this.drawBranchRegions(t);
      this.drawRange(model);
      this.drawEvents(t, model);
      this.drawNotes(model);
      this.drawOtherBranches(t);
      this.drawWave(t);
      this.drawLoop();
      this.drawCursor(model, now, playing);
      ctx.restore();
      this.updateInfo(model, now);
    } else {
      this.info.textContent = '';
    }
    this.updateBranchBar(cur?.t ?? null);

    // 左の見出し
    ctx.fillStyle = COL.head;
    ctx.fillRect(0, 0, LW, this.h);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const r of this.rows) {
      ctx.fillStyle = r.id === 'notes' ? COL.text : COL.text2;
      if (r.id === 'notes' && r.branch !== undefined) ctx.fillStyle = COL.playhead;
      ctx.font = rowFont(r);
      ctx.fillText(r.label, 6, r.y + r.h / 2);
      ctx.fillStyle = COL.grid;
      ctx.fillRect(0, r.y + r.h - 1, this.w, 1);
    }
    if (!cur) {
      ctx.fillStyle = COL.text2;
      ctx.textAlign = 'center';
      ctx.fillText('tja を開くと、ここでノーツや命令を直接編集できます', (this.w + LW) / 2, this.h / 2);
    }
  }

  private updateBranchBar(t: TimedChart | null) {
    const branched = !!t?.hasBranches;
    const b = this.ws.active?.branch ?? 0;
    this.branchBar.hidden = !t;
    this.branchBtns.forEach((btn, i) => {
      btn.hidden = !branched;
      btn.classList.toggle('on', branched && i === b);
    });
    this.rowsBtn.hidden = !branched;
    this.rowsBtn.classList.toggle('on', this.ws.settings.laneBranchRows);
    this.onsetBtn.classList.toggle('on', this.ws.settings.laneOnsets);
    this.unbranchBtn.hidden = !branched;
  }

  /** 分岐している区間（#BRANCHSTART から次の #BRANCHSTART / #BRANCHEND / 終わりまで）に色をつける */
  private drawBranchRegions(t: TimedChart) {
    if (!t.hasBranches) return;
    const ctx = this.ctx;
    const rows = this.rows.filter((r) => r.id === 'notes' || r.id === 'branchview');
    if (!rows.length) return;
    const top = rows[0].y;
    const bottom = rows[rows.length - 1].y + rows[rows.length - 1].h;
    let start: number | null = null;
    const band = (a: number, b: number) => {
      const x0 = this.x(a);
      const x1 = this.x(b);
      if (x1 < LW || x0 > this.w) return;
      ctx.fillStyle = COL.branchBand;
      ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top);
      ctx.fillStyle = COL.branchLine;
      ctx.fillRect(Math.round(x0), top, 2, bottom - top);
    };
    for (const e of t.events) {
      if (e.type === 'branchstart') {
        if (start !== null) band(start, e.time);
        start = e.time;
      } else if (e.type === 'branchend' && start !== null) {
        band(start, e.time);
        start = null;
      }
    }
    if (start !== null) band(start, t.endTime);
  }

  /** 3段表示のとき、編集していない分岐のノーツを細い段に描く（見るだけ） */
  private drawOtherBranches(t: TimedChart) {
    const ctx = this.ctx;
    let models = this.otherModels.get(t);
    if (!models) {
      models = [];
      this.otherModels.set(t, models);
    }
    for (const r of this.rows) {
      if (r.id !== 'branchview' || r.branch === undefined) continue;
      const model = (models[r.branch] ??= laneModel(t, r.branch));
      const cy = r.y + r.h / 2;
      const rs = Math.max(3, Math.min(8, r.h * 0.26, (this.zoom / 1000) * 40));
      const rb = rs * 1.35;
      const t0 = this.time(LW - rb * 2);
      const t1 = this.time(this.w + rb * 2);
      const tn = model.t.notes;
      for (const n of model.notes) {
        if (n.endIdx < 0) continue;
        const end = tn[n.endIdx];
        if (end.time < t0 || n.time > t1) continue;
        const x0 = this.x(n.time);
        const x1 = this.x(end.time);
        const rr = n.kind === NoteKind.RollBig ? rb : rs;
        ctx.fillStyle = n.kind === NoteKind.Balloon || n.kind === NoteKind.Kusudama ? 'rgba(245,127,23,0.35)' : 'rgba(246,192,24,0.4)';
        ctx.fillRect(x0, cy - rr * 0.75, Math.max(0, x1 - x0), rr * 1.5);
      }
      const [a, b] = model.noteRange(t0, t1);
      const step = b - a > 3000 ? Math.ceil((b - a) / 3000) : 1;
      for (let i = b - 1; i >= a; i -= step) {
        const n = model.notes[i];
        if (n.kind === NoteKind.Blank || n.kind === NoteKind.RollEnd) continue;
        this.drawNote(n, this.x(n.time), cy, rs, rb, false, 0.75);
      }
    }
  }

  private visibleMeasures(model: LaneModel): [number, number] {
    const t0 = this.time(LW);
    const t1 = this.time(this.w);
    const ms = model.measures;
    let a = 0;
    while (a < ms.length && ms[a].end < t0) a++;
    let b = a;
    while (b < ms.length && ms[b].start <= t1) b++;
    return [Math.max(0, a - 1), b];
  }

  private drawGrid(model: LaneModel) {
    const ctx = this.ctx;
    const [a, b] = this.visibleMeasures(model);
    const ruler = this.row('ruler');
    const top = ruler.y + ruler.h;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    let lastLabelX = -1e9;
    for (let i = a; i < b; i++) {
      const m = model.measures[i];
      const step = model.gridStep(m, this.grid);
      const count = model.gridCount(m, this.grid);
      const qStep = model.gridStep(m, 4);
      const pxPerMeasure = ((m.end - m.start) * this.zoom) / 1000;
      // グリッド線
      if (pxPerMeasure / count >= 4) {
        for (let k = 1; k < count; k++) {
          const pos = { n: k * step.n, d: step.d };
          const isBeat = (pos.n * qStep.d) % (qStep.n * pos.d) === 0;
          const x = Math.round(this.x(model.timeAt({ tm: m.tm, pos }))) + 0.5;
          ctx.fillStyle = isBeat ? COL.beat : COL.grid;
          ctx.fillRect(x, top, 1, this.h - top);
        }
      } else if (pxPerMeasure / model.gridCount(m, 4) >= 4) {
        for (let k = 1; k < model.gridCount(m, 4); k++) {
          const x = Math.round(this.x(model.timeAt({ tm: m.tm, pos: { n: k * qStep.n, d: qStep.d } }))) + 0.5;
          ctx.fillStyle = COL.beat;
          ctx.fillRect(x, top, 1, this.h - top);
        }
      }
      // 小節線と番号
      const x = Math.round(this.x(m.start));
      ctx.fillStyle = COL.measure;
      ctx.fillRect(x, 0, 1, this.h);
      if (x - lastLabelX > 28) {
        ctx.fillStyle = COL.text;
        ctx.fillText(String(m.no), x + 4, ruler.y + ruler.h / 2);
        lastLabelX = x;
      }
    }
  }

  private drawRange(model: LaneModel) {
    const ctx = this.ctx;
    const d = this.drag;
    let x0: number | null = null;
    let x1 = 0;
    if (d?.k === 'box' && d.moved) {
      x0 = Math.min(d.x0, d.x1);
      x1 = Math.max(d.x0, d.x1);
    } else if (this.range) {
      x0 = this.x(model.timeAt(this.range.a));
      x1 = this.x(model.timeAt(this.range.b));
    }
    if (x0 === null) return;
    const ruler = this.row('ruler');
    const w = Math.max(1, x1 - x0);
    // 全体は薄く、選んでいるレーンだけ濃く（マーカーも選んでいるかが分かるように）
    ctx.fillStyle = COL.selWeak;
    ctx.fillRect(x0, ruler.y + ruler.h, w, this.h);
    const ids = d?.k === 'box' && d.moved ? this.rowsBetween(d.y0, d.y1) : this.rangeRows;
    const a = this.row(ids?.[0] ?? 'notes');
    const b = this.row(ids?.[1] ?? 'notes');
    ctx.fillStyle = COL.sel;
    ctx.fillRect(x0, a.y, w, b.y + b.h - a.y);
  }

  /** 囲んだ高さにかかるレーン（上から [始め, 終わり]）。小節番号・波形・ほかの分岐の段は入れない */
  private rowsBetween(y0: number, y1: number): [LaneId, LaneId] {
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    const hit = this.rows.filter((r) => r.y < bottom + 0.5 && r.y + r.h > top && !['ruler', 'wave', 'branchview'].includes(r.id));
    return hit.length ? [hit[0].id, hit[hit.length - 1].id] : ['notes', 'notes'];
  }

  private drawEvents(t: TimedChart, model: LaneModel) {
    const ctx = this.ctx;
    const t0 = this.time(LW) - 2000;
    const t1 = this.time(this.w) + 50;
    const evs = model.events;
    // ゴーゴーと小節線OFFの帯
    const gogo = this.row('gogo');
    const bar = this.row('barline');
    let gStart: number | null = null;
    let bStart: number | null = null;
    const band = (r: Row, a: number, b: number, color: string) => {
      if (b < t0 || a > t1) return;
      ctx.fillStyle = color;
      ctx.fillRect(this.x(a), r.y + 2, Math.max(2, this.x(b) - this.x(a)), r.h - 4);
    };
    for (const e of evs) {
      if (e.type === 'gogostart' && gStart === null) gStart = e.time;
      else if (e.type === 'gogoend' && gStart !== null) {
        band(gogo, gStart, e.time, COL.gogo);
        gStart = null;
      } else if (e.type === 'barlineoff' && bStart === null) bStart = e.time;
      else if (e.type === 'barlineon' && bStart !== null) {
        band(bar, bStart, e.time, COL.barOff);
        bStart = null;
      }
    }
    if (gStart !== null) band(gogo, gStart, t.endTime, COL.gogo);
    if (bStart !== null) band(bar, bStart, t.endTime, COL.barOff);

    // 最初のBPM（ヘッダー）
    const br = this.row('bpm');
    ctx.font = rowFont(br);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (model.measures.length) {
      const x = this.x(model.measures[0].start);
      if (x > LW - 60) {
        ctx.fillStyle = COL.text2;
        ctx.fillText(`(${fmt(t.initialBpm)})`, x + 3, br.y + br.h / 2);
      }
    }
    // 命令の印
    let lo = 0;
    let hi = evs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (evs[mid].time < t0) lo = mid + 1;
      else hi = mid;
    }
    const lastX = new Map<LaneId, number>();
    for (let i = lo; i < evs.length && evs[i].time <= t1; i++) {
      const e = evs[i];
      const lane = laneOfEvent(e);
      const r = this.row(lane);
      const x = this.x(e.time);
      const selected = this.selEvents.has(e.line);
      const color = lane === 'gogo' ? '#f2a04a' : lane === 'barline' ? '#cfcfd8' : lane === 'gimmick' ? '#c58cf0' : lane === 'lyric' ? '#9ad08a' : '#7fc8f0';
      ctx.fillStyle = selected ? '#ffffff' : color;
      ctx.fillRect(Math.round(x), r.y + 2, 2, r.h - 4);
      if (lane !== 'gogo' && lane !== 'barline') {
        ctx.font = rowFont(r);
        const label = eventLabel(e);
        const lx = Math.max(x + 4, (lastX.get(lane) ?? -1e9) + 4);
        ctx.fillStyle = selected ? '#ffffff' : COL.text;
        ctx.fillText(label, lx, r.y + r.h / 2);
        lastX.set(lane, lx + ctx.measureText(label).width);
      }
      if (selected) {
        ctx.strokeStyle = '#ffffff';
        ctx.strokeRect(Math.round(x) - 2.5, r.y + 1.5, 6, r.h - 3);
      }
    }
  }

  private noteRadius(): [number, number] {
    const nr = this.row('notes');
    const r = Math.max(5, Math.min(13, nr.h * 0.22, (this.zoom / 1000) * 60));
    return [r, r * 1.4];
  }

  private drawNotes(model: LaneModel) {
    const ctx = this.ctx;
    const nr = this.row('notes');
    const cy = nr.y + nr.h / 2;
    const [rs, rb] = this.noteRadius();
    const t0 = this.time(LW - rb * 2);
    const t1 = this.time(this.w + rb * 2);
    const notes = model.notes;
    const tn = model.t.notes;
    const moveDelta = this.drag?.k === 'move' && this.drag.moved ? this.drag.delta : null;

    // 連打の帯（頭が画面より左にあるものも）
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.endIdx < 0) continue;
      const end = tn[n.endIdx];
      if (end.time < t0 || n.time > t1) continue;
      let endTime = end.time;
      if (this.drag?.k === 'rollEnd' && this.drag.head === i && this.drag.target) endTime = model.timeAt(this.drag.target);
      const x0 = this.x(n.time);
      const x1 = this.x(endTime);
      const big = n.kind === NoteKind.RollBig;
      const r = big ? rb : rs;
      ctx.fillStyle = n.kind === NoteKind.Balloon || n.kind === NoteKind.Kusudama ? 'rgba(245,127,23,0.45)' : 'rgba(246,192,24,0.55)';
      ctx.fillRect(x0, cy - r * 0.75, Math.max(0, x1 - x0), r * 1.5);
      ctx.fillStyle = COL.roll;
      ctx.fillRect(x1 - 1.5, cy - r * 0.75, 3, r * 1.5);
    }
    // ノーツ（後ろから描いて、前のノーツが上に来るように）
    const [a, b] = model.noteRange(t0, t1);
    const step = b - a > 4000 ? Math.ceil((b - a) / 4000) : 1;
    for (let i = b - 1; i >= a; i -= step) {
      const n = notes[i];
      if (n.kind === NoteKind.Blank || n.kind === NoteKind.RollEnd) continue;
      const key = posKey(notePos(n));
      const sel = this.selection.has(key);
      this.drawNote(n, this.x(n.time), cy, rs, rb, sel, 1);
    }
    // 移動中の影
    if (moveDelta) {
      for (const key of this.selection) {
        const i = model.byKey.get(key);
        if (i === undefined) continue;
        const n = notes[i];
        const w = model.wholeOf(notePos(n));
        const p = w && model.posOfWhole(fracAdd(w, moveDelta));
        if (!p) continue;
        this.drawNote(n, this.x(model.timeAt(p)), cy, rs, rb, true, 0.55);
      }
    }
    // 新しい連打の影
    if (this.drag?.k === 'rollNew') {
      const d = this.drag;
      const x0 = this.x(model.timeAt(d.head));
      const x1 = d.end ? this.x(model.timeAt(d.end)) : x0;
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = d.ch === '7' ? COL.balloon : COL.roll;
      ctx.fillRect(x0, cy - rs * 0.75, Math.max(2, x1 - x0), rs * 1.5);
      ctx.globalAlpha = 1;
    }
  }

  private drawNote(n: TimedNote, x: number, cy: number, rs: number, rb: number, sel: boolean, alpha: number) {
    const ctx = this.ctx;
    let color: string;
    let r = rs;
    switch (n.kind) {
      case NoteKind.Don:
      case NoteKind.DonHand:
        color = COL.don;
        if (n.kind === NoteKind.DonHand) r = rb;
        break;
      case NoteKind.DonBig:
        color = COL.don;
        r = rb;
        break;
      case NoteKind.Ka:
      case NoteKind.KaHand:
        color = COL.ka;
        if (n.kind === NoteKind.KaHand) r = rb;
        break;
      case NoteKind.KaBig:
        color = COL.ka;
        r = rb;
        break;
      case NoteKind.Roll:
        color = COL.roll;
        break;
      case NoteKind.RollBig:
        color = COL.roll;
        r = rb;
        break;
      case NoteKind.Balloon:
      case NoteKind.Kusudama:
        color = COL.balloon;
        r = n.kind === NoteKind.Kusudama ? rb : rs;
        break;
      default:
        color = COL.other;
    }
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = sel ? 2.5 : 1.5;
    ctx.strokeStyle = sel ? '#ffffff' : 'rgba(0,0,0,0.55)';
    ctx.stroke();
    if (sel) {
      ctx.beginPath();
      ctx.arc(x, cy, r + 3, 0, Math.PI * 2);
      ctx.strokeStyle = COL.cursor;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    if ((n.kind === NoteKind.Balloon || n.kind === NoteKind.Kusudama) && r >= 7) {
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(r * 0.9)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(n.balloon), x, cy + 0.5);
      ctx.textAlign = 'left';
    } else if (n.kind > NoteKind.Kusudama && r >= 7) {
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(r * 0.9)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.ch, x, cy + 0.5);
      ctx.textAlign = 'left';
    }
    ctx.globalAlpha = 1;
  }

  private drawLoop() {
    const loop = this.ws.playback.loop;
    if (!loop) return;
    const ctx = this.ctx;
    const ruler = this.row('ruler');
    const x0 = this.x(loop.start);
    const x1 = this.x(loop.end);
    ctx.fillStyle = 'rgba(120,220,120,0.35)';
    ctx.fillRect(x0, ruler.y, x1 - x0, ruler.h);
    ctx.fillStyle = 'rgba(120,220,120,0.07)';
    ctx.fillRect(x0, ruler.y + ruler.h, x1 - x0, this.h);
    ctx.fillStyle = '#78dc78';
    ctx.fillRect(Math.round(x0), 0, 1, this.h);
    ctx.fillRect(Math.round(x1), 0, 1, this.h);
  }

  private drawWave(t: TimedChart) {
    const ctx = this.ctx;
    const r = this.row('wave');
    const buf = this.ws.active?.audioBuffer ?? null;
    const mid = r.y + r.h / 2;
    if (!buf) {
      ctx.fillStyle = COL.text2;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('曲を読み込むと、ここに波形が出ます', LW + 8, mid);
      return;
    }
    const pk: Peaks = peaksOf(buf);
    const amp = r.h / 2 - 2;
    ctx.fillStyle = 'rgba(140,190,255,0.75)';
    const secPerPx = 1 / this.zoom;
    for (let x = LW; x < this.w; x++) {
      // 曲の位置（秒）= (譜面の時刻 − OFFSET) / 1000
      const a0 = (this.time(x) - t.offsetMs) / 1000;
      const [mn, mx] = pk.range(a0, a0 + secPerPx);
      if (mx <= mn) continue;
      const y0 = mid - mx * amp;
      const y1 = mid - mn * amp;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }
    ctx.fillStyle = COL.barOff;
    ctx.fillRect(LW, mid, this.w - LW, 1);
    if (this.ws.settings.laneOnsets) this.drawOnsets(t, buf, r);
  }

  /** 曲の音の立ち上がりに印をつける（強いほど濃く） */
  private drawOnsets(t: TimedChart, buf: AudioBuffer, r: Row) {
    const ctx = this.ctx;
    if (!hasOnsets(buf)) {
      // 曲を調べるのに少しかかるので、いったん描き終えてから調べる
      if (!this.onsetPending) {
        this.onsetPending = true;
        this.ws.toast('曲の音の立ち上がりを調べています…');
        setTimeout(() => {
          onsetsOf(buf);
          this.onsetPending = false;
          this.invalidate();
        }, 30);
      }
      return;
    }
    const d = onsetsOf(buf);
    const a0 = (this.time(LW) - t.offsetMs) / 1000;
    const a1 = (this.time(this.w) - t.offsetMs) / 1000;
    let lo = 0;
    let hi = d.onsets.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (d.onsets[m] < a0) lo = m + 1;
      else hi = m;
    }
    for (let i = lo; i < d.onsets.length && d.onsets[i] <= a1; i++) {
      const sec = d.onsets[i];
      const k = Math.round((sec - d.t0) / d.hopSec);
      const strength = Math.min(1, Math.max(0.25, d.env[k] ?? 0.5));
      const x = Math.round(this.x(sec * 1000 + t.offsetMs)) + 0.5;
      ctx.fillStyle = `rgba(255,160,60,${(0.35 + 0.6 * strength).toFixed(2)})`;
      ctx.fillRect(x - 0.5, r.y, 1, r.h);
    }
  }

  private drawCursor(model: LaneModel, now: number, playing: boolean) {
    const ctx = this.ctx;
    const ruler = this.row('ruler');
    if (!playing) {
      const p = this.cursorPos(model);
      if (p) {
        const x = Math.round(this.x(model.timeAt(p))) + 0.5;
        ctx.fillStyle = COL.cursor;
        ctx.fillRect(x - 1, 0, 2, this.h);
        ctx.beginPath();
        ctx.moveTo(x - 6, ruler.y);
        ctx.lineTo(x + 6, ruler.y);
        ctx.lineTo(x, ruler.y + 8);
        ctx.fill();
      }
    }
    const x = Math.round(this.x(now)) + 0.5;
    ctx.fillStyle = playing ? COL.playhead : 'rgba(255,225,74,0.5)';
    ctx.fillRect(x - (playing ? 1 : 0), 0, playing ? 2 : 1, this.h);
    // マウスの位置のグリッド（ペンのとき）
    if (!playing && this.hoverX >= LW && this.tool !== 'select' && this.tool !== 'erase' && !this.drag) {
      const p = model.snap(this.time(this.hoverX), this.grid);
      if (p) {
        const nr = this.row('notes');
        const hx = this.x(model.timeAt(p));
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        const [rs, rb] = this.noteRadius();
        ctx.arc(hx, nr.y + nr.h / 2, this.tool === '3' || this.tool === '4' || this.tool === '6' ? rb : rs, 0, Math.PI * 2);
        ctx.fillStyle = this.tool === '1' || this.tool === '3' ? COL.don : this.tool === '2' || this.tool === '4' ? COL.ka : this.tool === '7' ? COL.balloon : COL.roll;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }

  private updateInfo(model: LaneModel, now: number) {
    const p = this.cursorPos(model);
    const parts: string[] = [];
    if (p) {
      const m = model.byTm.get(p.tm)!;
      // 小節の中の位置を「グリッドの何番目」で
      const step = model.gridStep(m, this.grid);
      const k = (p.pos.n * step.d) / (p.pos.d * step.n);
      const kk = Number.isInteger(k) ? `${k + 1}/${model.gridCount(m, this.grid)}` : `${p.pos.n}/${p.pos.d}`;
      parts.push(`小節 ${m.no}・${kk}`);
    }
    parts.push(formatTime(now));
    if (this.selection.size) parts.push(`選択 ${this.selection.size}`);
    if (this.selEvents.size) parts.push(`マーカー ${this.selEvents.size}`);
    const s = parts.join('　');
    if (this.info.textContent !== s) this.info.textContent = s;
  }

  // ================================================================ 当たり判定

  private noteAtX(model: LaneModel, x: number): number {
    const [, rb] = this.noteRadius();
    const [a, b] = model.noteRange(this.time(x - rb), this.time(x + rb));
    let best = -1;
    let bestD = Infinity;
    for (let i = a; i < b; i++) {
      const n = model.notes[i];
      if (n.kind === NoteKind.Blank || n.kind === NoteKind.RollEnd) continue;
      const d = Math.abs(this.x(n.time) - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  /** 連打の終わりの近く（つかんで長さを変える） */
  private rollEndAtX(model: LaneModel, x: number): number {
    const tn = model.t.notes;
    for (let i = 0; i < model.notes.length; i++) {
      const n = model.notes[i];
      if (n.endIdx < 0) continue;
      if (Math.abs(this.x(tn[n.endIdx].time) - x) <= 6) return i;
    }
    return -1;
  }

  /** 連打の帯の上（頭のノーツの番号） */
  private rollBodyAtX(model: LaneModel, x: number): number {
    const tn = model.t.notes;
    const time = this.time(x);
    for (let i = 0; i < model.notes.length; i++) {
      const n = model.notes[i];
      if (n.endIdx >= 0 && n.time <= time && tn[n.endIdx].time >= time) return i;
    }
    return -1;
  }

  private eventAt(model: LaneModel, lane: LaneId, x: number): TimedEvent | null {
    let best: TimedEvent | null = null;
    let bestD = 9;
    const t0 = this.time(x - 9);
    const t1 = this.time(x + 9);
    for (const e of model.events) {
      if (e.time < t0) continue;
      if (e.time > t1) break;
      if (laneOfEvent(e) !== lane) continue;
      const d = Math.abs(this.x(e.time) - x);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  /** 囲んだレーンの種類 */
  private lanesBetween([a, b]: [LaneId, LaneId]): Set<LaneId> {
    const ids = this.rows.map((r) => r.id);
    return new Set(ids.slice(ids.indexOf(a), ids.indexOf(b) + 1));
  }

  // ================================================================ マウス

  private pt(e: PointerEvent | MouseEvent | WheelEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onPointerDown(e: PointerEvent) {
    this.element.focus();
    this.closePopover();
    const cur = this.current();
    const { x, y } = this.pt(e);
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      this.drag = { k: 'pan', x0: x, v0: this.viewStart };
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (!cur || x < LW) return;
    const { model } = cur;
    const row = this.rowAt(y);
    if (!row) return;
    const time = this.time(x);
    if (this.ws.playback.isPlaying && row.id !== 'ruler' && row.id !== 'wave') this.ws.playback.pause();
    this.canvas.setPointerCapture(e.pointerId);

    if (row.id === 'branchview' && row.branch !== undefined) {
      // ほかの分岐の段をクリック → その分岐に切り替えて、カーソルをそこへ
      const doc = this.ws.active!;
      doc.setBranch(row.branch);
      const p = laneModel(cur.t, row.branch).snap(time, this.grid);
      if (p) {
        this.cursor = p;
        this.ws.seek(time);
      }
      return;
    }

    if (row.id === 'ruler' || row.id === 'wave') {
      this.cursor = null;
      this.drag = { k: 'scrub' };
      this.ws.seek(time);
      return;
    }

    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (row.id !== 'notes') {
      const ev = this.eventAt(model, row.id, x);
      if (ev) {
        if (add) {
          // Shift・Ctrl を押しながらで、いくつも選ぶ（Ctrl はもう一度で外す）
          if (this.selEvents.has(ev.line) && !e.shiftKey) this.selEvents.delete(ev.line);
          else this.selEvents.add(ev.line);
        } else {
          this.clearSelection();
          this.selEvents.add(ev.line);
        }
        this.invalidate();
        return;
      }
      if (e.button === 0) this.drag = { k: 'box', x0: x, t0: time, x1: x, y0: y, y1: y, add, moved: false };
      return;
    }

    // ---- ノーツのレーン
    if (this.tool !== 'select' || e.button !== 0) this.selEvents.clear();
    if (e.button === 2) {
      const i = this.noteAtX(model, x);
      if (i >= 0) this.deleteNotes(model, [i]);
      this.drag = null;
      return;
    }
    const tool = this.tool;
    if (tool === 'erase') {
      const d: Drag = { k: 'erase', done: new Set() };
      this.drag = d;
      this.eraseAt(model, x, d.done);
      return;
    }
    if (tool === 'select') {
      const re = this.rollEndAtX(model, x);
      const i = this.noteAtX(model, x);
      if (re >= 0 && (i < 0 || Math.abs(this.x(model.notes[i].time) - x) > 4)) {
        this.drag = { k: 'rollEnd', head: re, target: null };
        return;
      }
      const hit = i >= 0 ? i : this.rollBodyAtX(model, x);
      if (hit >= 0) {
        const n = model.notes[hit];
        const key = posKey(notePos(n));
        if (add) {
          if (this.selection.has(key) && (e.ctrlKey || e.metaKey)) this.selection.delete(key);
          else this.selection.add(key);
        } else if (!this.selection.has(key)) {
          this.clearSelection();
          this.selection.add(key);
        }
        const w = model.wholeOf(notePos(n));
        if (w) this.drag = { k: 'move', anchorW: w, x0: x, delta: null, moved: false };
        this.invalidate();
        return;
      }
      this.drag = { k: 'box', x0: x, t0: time, x1: x, y0: y, y1: y, add, moved: false };
      return;
    }
    // ペン
    const p = model.snap(time, this.grid);
    if (!p) return;
    if (tool === '5' || tool === '6' || tool === '7') {
      this.drag = { k: 'rollNew', ch: tool, head: p, end: null };
      this.invalidate();
      return;
    }
    const i = model.noteAt(p);
    if (i >= 0 && model.notes[i].ch === tool) this.deleteNotes(model, [i]);
    else this.placeNotes(model, [{ p, ch: tool }]);
    this.drag = null;
  }

  private onPointerMove(e: PointerEvent) {
    const { x, y } = this.pt(e);
    this.hoverX = x;
    const d = this.drag;
    const cur = this.current();
    if (!d || !cur) {
      if (this.tool !== 'select') this.invalidate();
      return;
    }
    const { model } = cur;
    const time = this.time(x);
    switch (d.k) {
      case 'pan':
        this.viewStart = d.v0 - ((x - d.x0) * 1000) / this.zoom;
        break;
      case 'scrub':
        this.ws.seek(time);
        break;
      case 'box':
        d.x1 = x;
        d.y1 = y;
        if (Math.abs(x - d.x0) > 3) d.moved = true;
        break;
      case 'move': {
        if (Math.abs(x - d.x0) > 4) d.moved = true;
        const p = model.snap(time, this.grid);
        const w = p && model.wholeOf(p);
        d.delta = w ? fracSub(w, d.anchorW) : null;
        break;
      }
      case 'rollEnd': {
        const p = model.snap(time, this.grid);
        const head = model.notes[d.head];
        if (p && model.cmp(p, notePos(head)) > 0) d.target = p;
        break;
      }
      case 'rollNew': {
        const p = model.snap(time, this.grid);
        if (p && model.cmp(p, d.head) > 0) d.end = p;
        break;
      }
      case 'erase':
        this.eraseAt(model, x, d.done);
        break;
    }
    this.invalidate();
  }

  private onPointerUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    const cur = this.current();
    if (!d || !cur) return this.invalidate();
    const { model } = cur;
    const { x } = this.pt(e);
    switch (d.k) {
      case 'box': {
        if (!d.moved) {
          if (!d.add) this.clearSelection();
          const p = model.snap(this.time(x), this.grid);
          if (p) this.setCursor(model, p);
          break;
        }
        const ta = this.time(Math.min(d.x0, d.x1));
        const tb = this.time(Math.max(d.x0, d.x1));
        if (!d.add) this.clearSelection();
        // 囲んだレーンの中のものを選ぶ（上のレーンまで囲めば、BPM・SCROLL などのマーカーも一緒に）
        const rows = this.rowsBetween(d.y0, d.y1);
        const lanes = this.lanesBetween(rows);
        if (lanes.has('notes')) {
          const [a, b] = model.noteRange(ta, tb);
          for (let i = a; i < b; i++) {
            const n = model.notes[i];
            if (n.kind !== NoteKind.Blank && n.kind !== NoteKind.RollEnd) this.selection.add(posKey(notePos(n)));
          }
        }
        for (const ev of model.events) if (ev.time >= ta && ev.time <= tb && lanes.has(laneOfEvent(ev))) this.selEvents.add(ev.line);
        this.rangeRows = rows;
        const pa = model.snap(ta, this.grid);
        const pb = model.snap(tb, this.grid);
        this.range = pa && pb ? { a: pa, b: pb } : null;
        break;
      }
      case 'move':
        if (d.moved && d.delta && d.delta.n !== 0) this.moveSelection(model, d.delta);
        break;
      case 'rollEnd':
        if (d.target) {
          const head = model.notes[d.head];
          const end = model.t.notes[head.endIdx];
          this.commit(model, { notes: [{ p: notePos(end), ch: '0' }, { p: d.target, ch: '8' }] });
        }
        break;
      case 'rollNew': {
        const end = d.end ?? model.step(d.head, this.grid, 1);
        this.placeRoll(model, d.ch, d.head, end);
        break;
      }
      case 'erase':
        if (d.done.size) {
          const idx = [...d.done].map((k) => model.byKey.get(k)!).filter((i) => i !== undefined);
          this.deleteNotes(model, idx);
        }
        break;
    }
    this.invalidate();
  }

  private eraseAt(model: LaneModel, x: number, done: Set<string>) {
    const i = this.noteAtX(model, x);
    if (i < 0) return;
    const k = posKey(notePos(model.notes[i]));
    if (done.has(k)) return;
    done.add(k);
    this.selection.add(k);
    this.invalidate();
  }

  private onDoubleClick(e: MouseEvent) {
    const cur = this.current();
    if (!cur) return;
    const { model, t } = cur;
    const { x, y } = this.pt(e);
    const row = this.rowAt(y);
    if (!row || x < LW) return;
    if (row.id === 'notes') {
      // 風船の打数を変える
      const i = this.noteAtX(model, x);
      const n = i >= 0 ? model.notes[i] : null;
      if (n && n.balloonIndex >= 0) {
        void this.ask('風船の打数', String(n.balloon), x, row.y).then((v) => {
          const num = Number(v);
          if (v === null || !Number.isInteger(num) || num < 1) return;
          this.commit(model, { balloonSet: [{ index: n.balloonIndex, value: num }] });
        });
      }
      return;
    }
    if (row.id === 'ruler' || row.id === 'wave' || row.id === 'branchview') return;
    const ev = this.eventAt(model, row.id, x);
    if (ev) {
      this.editEvent(model, ev, x, row.y);
      return;
    }
    const p = model.snap(this.time(x), this.grid);
    if (!p) return;
    this.setCursor(model, p);
    const kind = ({ bpm: 'bpm', measure: 'measure', scroll: 'scroll', gimmick: 'delay', gogo: 'gogo', barline: 'barline', lyric: 'lyric' } as const)[row.id];
    if (kind) void this.insertCommand(model, t, kind, p, x, row.y);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const { x } = this.pt(e);
    if (e.ctrlKey || e.metaKey) {
      const tx = this.time(x);
      const z = Math.max(20, Math.min(4000, this.zoom * Math.pow(1.0015, -e.deltaY)));
      this.ws.settings.laneZoom = z;
      this.viewStart = tx - ((x - LW) * 1000) / z;
      this.queueZoomSave();
    } else {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const unit = e.deltaMode === 1 ? 40 : 1;
      this.viewStart += (d * unit * 1000) / this.zoom;
    }
    this.invalidate();
  }

  private zoomTimer = 0;
  private queueZoomSave() {
    clearTimeout(this.zoomTimer);
    this.zoomTimer = window.setTimeout(() => this.ws.updateSettings({ laneZoom: this.ws.settings.laneZoom }), 400);
  }

  // ================================================================ キー

  private onKey(e: KeyboardEvent) {
    if (e.target !== this.element) return;
    const cur = this.current();
    const mod = e.ctrlKey || e.metaKey;
    const code = e.code;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    // グリッド
    if (!mod && !e.altKey && (code === 'ArrowUp' || code === 'ArrowDown')) {
      handled();
      const i = GRIDS.indexOf(this.grid as (typeof GRIDS)[number]);
      const j = Math.max(0, Math.min(GRIDS.length - 1, (i < 0 ? 3 : i) + (code === 'ArrowUp' ? 1 : -1)));
      this.ws.updateSettings({ laneGrid: GRIDS[j] });
      return;
    }
    if (!cur) return;
    const { model, t } = cur;
    const p = this.cursorPos(model);

    // カーソル移動
    if (code === 'ArrowLeft' || code === 'ArrowRight') {
      if (!p) return;
      handled();
      const dir = code === 'ArrowRight' ? 1 : -1;
      const np = mod ? model.stepMeasure(p, dir) : model.step(p, this.grid, dir);
      if (e.shiftKey) {
        this.rangeAnchor ??= p;
        this.setRange(model, this.rangeAnchor, np);
      } else if (!e.altKey) {
        this.rangeAnchor = null;
      }
      this.setCursor(model, np);
      return;
    }

    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'a') {
        handled();
        this.clearSelection();
        for (const n of model.notes) if (n.kind !== NoteKind.Blank && n.kind !== NoteKind.RollEnd) this.selection.add(posKey(notePos(n)));
        this.invalidate();
      } else if (k === 'c' || k === 'x') {
        handled();
        this.copy(model, k === 'x');
      } else if (k === 'v') {
        handled();
        if (p) this.paste(model, p);
      }
      return;
    }

    if (e.altKey) {
      const map: Record<string, CmdKind> = { KeyB: 'bpm', KeyM: 'measure', KeyS: 'scroll', KeyW: 'delay', KeyG: 'gogo', KeyN: 'barline', KeyY: 'lyric' };
      const kind = map[code];
      if (kind && p) {
        handled();
        void this.insertCommand(model, t, kind, p, this.x(model.timeAt(p)), this.row(kind === 'lyric' ? 'lyric' : 'bpm').y);
      }
      return;
    }

    if (code === 'Escape') {
      handled();
      this.clearSelection();
      this.invalidate();
      return;
    }
    if (code === 'Delete' || code === 'Backspace') {
      handled();
      if (this.selEvents.size) this.deleteNotes(model, this.selectedIndices(model, true), deleteMarkerEdits(this.ws.active!.lines, this.selEvents));
      else if (this.selection.size) this.deleteNotes(model, this.selectedIndices(model, true));
      else if (p) {
        const i = model.noteAt(p);
        if (i >= 0) this.deleteNotes(model, [i]);
        if (code === 'Backspace') this.setCursor(model, model.step(p, this.grid, -1));
      }
      return;
    }

    // ノーツを置く: D F J K = ドン、E R U I = カッ（Shift で大きい音符。キーは設定で変えられる）
    const act = actionOf(e, this.ws.settings.keymap, ['don', 'ka', 'flip', 'size', 'mirror']);
    if ((act === 'don' || act === 'ka') && this.trialKey?.(act, e.repeat)) {
      handled();
      return;
    }
    if ((act === 'don' || act === 'ka') && this.recording && this.ws.playback.isPlaying) {
      handled();
      if (!e.repeat) this.recordHit(act, code, e.shiftKey);
      return;
    }
    let ch: string | null = null;
    if (act === 'don') ch = e.shiftKey ? '3' : '1';
    else if (act === 'ka') ch = e.shiftKey ? '4' : '2';
    else if (/^(Digit|Numpad)[0-9]$/.test(code)) ch = code.slice(-1);
    if (ch !== null && p) {
      handled();
      if (ch === '5' || ch === '6' || ch === '7' || ch === '9') {
        const [a, b] = this.range && model.cmp(this.range.a, this.range.b) < 0 ? [this.range.a, this.range.b] : [p, null];
        const end = b ?? (() => {
          const w = model.wholeOf(a);
          return (w && model.posOfWhole(fracAdd(w, { n: 1, d: 4 }))) ?? model.step(a, this.grid, 1);
        })();
        this.placeRoll(model, ch, a, end);
        return;
      }
      if (ch === '8') return;
      if (ch === '0') {
        const i = model.noteAt(p);
        if (i >= 0) this.deleteNotes(model, [i]);
      } else this.placeNotes(model, [{ p, ch }]);
      if (this.ws.settings.laneAdvance && !this.ws.playback.isPlaying) this.setCursor(this.current()!.model, model.step(p, this.grid, 1));
      return;
    }

    switch (act) {
      case 'flip': // ドン⇔カッ
        handled();
        this.flip(model, p);
        return;
      case 'size': // 大小
        handled();
        this.transform(model, p, { '1': '3', '3': '1', '2': '4', '4': '2', '5': '6', '6': '5', '7': '9', '9': '7' });
        return;
      case 'mirror': // 左右反転
        handled();
        this.mirror(model);
        return;
    }
    // ツールの切り替え（Tab で選択↔前のペン）
    if (code === 'Tab' && !e.shiftKey) {
      handled();
      this.setTool(this.tool === 'select' ? '1' : 'select');
    }
  }

  private setRange(model: LaneModel, a: Pos, b: Pos) {
    const [x, y] = model.cmp(a, b) <= 0 ? [a, b] : [b, a];
    this.range = { a: x, b: y };
    this.rangeRows = null;
    this.selEvents.clear();
    this.selection.clear();
    const t0 = model.timeAt(x);
    const t1 = model.timeAt(y);
    const [i0, i1] = model.noteRange(t0, t1 - 0.01);
    for (let i = i0; i < i1; i++) {
      const n = model.notes[i];
      if (n.kind !== NoteKind.Blank && n.kind !== NoteKind.RollEnd) this.selection.add(posKey(notePos(n)));
    }
    this.invalidate();
  }

  // ================================================================ 編集

  private ctxFor(model: LaneModel): EditContext | null {
    const doc = this.ws.active;
    if (!doc) return null;
    return { lines: doc.lines, parsed: doc.parsed, section: model.t.section, chart: model.t.chart, model, opts: { width: this.ws.settings.newMeasureWidth } };
  }

  /** 書き換えを1回の操作として文章に入れる */
  private commit(model: LaneModel, change: LaneChange, record = false): boolean {
    const doc = this.ws.active;
    const ctx = this.ctxFor(model);
    if (!doc || !ctx) return false;
    let edits;
    try {
      edits = buildLaneEdits(ctx, change);
    } catch (err) {
      if (err instanceof EditError) {
        this.ws.toast(err.message, 'warn');
        return false;
      }
      throw err;
    }
    if (edits.length === 0) return true;
    const st = doc.state;
    const changes = toOffsets((l) => st.doc.line(l + 1).from, edits).sort((a, b) => a.from - b.from || a.to - b.to);
    if (record) {
      // 1回の録音（再生）ぶんを、Undo 1回で戻せるようにまとめる
      const annotations: import('@codemirror/state').Annotation<unknown>[] = [Transaction.time.of(this.recGroupTime)];
      if (this.recNewGroup) annotations.push(isolateHistory.of('before'));
      this.recNewGroup = false;
      this.recCommitting = true;
      doc.dispatch({ changes, userEvent: 'input.type.record', annotations });
      this.recCommitting = false;
    } else {
      doc.dispatch({ changes, userEvent: 'input.lane', annotations: isolateHistory.of('full') });
    }
    return true;
  }

  /** 選んだノーツの番号。withPartners なら連打の頭・終わりの相方も入れる */
  private selectedIndices(model: LaneModel, withPartners: boolean): number[] {
    const out = new Set<number>();
    for (const k of this.selection) {
      const i = model.byKey.get(k);
      if (i !== undefined) out.add(i);
    }
    if (withPartners) this.addPartners(model, out);
    return [...out];
  }

  private addPartners(model: LaneModel, set: Set<number>) {
    const tn = model.t.notes;
    for (const i of [...set]) {
      const n = model.notes[i];
      const partner = n.endIdx >= 0 ? tn[n.endIdx] : n.headIdx >= 0 ? tn[n.headIdx] : null;
      if (partner) {
        const j = model.byKey.get(posKey(notePos(partner)));
        if (j !== undefined) set.add(j);
      }
    }
  }

  private placeNotes(model: LaneModel, places: NotePlace[]) {
    // 連打の頭を上書きするときは、その終わりも消す
    const extra: NotePlace[] = [];
    for (const pl of places) {
      const i = model.noteAt(pl.p);
      if (i < 0) continue;
      const s = new Set([i]);
      this.addPartners(model, s);
      for (const j of s) if (j !== i) extra.push({ p: notePos(model.notes[j]), ch: '0' });
    }
    this.commit(model, { notes: [...extra, ...places] });
  }

  /** ノーツを消す。lineEdits で、選んだマーカーを消す書き換えも1回の操作にまとめる */
  private deleteNotes(model: LaneModel, idx: number[], lineEdits: TextEdit[] = []) {
    const set = new Set(idx);
    this.addPartners(model, set);
    if (set.size === 0 && lineEdits.length === 0) return;
    const notes = [...set].map((i) => ({ p: notePos(model.notes[i]), ch: '0' }));
    for (const i of set) this.selection.delete(posKey(notePos(model.notes[i])));
    this.commit(model, { notes, lineEdits });
  }

  private placeRoll(model: LaneModel, ch: string, head: Pos, end: Pos) {
    if (model.cmp(end, head) <= 0) return;
    const notes: NotePlace[] = [];
    // 間にあるノーツは消す
    const t0 = model.timeAt(head);
    const t1 = model.timeAt(end);
    const [a, b] = model.noteRange(t0, t1);
    const del = new Set<number>();
    for (let i = a; i < b; i++) del.add(i);
    const hi = model.noteAt(end);
    if (hi >= 0) del.add(hi);
    // 重なる連打・風船は消す（連打の中に連打は置けない）
    const tn = model.t.notes;
    model.notes.forEach((n, i) => {
      if (n.endIdx >= 0 && n.time <= t1 && tn[n.endIdx].time >= t0) del.add(i);
    });
    this.addPartners(model, del);
    for (const i of del) notes.push({ p: notePos(model.notes[i]), ch: '0' });
    notes.push({ p: head, ch, balloon: DEFAULT_BALLOON });
    notes.push({ p: end, ch: '8' });
    this.commit(model, { notes });
  }

  /** 面（ドン）と縁（カッ）を入れ替える。選んだノーツ、なければカーソルの位置のノーツ */
  private flip(model: LaneModel, p: Pos | null) {
    const count = this.transform(model, p, { '1': '2', '2': '1', '3': '4', '4': '3', A: 'B', B: 'A' });
    if (count) this.ws.toast(`${count}個のノーツの面と縁を入れ替えました`);
    else this.ws.toast('入れ替えるドン・カッがありません。先にレーンでノーツを選んでください（ドラッグ・Shift+←→・Ctrl+A で全部）', 'warn');
  }

  private transform(model: LaneModel, p: Pos | null, map: Record<string, string>): number {
    let idx = this.selectedIndices(model, false);
    if (idx.length === 0 && p) {
      const i = model.noteAt(p);
      if (i >= 0) idx = [i];
    }
    const notes: NotePlace[] = [];
    for (const i of idx) {
      const n = model.notes[i];
      const to = map[n.ch];
      if (to) notes.push({ p: notePos(n), ch: to, balloon: n.balloonIndex >= 0 ? n.balloon : undefined });
    }
    return notes.length && this.commit(model, { notes }) ? notes.length : 0;
  }

  /** 選んだ範囲を左右反転 */
  private mirror(model: LaneModel) {
    const idx = this.selectedIndices(model, true);
    if (idx.length < 1) return;
    const items = idx.map((i) => ({ n: model.notes[i], w: model.wholeOf(notePos(model.notes[i]))! }));
    let lo = items[0].w;
    let hi = items[0].w;
    if (this.range) {
      lo = model.wholeOf(this.range.a) ?? lo;
      hi = model.wholeOf(this.range.b) ?? hi;
      // 範囲の終わりは次のグリッドの頭なので、1目盛り手前を端にする
      const last = model.step(this.range.b, this.grid, -1);
      hi = model.wholeOf(last) ?? hi;
    } else {
      for (const it of items) {
        if (fracCmp(it.w, lo) < 0) lo = it.w;
        if (fracCmp(it.w, hi) > 0) hi = it.w;
      }
    }
    const sum = fracAdd(lo, hi);
    const notes: NotePlace[] = items.map((it) => ({ p: notePos(it.n), ch: '0' }));
    const tn = model.t.notes;
    const newSel: string[] = [];
    for (const it of items) {
      const n = it.n;
      if (n.kind === NoteKind.RollEnd) continue;
      let w = fracSub(sum, it.w);
      if (n.endIdx >= 0) {
        // 連打は頭と終わりを入れ替える
        const end = tn[n.endIdx];
        const we = model.wholeOf(notePos(end));
        if (!we) continue;
        w = fracSub(sum, we);
        const pe = model.posOfWhole(fracSub(sum, it.w));
        if (pe) notes.push({ p: pe, ch: '8' });
      }
      const p = model.posOfWhole(w);
      if (!p) continue;
      notes.push({ p, ch: n.ch, balloon: n.balloonIndex >= 0 ? n.balloon : undefined });
      newSel.push(posKey(p));
    }
    if (this.commit(model, { notes })) this.selection = new Set(newSel);
  }

  private moveSelection(model: LaneModel, delta: Frac) {
    const idx = this.selectedIndices(model, true);
    const notes: NotePlace[] = idx.map((i) => ({ p: notePos(model.notes[i]), ch: '0' }));
    const newSel: string[] = [];
    for (const i of idx) {
      const n = model.notes[i];
      const w = model.wholeOf(notePos(n));
      const p = w && model.posOfWhole(fracAdd(w, delta));
      if (!p) {
        this.ws.toast('譜面の外には移動できません', 'warn');
        return;
      }
      notes.push({ p, ch: n.ch, balloon: n.balloonIndex >= 0 ? n.balloon : undefined });
      if (n.kind !== NoteKind.RollEnd) newSel.push(posKey(p));
    }
    if (this.commit(model, { notes })) {
      this.selection = new Set(newSel);
      this.selEvents.clear(); // つかんで動かすのはノーツだけ
      this.rangeRows = null;
      if (this.range) {
        const a = model.wholeOf(this.range.a);
        const b = model.wholeOf(this.range.b);
        const pa = a && model.posOfWhole(fracAdd(a, delta));
        const pb = b && model.posOfWhole(fracAdd(b, delta));
        this.range = pa && pb ? { a: pa, b: pb } : null;
      }
    }
  }

  /** 選んだマーカー（時刻の順） */
  private selectedEvents(model: LaneModel): TimedEvent[] {
    return this.selEvents.size ? model.events.filter((e) => this.selEvents.has(e.line)) : [];
  }

  private copy(model: LaneModel, cut: boolean) {
    const doc = this.ws.active;
    if (!doc) return;
    const evs = this.selectedEvents(model);
    const notes = this.clipOfSelection(model, evs);
    const mk = copyMarkers(model, doc.lines, evs, notes?.base ?? null, !!notes);
    const items = notes?.items ?? [];
    if (!items.length && !mk.items.length) {
      this.ws.toast(evs.length ? '分岐の区切りなどの命令はコピーできません' : '先にレーンで、ノーツかマーカーを選んでください（クリック・ドラッグ・Shift+←→）', 'warn');
      return;
    }
    clipboard = { items, markers: mk.items };
    const what = [items.length ? `ノーツ${items.filter((it) => it.ch !== '8').length}個` : '', mk.items.length ? `マーカー${mk.items.length}個` : ''].filter(Boolean).join('と');
    const extra: string[] = [];
    if (mk.measuresLeft) extra.push('拍子は小節の長さが変わるので入れていません（拍子のマーカーだけを選べばコピーできます）');
    if (mk.skipped) extra.push('分岐の区切りなどの命令は入れていません');
    if (!mk.items.length && !evs.length) {
      const left = this.unselectedMarkers(model);
      if (left) extra.push(`範囲のマーカー${left}個は入っていません（上のレーンまで囲むと一緒に選べます）`);
    }
    if (cut) {
      const lineEdits = cutMarkerEdits(doc.lines, mk.events);
      this.selEvents.clear();
      this.deleteNotes(model, this.selectedIndices(model, true), lineEdits);
    }
    this.ws.toast(`${what}を${cut ? '切り取り' : 'コピーし'}ました${extra.length ? '。' + extra.join('。') : ''}`);
  }

  /** 選んだ範囲の中の、選んでいないマーカーの数 */
  private unselectedMarkers(model: LaneModel): number {
    if (!this.range) return 0;
    const t0 = model.timeAt(this.range.a) - 0.01;
    const t1 = model.timeAt(this.range.b) - 0.01;
    return model.events.filter((e) => e.time >= t0 && e.time < t1 && isCopyable(e) && !this.selEvents.has(e.line)).length;
  }

  /** 選んだノーツを、最初のノーツ（範囲があれば範囲の頭）からの位置で */
  private clipOfSelection(model: LaneModel, evs: readonly TimedEvent[] = []): { items: RhythmItem[]; base: Frac } | null {
    const idx = this.selectedIndices(model, true);
    if (idx.length === 0) return null;
    const items = idx.map((i) => ({ n: model.notes[i], w: model.wholeOf(notePos(model.notes[i]))! })).filter((x) => x.w);
    let base = items[0].w;
    for (const it of items) if (fracCmp(it.w, base) < 0) base = it.w;
    if (this.range) {
      const ra = model.wholeOf(this.range.a);
      if (ra && fracCmp(ra, base) < 0) base = ra;
    }
    // 一緒に選んだマーカーのほうが前にあれば、それを頭にする
    for (const e of evs) {
      const w = isCopyable(e) && e.type !== 'measure' ? eventWhole(model, e) : null;
      if (w && fracCmp(w, base) < 0) base = w;
    }
    items.sort((x, y) => fracCmp(x.w, y.w));
    return { base, items: items.map((it) => ({ w: fracSub(it.w, base), ch: it.n.ch, balloon: it.n.balloonIndex >= 0 ? it.n.balloon : undefined })) };
  }

  private paste(model: LaneModel, at: Pos) {
    if (clipboard) this.placeItems(model, at, clipboard.items, clipboard.markers);
  }

  private placeItems(model: LaneModel, at: Pos, items: readonly RhythmItem[], markers: readonly MarkerItem[] = []): boolean {
    const base = model.wholeOf(at);
    const doc = this.ws.active;
    if (!base || !doc) return false;
    const notes: NotePlace[] = [];
    const newSel: string[] = [];
    for (const it of items) {
      const p = model.posOfWhole(fracAdd(base, it.w));
      if (!p) continue;
      notes.push({ p, ch: it.ch, balloon: it.balloon });
      if (it.ch !== '8') newSel.push(posKey(p));
    }
    const mk = pasteMarkers(model, doc.lines, at, markers);
    if (notes.length < items.length || mk.outside) this.ws.toast('譜面の終わりより後ろのものは置けませんでした', 'warn');
    if (!notes.length && !mk.placed.length) return false;
    if (!this.commit(model, { notes, ...mk.change })) return false;
    this.clearSelection();
    this.selection = new Set(newSel);
    const cur = this.current();
    if (cur) this.selEvents = new Set(findPlaced(cur.model, mk.placed));
    if (mk.replaced) this.ws.toast(`同じ位置にあったマーカー${mk.replaced}個の値を置き換えました`);
    return true;
  }

  // ---------------------------------------------------------------- ギミック（スクロール）

  private openGimmicks(anchor: HTMLElement) {
    if (this.popover?.classList.contains('gimmick-pop')) {
      this.closePopover();
      return;
    }
    this.closePopover();
    const box = document.createElement('div');
    box.className = 'lane-popover rhythm-pop gimmick-pop';
    const wrap = this.canvas.parentElement!;
    const ar = anchor.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const x = Math.max(4, Math.min(ar.left - wr.left, this.w - 290));
    box.style.left = `${x}px`;
    box.style.top = '4px';
    const list = document.createElement('div');
    list.className = 'rhythm-list';
    const head = (text: string) => {
      const h = document.createElement('div');
      h.className = 'rhythm-title';
      h.textContent = text;
      list.append(h);
    };
    const item = (label: string, title: string, fn: () => void) => {
      const b = document.createElement('button');
      b.className = 'rhythm-use';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', () => {
        this.closePopover();
        this.element.focus();
        fn();
      });
      list.append(b);
    };
    head('スクロールの速さ（選んだノーツ）');
    item('選んだノーツの SCROLL を変える…', '選んだノーツだけ SCROLL を変えて、後ろは元に戻す（#SCROLL を自動で入れます）', () => void this.gPerNote(x));
    item('二重スクロール（1つおき）…', '選んだノーツを、ノーツ1つごと、または1小節・1/2・1/4・1/8・1/16小節ごとに交互に別の SCROLL にする', () => void this.gAlternate(x));
    head('スクロールのカーブ（選んだ範囲）');
    item('少しずつ変える…', '範囲の始めから終わりまで、SCROLL を少しずつ変える（例：0.5 → 2.0）', () => void this.gCurve(x));
    head('見た目の速さ');
    item('見た目の速さから SCROLL を出す…', '「BPM × SCROLL」が同じなら同じ速さで流れます。目標の速さから SCROLL を計算して入れる', () => void this.gVisual(x));
    item('BPM が変わっても速さを保つ（範囲）', '範囲の中の BPM が変わる所に #SCROLL を入れて、見た目の流れる速さを範囲の始めのまま保つ', () => this.gKeepVisual());
    head('ひな形');
    item('停止（範囲の間止める）', '範囲の間、画面のノーツを止める（#HBSCROLL と #HISPEED 0 を使います）', () => this.gHispeed(0));
    item('途中で速さを変える…（範囲）', '範囲の間だけ、画面のノーツ全部の流れる速さを何倍かにする（#HISPEED を使います）', () => void this.gHispeedAsk(x));
    item('逆走（選んだノーツ）', '選んだノーツを反対側から流す（SCROLL をマイナスにする）', () => this.gSimple('reverse'));
    item('下から来る（選んだノーツ）', '選んだノーツを下から来るようにする（SCROLL を 0+□i にする。OpenTaiko の向き）', () => this.gSimple('below'));
    item('上から来る（選んだノーツ）', '選んだノーツを上から来るようにする（SCROLL を 0-□i にする。OpenTaiko の向き）', () => this.gSimple('above'));
    head('解除（元に戻す）');
    item('SCROLL を解除（範囲・選んだノーツ）', '選んだ範囲（なければ選んだノーツ）の #SCROLL を消して、範囲の前の速さに戻す。範囲の後ろの速さは変えません', () => this.gClear(false));
    item('ギミックをまとめて解除（範囲・選んだノーツ）', '#SCROLL に加えて #HISPEED・#HBSCROLL・#BMSCROLL・#NMSCROLL も消す（停止や途中の速さ変更も戻す）。範囲の後ろの流れ方は変えません', () => this.gClear(true));
    box.append(list);
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closePopover();
        this.element.focus();
      }
    });
    wrap.append(box);
    this.popover = box;
    const outside = (e: PointerEvent) => {
      if (this.popover !== box) {
        document.removeEventListener('pointerdown', outside, true);
        return;
      }
      if (!box.contains(e.target as Node) && e.target !== anchor) {
        document.removeEventListener('pointerdown', outside, true);
        this.closePopover();
      }
    };
    document.addEventListener('pointerdown', outside, true);
  }

  /** ギミックの操作を1回の書き換えとして入れる。うまくいけば true */
  private gRun(make: (model: LaneModel, lines: readonly string[], parsed: ParsedTja) => LaneChange, done: string): boolean {
    const cur = this.current();
    const doc = this.ws.active;
    if (!cur || !doc) return false;
    let change: LaneChange;
    try {
      change = make(cur.model, doc.lines, doc.parsed);
    } catch (err) {
      if (err instanceof GimmickError || err instanceof EditError) {
        this.ws.toast(err.message, 'warn');
        return false;
      }
      throw err;
    }
    if (!this.commit(cur.model, change)) return false;
    this.ws.toast(done);
    return true;
  }

  private gTargets(model: LaneModel): number[] {
    return this.selectedIndices(model, true);
  }

  private gRange(model: LaneModel): { a: Pos; b: Pos } {
    if (!this.range || model.cmp(this.range.a, this.range.b) >= 0) throw new GimmickError('先にレーンで範囲を選んでください（ドラッグか Shift+←→）');
    return this.range;
  }

  /** 選んだノーツのうち最初のノーツの SCROLL（入力欄の初めの値に使う） */
  private gFirstScroll(model: LaneModel): Complex {
    const idx = this.gTargets(model).sort((x, y) => model.cmp(notePos(model.notes[x]), notePos(model.notes[y])));
    const n = idx.length ? model.notes[idx[0]] : null;
    return n ? { re: n.scrollRe, im: n.scrollIm } : { re: 1, im: 0 };
  }

  private needSelection(model: LaneModel): boolean {
    if (this.gTargets(model).length) return true;
    this.ws.toast('先にレーンでノーツを選んでください（クリック・ドラッグ・Shift+←→）', 'warn');
    return false;
  }

  private async gPerNote(x: number) {
    const cur = this.current();
    if (!cur || !this.needSelection(cur.model)) return;
    const v = await this.openForm('選んだノーツの SCROLL', [{ kind: 'text', key: 'v', label: 'SCROLL（1+2i のような複素数も可）', value: scrollText(this.gFirstScroll(cur.model)) }], 'まとめて変える', x);
    if (!v) return;
    const s = readScroll(v.v);
    if (!s) return this.ws.toast('SCROLL の数が読めません', 'warn');
    this.gRun((m, lines, parsed) => perNoteScroll(m, parsed, lines, this.gTargets(m), () => s), `選んだノーツの SCROLL を ${scrollText(s)} にしました（後ろは元に戻します）`);
  }

  private async gAlternate(x: number) {
    const cur = this.current();
    if (!cur || !this.needSelection(cur.model)) return;
    const base = this.gFirstScroll(cur.model);
    const v = await this.openForm(
      '二重スクロール（1つおき）',
      [
        { kind: 'select', key: 'unit', label: '切り替える単位', value: this.altUnit, options: ALTERNATE_UNIT_LABELS },
        { kind: 'info', key: 'out', text: '' },
        { kind: 'text', key: 'v', label: '交互に入れる SCROLL', value: scrollText({ re: base.re * 2, im: base.im * 2 }) },
        { kind: 'check', key: 'heads', label: '区切り目の音符だけにつける（小節ごとの単位のとき）', value: this.altHeads },
        { kind: 'check', key: 'big', label: 'SCROLL を変えた音符を大音符にする', value: this.altBig },
      ],
      '入れる',
      x,
      (vals) => {
        const now = `いま ${scrollText(base)}`;
        if (vals.unit === 'notes') return `ノーツの1つ目・3つ目…はそのまま（${now}）。2つ目・4つ目…を下の値にします。`;
        const label = ALTERNATE_UNIT_LABELS.find(([k]) => k === vals.unit)?.[1] ?? '';
        if (vals.heads === 'true') return `${label}に区切り、区切りの頭ちょうどにあるノーツを全部下の値にします（交互にはしません）。ほかのノーツはそのまま（${now}）。`;
        return `${label}に区切り、最初のノーツがある区切りはそのまま（${now}）。次の区切りの中のノーツは全部下の値、その次はそのまま…と交互にします。ノーツのない区切りも1つと数えます。`;
      },
    );
    if (!v) return;
    const s = readScroll(v.v);
    if (!s) return this.ws.toast('SCROLL の数が読めません', 'warn');
    this.altUnit = v.unit;
    this.altHeads = v.heads === 'true';
    this.altBig = v.big === 'true';
    const unit: AlternateUnit = v.unit === 'notes' ? 'notes' : Number(v.unit);
    const label = ALTERNATE_UNIT_LABELS.find(([k]) => k === v.unit)?.[1] ?? '';
    const opts = { headsOnly: this.altHeads, big: this.altBig };
    const how = unit !== 'notes' && opts.headsOnly ? `${label}の区切り目の音符に` : `${label}に交互に`;
    this.gRun((m, lines, parsed) => alternateScroll(m, parsed, lines, this.gTargets(m), s, unit, opts), `${how} SCROLL ${scrollText(s)} を入れました${opts.big ? '（大音符）' : ''}`);
  }

  private async gCurve(x: number) {
    const cur = this.current();
    if (!cur) return;
    let r: { a: Pos; b: Pos };
    try {
      r = this.gRange(cur.model);
    } catch (err) {
      if (err instanceof GimmickError) return this.ws.toast(err.message, 'warn');
      throw err;
    }
    const doc = this.ws.active;
    if (!doc) return;
    const from = scrollAt(cur.model, doc.parsed, r.a, true);
    const v = await this.openForm(
      'スクロールのカーブ',
      [
        { kind: 'text', key: 'from', label: '始めの SCROLL', value: scrollText(from) },
        { kind: 'text', key: 'to', label: '終わりの SCROLL', value: scrollText({ re: from.re * 2, im: from.im * 2 }) },
        { kind: 'select', key: 'ease', label: '変わり方', value: 'linear', options: (Object.keys(EASE_LABELS) as Ease[]).map((k) => [k, EASE_LABELS[k]]) },
        { kind: 'select', key: 'step', label: '入れる所', value: 'notes', options: [['notes', 'ノーツごと'], ['4', '4分ごと'], ['8', '8分ごと'], ['16', '16分ごと'], ['32', '32分ごと']] },
        { kind: 'check', key: 'restore', label: '範囲の後ろは元の SCROLL に戻す', value: true },
      ],
      '入れる',
      x,
    );
    if (!v) return;
    const f = readScroll(v.from);
    const t = readScroll(v.to);
    if (!f || !t) return this.ws.toast('SCROLL の数が読めません', 'warn');
    const step = v.step === 'notes' ? 'notes' : Number(v.step);
    this.gRun(
      (m, lines, parsed) => scrollCurve(m, parsed, lines, r.a, r.b, { from: f, to: t, ease: v.ease as Ease, step, restore: v.restore === 'true' }),
      `SCROLL を ${scrollText(f)} から ${scrollText(t)} へ少しずつ変えました`,
    );
  }

  private async gVisual(x: number) {
    const cur = this.current();
    const doc = this.ws.active;
    if (!cur || !doc) return;
    const model = cur.model;
    const targets = this.gTargets(model);
    const p = this.cursorPos(model);
    if (!targets.length && !p) return;
    const time = targets.length ? model.timeAt(notePos(model.notes[targets.slice().sort((a, b) => model.cmp(notePos(model.notes[a]), notePos(model.notes[b])))[0]])) : model.timeAt(p!);
    const bpm = bpmPointAt(cur.t.bpmPoints[model.branch], time + 0.0005).bpm;
    const s = targets.length ? this.gFirstScroll(model) : scrollAt(model, doc.parsed, p!, true);
    const mode = targets.length ? modeAt(model, notePos(model.notes[targets[0]])).mode : modeAt(model, p!).mode;
    const vis = visualBpm(bpm, s);
    const where = targets.length ? `選んだノーツ（${targets.length}個）` : 'カーソルの位置';
    const fields: FormField[] = [
      { kind: 'info', text: `${where}：BPM ${num(bpm)} × SCROLL ${scrollText(s)} ＝ 見た目の速さ ${num(vis)}` },
      { kind: 'text', key: 'v', label: '目標の見た目の速さ', value: num(vis) },
      { kind: 'info', key: 'out', text: '' },
    ];
    if (mode !== ScrollMode.Normal) fields.push({ kind: 'info', text: mode === ScrollMode.BM ? 'ここは #BMSCROLL なので、SCROLL を変えても見た目は変わりません。' : 'ここは #HBSCROLL なので、見た目の速さは BPM × HISPEED × SCROLL で決まります。' });
    const calc = (vals: Record<string, string>) => {
      const target = Number(vals.v);
      if (!vals.v.trim() || !Number.isFinite(target)) return '数を入れてください';
      try {
        const ns = scrollForVisual(target, bpm, s);
        const nb = Math.abs(s.re) + Math.abs(s.im) > 0 ? target / Math.hypot(s.re, s.im) : NaN;
        return `→ SCROLL ${scrollText(ns)} にすると同じ速さ（SCROLL をそのままにするなら BPM ${num(nb)} と同じ。BPM を変えるとノーツの時刻も変わるので、ここでは入れません）`;
      } catch {
        return '計算できません';
      }
    };
    const v = await this.openForm('見た目の速さから SCROLL を出す', fields, targets.length ? '選んだノーツに入れる' : 'カーソルの位置に入れる', x, calc);
    if (!v) return;
    const target = Number(v.v);
    if (!v.v.trim() || !Number.isFinite(target)) return this.ws.toast('数が読めません', 'warn');
    if (targets.length) {
      this.gRun(
        (m, lines, parsed) => perNoteScroll(m, parsed, lines, this.gTargets(m), (n) => scrollForVisual(target, n.bpm, { re: n.scrollRe, im: n.scrollIm })),
        `選んだノーツの見た目の速さを ${num(target)} にしました`,
      );
      return;
    }
    const at = p!;
    this.gRun((m, lines) => {
      const ns = scrollForVisual(target, bpm, s);
      const same = m.events.find((e) => e.type === 'scroll' && m.cmp(eventPos(e), at) === 0);
      if (same) return { lineEdits: [editCommandArg(lines, same.line, scrollText(ns))] };
      return { commands: [{ p: at, text: `#SCROLL ${scrollText(ns)}` }] };
    }, `カーソルの位置に SCROLL を入れました（見た目の速さ ${num(target)}）`);
  }

  private gKeepVisual() {
    this.gRun((m, lines, parsed) => {
      const r = this.gRange(m);
      return keepVisualSpeed(m, parsed, lines, r.a, r.b);
    }, 'BPM が変わる所に #SCROLL を入れて、見た目の速さを保つようにしました');
  }

  private async gHispeedAsk(x: number) {
    const cur = this.current();
    if (!cur) return;
    if (!this.range || cur.model.cmp(this.range.a, this.range.b) >= 0) return this.ws.toast('先にレーンで範囲を選んでください（ドラッグか Shift+←→）', 'warn');
    const v = await this.openForm(
      '途中で速さを変える',
      [
        { kind: 'info', text: '範囲の間だけ、画面のノーツ全部の流れる速さを何倍かにします。ノーツが判定枠に来る時刻は変わりません。' },
        { kind: 'text', key: 'k', label: '速さの倍率（0 で停止）', value: '2' },
      ],
      '入れる',
      x,
    );
    if (!v) return;
    const k = Number(v.k);
    if (!v.k.trim() || !Number.isFinite(k)) return this.ws.toast('倍率の数が読めません', 'warn');
    this.gHispeed(k);
  }

  private gHispeed(k: number) {
    let info: { notesInside: number; addedHb: boolean } | null = null;
    const ok = this.gRun((m) => {
      const r = this.gRange(m);
      const res = hispeedSection(m, r.a, r.b, k);
      info = res;
      return res.change;
    }, k === 0 ? '範囲の間、ノーツが止まるようにしました' : `範囲の間、流れる速さを ${num(k)} 倍にしました`);
    if (!ok || !info) return;
    const { notesInside, addedHb } = info as { notesInside: number; addedHb: boolean };
    const notes: string[] = [];
    if (addedHb) notes.push('#HBSCROLL を入れたので、ここから後ろは HB スクロールで流れます');
    if (k === 0 && notesInside > 0) notes.push(`止める範囲の中にノーツが ${notesInside} 個あり、止まっている間は判定枠に重なって見えます`);
    if (notes.length) this.ws.toast(notes.join('。') + '。', 'warn');
  }

  private gClear(all: boolean) {
    const cur = this.current();
    if (!cur) return;
    const useRange = !!this.range && cur.model.cmp(this.range.a, this.range.b) < 0;
    if (!useRange && !this.gTargets(cur.model).length) return this.ws.toast('先にレーンで範囲かノーツを選んでください（ドラッグか Shift+←→）', 'warn');
    let res: { removed: number; restored: string[] } | null = null;
    const ok = this.gRun((m, lines, parsed) => {
      const r = useRange && this.range ? clearGimmicks(m, parsed, lines, this.range.a, this.range.b, all) : clearGimmicksOfNotes(m, parsed, lines, this.gTargets(m), all);
      res = r;
      return r.change;
    }, all ? 'スクロールのギミックを解除しました' : 'SCROLL を解除して、元の速さに戻しました');
    if (!ok || !res) return;
    const { removed, restored } = res as { removed: number; restored: string[] };
    const msg = `命令を ${removed} 個消しました` + (restored.length ? `。後ろの流れ方を変えないように、範囲の終わりに ${restored.join('・')} を入れました` : '');
    this.ws.toast(msg);
  }

  private gSimple(kind: 'reverse' | 'below' | 'above') {
    const cur = this.current();
    if (!cur || !this.needSelection(cur.model)) return;
    if (kind === 'reverse') this.gRun((m, lines, parsed) => reverseScroll(m, parsed, lines, this.gTargets(m)), '選んだノーツを逆走にしました');
    else this.gRun((m, lines, parsed) => verticalScroll(m, parsed, lines, this.gTargets(m), kind), `選んだノーツが${kind === 'below' ? '下' : '上'}から来るようにしました（OpenTaiko の向き）`);
  }

  /** いくつかの入力欄をまとめて出す（Enter・ボタンで決定、Esc でやめる） */
  private openForm(title: string, fields: FormField[], okLabel: string, x: number, live?: (vals: Record<string, string>) => string): Promise<Record<string, string> | null> {
    this.closePopover();
    return new Promise((resolve) => {
      const box = document.createElement('form');
      box.className = 'lane-popover gimmick-form';
      const h = document.createElement('div');
      h.className = 'rhythm-title';
      h.textContent = title;
      box.append(h);
      const getters: Record<string, () => string> = {};
      let outEl: HTMLElement | null = null;
      let first: HTMLInputElement | null = null;
      for (const f of fields) {
        if (f.kind === 'info') {
          const d = document.createElement('div');
          d.className = 'gimmick-info';
          d.textContent = f.text;
          if (f.key === 'out') outEl = d;
          box.append(d);
          continue;
        }
        const l = document.createElement('label');
        if (f.kind === 'check') {
          const c = document.createElement('input');
          c.type = 'checkbox';
          c.checked = f.value;
          getters[f.key] = () => String(c.checked);
          l.append(c, document.createTextNode(f.label));
        } else if (f.kind === 'select') {
          const s = document.createElement('select');
          for (const [val, text] of f.options) {
            const o = document.createElement('option');
            o.value = val;
            o.textContent = text;
            s.append(o);
          }
          s.value = f.value;
          getters[f.key] = () => s.value;
          l.append(document.createTextNode(f.label), s);
        } else {
          const input = document.createElement('input');
          input.value = f.value;
          input.spellcheck = false;
          getters[f.key] = () => input.value;
          first ??= input;
          l.append(document.createTextNode(f.label), input);
        }
        box.append(l);
      }
      const vals = () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()]));
      const refresh = () => {
        if (live && outEl) outEl.textContent = live(vals());
      };
      box.addEventListener('input', refresh);
      box.addEventListener('change', refresh);
      refresh();
      const btns = document.createElement('div');
      btns.className = 'gimmick-btns';
      const ok = document.createElement('button');
      ok.type = 'submit';
      ok.textContent = okLabel;
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'やめる';
      btns.append(ok, cancel);
      box.append(btns);
      const wrap = this.canvas.parentElement!;
      box.style.left = `${Math.max(4, Math.min(x, this.w - 330))}px`;
      box.style.top = '4px';
      let done = false;
      const finish = (v: Record<string, string> | null) => {
        if (done) return;
        done = true;
        document.removeEventListener('pointerdown', outside, true);
        this.closePopover();
        this.element.focus();
        resolve(v);
      };
      const outside = (e: PointerEvent) => {
        if (this.popover !== box) {
          finish(null);
          return;
        }
        if (!box.contains(e.target as Node)) finish(null);
      };
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        finish(vals());
      });
      cancel.addEventListener('click', () => finish(null));
      box.addEventListener('pointerdown', (e) => e.stopPropagation());
      box.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      });
      wrap.append(box);
      this.popover = box;
      setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
      if (first) {
        first.focus();
        first.select();
      } else ok.focus();
    });
  }

  // ---------------------------------------------------------------- リズム辞書・小節の操作

  private openRhythms(anchor: HTMLElement) {
    if (this.popover?.classList.contains('rhythm-pop')) {
      this.closePopover();
      return;
    }
    this.closePopover();
    const box = document.createElement('div');
    box.className = 'lane-popover rhythm-pop';
    const wrap = this.canvas.parentElement!;
    const ar = anchor.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    box.style.left = `${Math.max(4, Math.min(ar.left - wr.left, this.w - 260))}px`;
    box.style.top = '4px';
    const title = document.createElement('div');
    title.className = 'rhythm-title';
    title.textContent = 'クリックでカーソルの位置に置く';
    box.append(title);
    const list = document.createElement('div');
    list.className = 'rhythm-list';
    const user = sanitizeRhythms(this.ws.settings.rhythms);
    const addRow = (r: Rhythm, userIndex: number) => {
      const row = document.createElement('div');
      row.className = 'rhythm-row';
      const b = document.createElement('button');
      b.className = 'rhythm-use';
      b.textContent = r.name;
      b.title = rhythmLabel(r.items);
      b.addEventListener('click', () => {
        const cur = this.current();
        const p = cur && this.cursorPos(cur.model);
        this.closePopover();
        this.element.focus();
        if (!cur || !p) return;
        if (this.placeItems(cur.model, p, r.items)) this.ws.toast(`「${r.name}」を置きました`);
      });
      row.append(b);
      if (userIndex >= 0) {
        const del = document.createElement('button');
        del.className = 'rhythm-del';
        del.textContent = '×';
        del.title = 'このリズムを辞書から消す';
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          const next = user.filter((_, i) => i !== userIndex);
          this.ws.updateSettings({ rhythms: next });
          this.closePopover();
          this.openRhythms(anchor);
        });
        row.append(del);
      }
      list.append(row);
    };
    user.forEach((r, i) => addRow(r, i));
    if (user.length) {
      const hr = document.createElement('div');
      hr.className = 'rhythm-sep';
      list.append(hr);
    }
    BUILTIN_RHYTHMS.forEach((r) => addRow(r, -1));
    box.append(list);
    const save = document.createElement('button');
    save.className = 'rhythm-save';
    save.textContent = '＋ 選んだノーツを登録';
    save.addEventListener('click', () => void this.saveRhythm(anchor));
    box.append(save);
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closePopover();
        this.element.focus();
      }
    });
    wrap.append(box);
    this.popover = box;
    const outside = (e: PointerEvent) => {
      if (this.popover !== box) {
        document.removeEventListener('pointerdown', outside, true);
        return;
      }
      if (!box.contains(e.target as Node) && e.target !== anchor) {
        document.removeEventListener('pointerdown', outside, true);
        this.closePopover();
      }
    };
    document.addEventListener('pointerdown', outside, true);
  }

  private async saveRhythm(anchor: HTMLElement) {
    const cur = this.current();
    const clip = cur && this.clipOfSelection(cur.model);
    if (!cur || !clip) {
      this.closePopover();
      this.element.focus();
      this.ws.toast('先にレーンで、登録したいノーツを選んでください（ドラッグか Shift+←→）', 'warn');
      return;
    }
    const ar = anchor.getBoundingClientRect();
    const wr = this.canvas.parentElement!.getBoundingClientRect();
    const v = await this.ask('リズムの名前', rhythmLabel(clip.items), ar.left - wr.left, 0);
    if (v === null || !v.trim()) return;
    const list = sanitizeRhythms(this.ws.settings.rhythms);
    list.unshift({ name: v.trim().slice(0, 40), items: clip.items });
    this.ws.updateSettings({ rhythms: list.slice(0, 100) });
    this.ws.toast(`「${v.trim()}」をリズム辞書に登録しました（「リズム」ボタンから置けます）`);
  }

  /** 選んだ範囲の小節（なければカーソルの小節）。表示の順で、tm（tja に書かれた順の番号）の並び */
  private targetMeasures(model: LaneModel): number[] {
    if (this.range && model.cmp(this.range.a, this.range.b) < 0) {
      const ia = model.byTm.get(this.range.a.tm)?.order ?? 0;
      let ib = model.byTm.get(this.range.b.tm)?.order ?? ia;
      // 範囲の終わりが小節の頭ちょうどなら、その小節は入れない
      if (ib > ia && this.range.b.pos.n === 0) ib--;
      return model.measures.slice(ia, ib + 1).map((m) => m.tm);
    }
    const p = this.cursorPos(model);
    return p ? [p.tm] : [];
  }

  private measureNos(model: LaneModel, tms: readonly number[]): string {
    const a = model.byTm.get(tms[0])?.no;
    const b = model.byTm.get(tms[tms.length - 1])?.no;
    return a === b ? `小節 ${a}` : `小節 ${a}〜${b}`;
  }

  private async repeatMeasures() {
    const cur = this.current();
    const chart = this.chartBlock();
    const doc = this.ws.active;
    if (!cur || !chart || !doc) return;
    const tms = this.targetMeasures(cur.model);
    if (!tms.length) return;
    const v = await this.ask(`${this.measureNos(cur.model, tms)} を何回くり返す？`, '1', LW + 8, 0);
    if (v === null) return;
    const times = Number(v.trim());
    try {
      const edits = repeatEdits(doc.lines, chart, Math.min(...tms), Math.max(...tms), times);
      if (this.commit(cur.model, { lineEdits: edits })) {
        this.clearSelection();
        this.ws.toast(`${this.measureNos(cur.model, tms)} を ${times} 回くり返して、後ろに写しました`);
      }
    } catch (err) {
      if (err instanceof MeasureOpError) this.ws.toast(err.message, 'warn');
      else throw err;
    }
  }

  private resample(factor: 2 | 0.5) {
    const cur = this.current();
    const chart = this.chartBlock();
    const doc = this.ws.active;
    if (!cur || !chart || !doc) return;
    const tms = this.targetMeasures(cur.model);
    if (!tms.length) return;
    try {
      const edits = resampleEdits(doc.lines, chart, tms, factor);
      if (this.commit(cur.model, { lineEdits: edits })) {
        this.ws.toast(`${this.measureNos(cur.model, tms)} の文字数を${factor === 2 ? '2倍' : '半分'}にしました（ノーツの時刻はそのままです）`);
      }
    } catch (err) {
      if (err instanceof MeasureOpError) this.ws.toast(err.message, 'warn');
      else throw err;
    }
  }

  // ---------------------------------------------------------------- 命令

  private async insertCommand(model: LaneModel, t: TimedChart, kind: CmdKind, p: Pos, x: number, y: number) {
    const time = model.timeAt(p);
    const before = stateAtTime(t, time - 0.01, model.branch);
    const same = (types: TimedEventType[]) =>
      model.events.find((e) => types.includes(e.type) && e.textMeasure === p.tm && fracCmp(e.divs ? { n: e.div, d: e.divs } : ZERO, p.pos) === 0);
    const put = (text: string, at: Pos = p) => this.commit(model, { commands: [{ p: at, text }] });
    const editExisting = (types: TimedEventType[]) => {
      const ev = same(types);
      if (ev) {
        this.editEvent(model, ev, x, y);
        return true;
      }
      return false;
    };
    switch (kind) {
      case 'bpm': {
        if (editExisting(['bpm'])) return;
        const v = await this.ask('BPM', fmt(before.bpm), x, y);
        if (v && isNum(v)) put(`#BPMCHANGE ${v.trim()}`);
        return;
      }
      case 'scroll': {
        if (editExisting(['scroll'])) return;
        const v = await this.ask('SCROLL（複素数も可: 1+2i）', fmt(before.scrollRe) + (before.scrollIm ? `${before.scrollIm >= 0 ? '+' : ''}${fmt(before.scrollIm)}i` : ''), x, y);
        if (v && v.trim()) put(`#SCROLL ${v.trim()}`);
        return;
      }
      case 'delay': {
        if (editExisting(['delay'])) return;
        const v = await this.ask('DELAY（秒）', '0', x, y);
        if (v && isNum(v)) put(`#DELAY ${v.trim()}`);
        return;
      }
      case 'measure': {
        const at: Pos = { tm: p.tm, pos: ZERO };
        const ev = model.events.find((e) => e.type === 'measure' && e.textMeasure === p.tm && e.div === 0);
        if (ev) return this.editEvent(model, ev, x, y);
        const m = model.byTm.get(p.tm)!;
        const v = await this.ask(`拍子（小節 ${m.no} の頭から）`, `${fmt(m.sigNum)}/${fmt(m.sigDen)}`, x, y);
        if (v && /^\s*[\d.]+\s*\/\s*[\d.]+\s*$/.test(v)) put(`#MEASURE ${v.replace(/\s/g, '')}`, at);
        if (p.pos.n !== 0) this.ws.toast('#MEASURE は小節の頭に入れました');
        return;
      }
      case 'gogo': {
        if (this.range && model.cmp(this.range.a, this.range.b) < 0) {
          this.commit(model, { commands: [{ p: this.range.a, text: '#GOGOSTART' }, { p: this.range.b, text: '#GOGOEND' }] });
          return;
        }
        put(before.gogo ? '#GOGOEND' : '#GOGOSTART');
        return;
      }
      case 'barline': {
        let off = false;
        for (const e of model.events) {
          if (e.time > time - 0.01) break;
          if (e.type === 'barlineoff') off = true;
          else if (e.type === 'barlineon') off = false;
        }
        put(off ? '#BARLINEON' : '#BARLINEOFF');
        return;
      }
      case 'lyric': {
        if (editExisting(['lyric'])) return;
        const v = await this.ask('歌詞', '', x, y);
        if (v !== null) put(`#LYRIC ${v}`);
        return;
      }
    }
  }

  private editEvent(model: LaneModel, ev: TimedEvent, x: number, y: number) {
    this.selEvents = new Set([ev.line]);
    this.invalidate();
    const editable: TimedEventType[] = ['bpm', 'measure', 'scroll', 'hispeed', 'delay', 'lyric', 'other', 'sudden', 'jposscroll', 'direction', 'section', 'branchstart', 'levelhold'];
    if (!editable.includes(ev.type) && ev.arg === '') {
      this.ws.toast(`${ev.name} には値がありません（Delete で消せます）`);
      return;
    }
    void this.ask(ev.name, ev.arg, x, y).then((v) => {
      if (v === null || v === ev.arg) return;
      const doc = this.ws.active;
      if (!doc) return;
      try {
        this.commit(model, { lineEdits: [editCommandArg(doc.lines, ev.line, v.trim())] });
      } catch (err) {
        if (err instanceof EditError) this.ws.toast(err.message, 'warn');
        else throw err;
      }
    });
  }

  // ---------------------------------------------------------------- 値の入力欄

  private closePopover() {
    this.popover?.remove();
    this.popover = null;
  }

  /** 表示中の譜面ブロック（tja の文字の上での） */
  private chartBlock() {
    const doc = this.ws.active;
    return doc?.parsed.sections[doc.sectionIndex]?.charts[doc.chartIndex] ?? null;
  }

  /** 選んだ範囲（なければカーソルの小節）を分岐にする */
  private async makeBranch() {
    const cur = this.current();
    const chart = this.chartBlock();
    const doc = this.ws.active;
    if (!cur || !chart || !doc) return;
    const { model } = cur;
    let a: number;
    let b: number;
    if (this.range && model.cmp(this.range.a, this.range.b) < 0) {
      a = this.range.a.tm;
      b = this.range.b.tm;
      // 範囲の終わりが小節の頭ちょうどなら、その小節は入れない
      if (b > a && this.range.b.pos.n === 0) {
        const bi = model.byTm.get(b)?.order ?? 0;
        b = model.measures[bi - 1]?.tm ?? b;
      }
    } else {
      const p = this.cursorPos(model);
      if (!p) return;
      a = b = p.tm;
    }
    const v = await this.ask('分岐の条件（種類,玄人,達人）', 'p,80,90', LW + 8, 0);
    if (v === null) return;
    try {
      const edits = makeBranchEdits(doc.lines, chart, a, b, v);
      if (this.commit(model, { lineEdits: edits })) {
        const ma = model.byTm.get(a);
        const mb = model.byTm.get(b);
        this.clearSelection();
        this.ws.toast(`小節 ${ma?.no ?? '?'}〜${mb?.no ?? '?'} を分岐にしました。普通・玄人・達人に同じ譜面を写したので、それぞれ書き換えてください`);
      }
    } catch (err) {
      if (err instanceof BranchEditError) this.ws.toast(err.message, 'warn');
      else throw err;
    }
  }

  /** カーソルのある分岐をやめて、表示中の分岐の譜面だけを残す */
  private removeBranch() {
    const cur = this.current();
    const chart = this.chartBlock();
    const doc = this.ws.active;
    if (!cur || !chart || !doc) return;
    const p = this.cursorPos(cur.model);
    const m = p ? chart.measures[p.tm] : undefined;
    const block = m ? blockAtLine(branchBlocks(chart), contentLine(chart, m)) : null;
    if (!block) {
      this.ws.toast('カーソルのある小節は分岐の中にありません', 'warn');
      return;
    }
    const keep = doc.branch;
    if (this.commit(cur.model, { lineEdits: removeBranchEdits(doc.lines, block, keep) })) {
      this.clearSelection();
      this.cursor = null;
      this.ws.toast(`分岐をやめて、${BRANCH_NAMES[keep]}の譜面だけを残しました（Ctrl+Z で戻せます）`);
    }
  }

  /** 小さな入力欄を出す（Enter で決定、Esc でやめる） */
  private ask(label: string, initial: string, x: number, y: number): Promise<string | null> {
    this.closePopover();
    return new Promise((resolve) => {
      const box = document.createElement('form');
      box.className = 'lane-popover';
      const l = document.createElement('label');
      l.textContent = label;
      const input = document.createElement('input');
      input.value = initial;
      input.spellcheck = false;
      const ok = document.createElement('button');
      ok.type = 'submit';
      ok.textContent = 'OK';
      l.append(input);
      box.append(l, ok);
      const wrap = this.canvas.parentElement!;
      box.style.left = `${Math.max(4, Math.min(x, this.w - 220))}px`;
      box.style.top = `${Math.max(4, Math.min(y + 22, this.h - 60))}px`;
      let done = false;
      const finish = (v: string | null) => {
        if (done) return;
        done = true;
        this.closePopover();
        this.element.focus();
        resolve(v);
      };
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        finish(input.value);
      });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      });
      input.addEventListener('blur', () => setTimeout(() => finish(null), 150));
      wrap.append(box);
      this.popover = box;
      input.focus();
      input.select();
    });
  }
}

type CmdKind = 'bpm' | 'measure' | 'scroll' | 'delay' | 'gogo' | 'barline' | 'lyric';

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);
const isNum = (s: string) => s.trim() !== '' && Number.isFinite(Number(s.trim()));

function eventLabel(e: TimedEvent): string {
  switch (e.type) {
    case 'bpm':
      return e.arg || fmt(e.value);
    case 'measure':
      return e.arg;
    case 'scroll':
    case 'hispeed':
      return e.arg;
    case 'gogostart':
      return 'GOGO';
    case 'gogoend':
      return 'END';
    case 'barlineoff':
      return 'OFF';
    case 'barlineon':
      return 'ON';
    case 'lyric':
      return e.arg;
    case 'delay':
      return `DELAY ${e.arg}`;
    default:
      return (e.name.replace(/^#/, '') + (e.arg ? ` ${e.arg}` : '')).slice(0, 24);
  }
}
