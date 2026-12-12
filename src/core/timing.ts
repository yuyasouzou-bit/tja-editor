/**
 * 時刻計算エンジン（このツールで時刻を計算する唯一の場所）。
 *
 * レーンエディタ・テキスト・動画プレビュー・音声・密度グラフは、すべてここで計算した値を使う。
 * OpenTaiko 0.7 の CTja.cs（MIT License, Copyright (c) 2021 0auBSQ）の
 * tInput_LineParseChart_V4 / ParseCommand / GotoNextDiv / 分岐処理 を TypeScript に移植したもの。
 *
 * 用語:
 * - time: 譜面の時刻(ms)。最初の小節の頭が 0。曲の再生位置 = time - OFFSET×1000。
 * - beat: 見た目の拍位置（16分音符=1）。#HBSCROLL/#BMSCROLL のノーツ位置はこれで決まる。
 *         #HISPEED が複素数のとき縦方向の成分を持つので複素数で持つ。
 * - 互換モード: oos=OpenTaiko既定 / tjap3=TJAPlayer3 / jiro1=太鼓さん次郎(近似)
 */
import { isNoteSymbolCode } from './lexer';
import {
  NoteKind,
  isBalloonLike,
  isComboNote,
  isRollHead,
  noteKindOf,
} from './notes';
import { parseReal, parseScrollArg, type Complex } from './numbers';
import {
  courseHeaderValue,
  lastHeaderValue,
  type ChartBlock,
  type CourseSection,
  type Diagnostic,
  type ParsedTja,
} from './parser';

export type CompatMode = 'oos' | 'tjap3' | 'jiro1';
export const COMPAT_LABELS: Record<CompatMode, string> = {
  oos: 'OpenTaiko（既定）',
  tjap3: 'TJAPlayer3',
  jiro1: '太鼓さん次郎（近似）',
};

export enum ScrollMode {
  Normal = 0,
  BM = 1,
  HB = 2,
}

/** 分岐: 0=普通 1=玄人 2=達人。マスクは 1|2|4 */
export const BRANCH_ALL = 7;
export const BRANCH_NAMES = ['普通', '玄人', '達人'] as const;

export interface BpmPoint {
  index: number;
  time: number;
  beatRe: number;
  beatIm: number;
  bpm: number;
  hsRe: number;
  hsIm: number;
  scrollRe: number;
  scrollIm: number;
  mode: ScrollMode;
  /** 次郎互換: この点からの間は拍が止まる（#DELAY の停止） */
  delayStop: boolean;
  delay: number;
}

export interface TimedNote {
  kind: NoteKind;
  ch: string;
  time: number;
  beatRe: number;
  beatIm: number;
  bpm: number;
  scrollRe: number;
  scrollIm: number;
  mode: ScrollMode;
  /** 譜面ブロック内の小節（書かれた順の番号 = MeasureInfo.index） */
  textMeasure: number;
  /** 分岐ごとの小節番号（1始まり。ゲームの小節番号と同じ） */
  measureNo: number;
  div: number;
  divs: number;
  line: number;
  col: number;
  branches: number;
  gogo: boolean;
  direction: number;
  /** 連打の頭なら終端ノーツの番号（notes 配列での位置）、なければ -1 */
  endIdx: number;
  /** 連打の終端なら頭の番号 */
  headIdx: number;
  /** 風船・くすだまの打数 */
  balloon: number;
  /** 何個目の風船か（BALLOON の何番目を使ったか、0始まり。使わない場合 -1） */
  balloonIndex: number;
  /** BALLOON の数が足りず既定値(5)を使った */
  balloonMissing: boolean;
  /** ノーツが置かれた時点の #SUDDEN（ms。Infinity=指定なし） */
  suddenShow: number;
  suddenMove: number;
}

export interface TimedBarline {
  time: number;
  beatRe: number;
  beatIm: number;
  bpm: number;
  scrollRe: number;
  scrollIm: number;
  mode: ScrollMode;
  visible: boolean;
  textMeasure: number;
  measureNo: number;
  branches: number;
  /** 分岐の始まりの小節線（黄色で描く） */
  branchStart: boolean;
  direction: number;
}

export type TimedEventType =
  | 'bpm'
  | 'measure'
  | 'scroll'
  | 'hispeed'
  | 'delay'
  | 'gogostart'
  | 'gogoend'
  | 'barlineon'
  | 'barlineoff'
  | 'lyric'
  | 'branchstart'
  | 'n'
  | 'e'
  | 'm'
  | 'branchend'
  | 'section'
  | 'levelhold'
  | 'hbscroll'
  | 'bmscroll'
  | 'nmscroll'
  | 'direction'
  | 'sudden'
  | 'jposscroll'
  | 'other';

export interface TimedEvent {
  type: TimedEventType;
  name: string;
  arg: string;
  time: number;
  beatRe: number;
  textMeasure: number;
  measureNo: number;
  div: number;
  divs: number;
  line: number;
  branches: number;
  /** 数値の値（BPM・SCROLLの実部・DELAYの秒など） */
  value: number;
  valueIm: number;
  /** 拍子（#MEASURE） */
  sigNum?: number;
  sigDen?: number;
}

export interface TimedMeasure {
  textMeasure: number;
  measureNo: number;
  branches: number;
  startTime: number;
  endTime: number;
  startBeatRe: number;
  bpm: number;
  sigNum: number;
  sigDen: number;
  divs: number;
  firstLine: number;
  lastLine: number;
}

/** ノーツ行1本（同じ行の中では1文字あたりの時間が一定） */
export interface LineSpan {
  line: number;
  start: number;
  end: number;
  time0: number;
  /** 1文字あたりの時間(ms) */
  dt: number;
  beat0Re: number;
  dBeatRe: number;
  textMeasure: number;
  measureNo: number;
  divStart: number;
  /** この行のノーツ記号の数 */
  count: number;
  divs: number;
  branches: number;
}

export interface TimedChart {
  section: CourseSection;
  chart: ChartBlock;
  compat: CompatMode;
  initialBpm: number;
  /** OFFSET（秒）。OpenTaikoはms単位に切り捨てて使う */
  offsetSec: number;
  offsetMs: number;
  notes: TimedNote[];
  barlines: TimedBarline[];
  events: TimedEvent[];
  measures: TimedMeasure[];
  /** ノーツ行ごとの時刻（テキストのカーソル位置⇔時刻の変換に使う） */
  spans: LineSpan[];
  /** 分岐ごとの BPM 点 [普通, 玄人, 達人] */
  bpmPoints: [BpmPoint[], BpmPoint[], BpmPoint[]];
  hasBranches: boolean;
  /** 最後のノーツ・小節の終わりの時刻 */
  endTime: number;
  diagnostics: Diagnostic[];
}

export interface TimingOptions {
  /** COMPAT: ヘッダーがないときの互換モード */
  compat?: CompatMode;
  /** true なら COMPAT: ヘッダーより compat を優先する（画面で互換モードを切り替えたとき） */
  forceCompat?: boolean;
}

/** ヘッダーから互換モードを読む（OpenTaiko の COMPAT: ヘッダー） */
export function compatFromHeader(v: string | undefined): CompatMode | undefined {
  switch ((v ?? '').trim().toLowerCase()) {
    case 'jiro1':
    case 'jiro2':
    case 'tmg':
      return 'jiro1';
    case 'tjap3':
      return 'tjap3';
    case 'oos':
      return 'oos';
    default:
      return undefined;
  }
}

/** OpenTaiko の (int)(x*1000)：0に向かって切り捨て */
const truncMs = (sec: number) => Math.trunc(sec * 1000);

interface BranchPoint {
  measureCount: number;
  time: number;
  timeLast: number;
  beatRe: number;
  beatIm: number;
  beatLastRe: number;
  beatLastIm: number;
  bpm: number;
  sigS: number;
  sigM: number;
}

interface BranchScrollState {
  mode: ScrollMode;
  scrollRe: number;
  scrollIm: number;
  hsRe: number;
  hsIm: number;
  direction: number;
  barlineHidden: boolean;
  suddenShow: number;
  suddenMove: number;
  gogo: boolean;
}

/** 1つの譜面ブロック（#START〜#END）の時刻を計算する */
export function computeTiming(p: ParsedTja, section: CourseSection, chartIndex: number, opts: TimingOptions = {}): TimedChart {
  const chart = section.charts[chartIndex];
  return new TimingEngine(p, section, chart, opts).run();
}

class TimingEngine {
  private readonly p: ParsedTja;
  private readonly section: CourseSection;
  private readonly chart: ChartBlock;
  private readonly compat: CompatMode;
  private readonly diagnostics: Diagnostic[] = [];

  // 出力
  private notes: TimedNote[] = [];
  private barlines: TimedBarline[] = [];
  private events: TimedEvent[] = [];
  private measures: TimedMeasure[] = [];
  private spans: LineSpan[] = [];
  private bpmPoints: [BpmPoint[], BpmPoint[], BpmPoint[]] = [[], [], []];
  private hasBranches = false;

  // 状態（OpenTaiko の dbNowTime など）
  private nowTime = 0;
  private lastTime = 0;
  private beatRe = 0;
  private beatIm = 0;
  private lastBeatRe = 0;
  private lastBeatIm = 0;
  private bpm = 120;
  private sigS = 4; // 分子
  private sigM = 4; // 分母
  private scrollRe = 1;
  private scrollIm = 0;
  private hsRe = 1;
  private hsIm = 0;
  private mode: ScrollMode = ScrollMode.Normal;
  private gogo = false;
  private barlineHidden = false;
  private direction = 0;
  private suddenShow = Infinity;
  private suddenMove = Infinity;
  private measureCount = 0; // 0=#START前, 1=最初の小節
  private isEndedBranching = true;
  /** 譜面に分岐がない（#BRANCHSTART がない）。このときは分岐ごとに分けず、1回だけ計算する */
  private singleBranch = true;
  private currentBranch = 0;
  private branchStart!: BranchPoint;
  private branchEnd!: BranchPoint;
  private branchScroll: BranchScrollState[] = [];
  private branchBarDraw = [false, false, false];
  private isBpmChangeInsertedBeforeDiv = false;
  private isBpmChangedMeasure = false;
  private msLastBpmChangeTime = 0;
  private lastBpm: Array<BpmPoint | null> = [null, null, null];
  private rollHead = [-1, -1, -1];
  // 風船
  private balloonLists: number[][] = [[], [], [], []]; // [普通, 玄人, 達人, 共通]
  private balloonDefined = [0, 0, 0, 0];
  private balloonLast = [-1, -1, -1, -1];
  // 小節
  private measureBarInserted = false;
  private textMeasure = 0;
  private divInMeasure = 0;
  private measureStartTime: number[] = [0, 0, 0];
  private measureStartBeat: number[] = [0, 0, 0];
  private measureStartBpm = 120;
  private measureStartSig: [number, number] = [4, 4];

  constructor(p: ParsedTja, section: CourseSection, chart: ChartBlock, opts: TimingOptions) {
    this.p = p;
    this.section = section;
    this.chart = chart;
    this.compat = (opts.forceCompat ? opts.compat : undefined) ?? compatFromHeader(lastHeaderValue(p, 'COMPAT')) ?? opts.compat ?? 'oos';
  }

  private get isTjap3Like() {
    return this.compat === 'oos' || this.compat === 'tjap3';
  }

  run(): TimedChart {
    const p = this.p;
    let bpmStr = lastHeaderValue(p, 'BPM');
    if (bpmStr?.includes(',')) bpmStr = bpmStr.replace(/,/g, '.');
    const bpm0 = parseReal(bpmStr);
    this.bpm = Number.isFinite(bpm0) && bpm0 !== 0 ? bpm0 : 120;
    if (!(Number.isFinite(bpm0) && bpm0 !== 0)) {
      this.diag(this.chart.startLine, 'warning', 'BPM: が読めないため 120 として計算しています');
    }
    const initialBpm = this.bpm;
    const headScroll = parseReal(lastHeaderValue(p, 'HEADSCROLL'));
    if (Number.isFinite(headScroll)) this.scrollRe = headScroll;
    const offsetSec = parseReal(lastHeaderValue(p, 'OFFSET'));
    const offsetMs = Number.isFinite(offsetSec) ? truncMs(offsetSec) : 0;

    this.singleBranch = !this.chart.items.some((it) => it.k === 'cmd' && it.name === '#BRANCHSTART');
    this.loadBalloons();
    this.runPreStartCommands();
    this.initializeBody();

    const items = this.chart.items;
    const measures = this.chart.measures;
    let mi = 0;
    for (let ii = 0; ii < items.length; ii++) {
      while (mi < measures.length && ii > measures[mi].lastItem) mi++;
      const m = measures[mi];
      if (m && ii === m.firstItem) this.beginTextMeasure(m.index);
      const it = items[ii];
      if (it.k === 'cmd') {
        this.command(it.name, it.arg, it.argFull, it.line);
      } else if (it.k === 'notes') {
        this.ensureBarline();
        this.noteChars(it.line, it.start, it.end, m ? m.divs : 0);
      } else if (it.k === 'comma') {
        this.ensureBarline();
        this.comma(m ? m.divs : 0, m);
      }
    }
    this.endBody();

    if (this.singleBranch) {
      // 分岐のない譜面: どの分岐も同じ
      this.bpmPoints[1] = this.bpmPoints[0];
      this.bpmPoints[2] = this.bpmPoints[0];
    } else {
      this.notes = mergeNoteCopies(this.notes);
    }
    this.barlines = mergeCopies(this.barlines, (a, b) =>
      a.time === b.time && a.beatRe === b.beatRe && a.beatIm === b.beatIm && a.bpm === b.bpm &&
      a.scrollRe === b.scrollRe && a.scrollIm === b.scrollIm && a.mode === b.mode && a.visible === b.visible &&
      a.textMeasure === b.textMeasure && a.measureNo === b.measureNo && a.branchStart === b.branchStart && a.direction === b.direction);
    this.spans = mergeCopies(this.spans, (a, b) =>
      a.line === b.line && a.start === b.start && a.time0 === b.time0 && a.dt === b.dt && a.beat0Re === b.beat0Re && a.measureNo === b.measureNo);
    this.measures = mergeCopies(this.measures, (a, b) =>
      a.textMeasure === b.textMeasure && a.measureNo === b.measureNo && a.startTime === b.startTime &&
      a.endTime === b.endTime && a.startBeatRe === b.startBeatRe && a.bpm === b.bpm);

    let endTime = this.nowTime;
    for (const n of this.notes) if (n.time > endTime) endTime = n.time;

    return {
      section: this.section,
      chart: this.chart,
      compat: this.compat,
      initialBpm,
      offsetSec: Number.isFinite(offsetSec) ? offsetSec : 0,
      offsetMs,
      notes: this.notes,
      barlines: this.barlines,
      events: this.events,
      measures: this.measures,
      spans: this.spans,
      bpmPoints: this.bpmPoints,
      hasBranches: this.hasBranches,
      endTime,
      diagnostics: this.diagnostics,
    };
  }

  private diag(line: number, severity: Diagnostic['severity'], message: string) {
    this.diagnostics.push({ line, severity, message });
  }

  // ---------------------------------------------------------------- 風船
  private loadBalloons() {
    const keys = ['BALLOONNOR', 'BALLOONEXP', 'BALLOONMAS', 'BALLOON'];
    keys.forEach((key, i) => {
      let v: string | undefined;
      let defined = 0;
      for (let h = this.section.headers.length - 1; h >= 0; h--) {
        if (this.section.headers[h].key === key) {
          v = this.section.headers[h].value;
          defined = 2;
          break;
        }
      }
      if (v === undefined) {
        const g = courseHeaderValue(this.p, this.section, key);
        if (g !== undefined) {
          v = g;
          defined = 1;
        }
      }
      if (v === undefined) return;
      const list: number[] = [];
      for (const s of v.split(',')) {
        if (s === '') break;
        const n = Number(s.trim());
        if (!Number.isInteger(n)) {
          this.diag(this.section.courseLine, 'warning', `${key} に数値でない値があります: ${s}`);
          return;
        }
        list.push(n);
      }
      this.balloonLists[i] = list;
      this.balloonDefined[i] = defined;
    });
  }

  // ---------------------------------------------------------------- 開始
  /** #START より前（同じコース内）に書かれた命令。#HBSCROLL など状態だけ反映される */
  private runPreStartCommands() {
    const start = this.chart.startLine;
    let from = this.section.lineStart;
    // 同じコースの前の譜面ブロックの #END より後から
    for (const c of this.section.charts) {
      if (c === this.chart) break;
      if (c.endLine >= 0) from = c.endLine + 1;
    }
    for (let i = from; i < start; i++) {
      const t = this.p.tokens[i];
      if (t.kind === 'command' && t.name !== '#START' && t.name !== '#END') {
        this.command(t.name!, t.arg ?? '', t.argFull ?? '', i);
      }
    }
  }

  private initializeBody() {
    this.measureCount = 1;
    this.nowTime = this.lastTime = 0;
    this.beatRe = this.beatIm = this.lastBeatRe = this.lastBeatIm = 0;
    this.hsRe = 1;
    this.hsIm = 0;
    for (let b = 0; b < 3; b++) this.setBpmPointFor(b, true);
    this.isBpmChangeInsertedBeforeDiv = false;
    this.isBpmChangedMeasure = false;
    this.msLastBpmChangeTime = this.nowTime;
    this.saveBranchPoint();
  }

  private endBody() {
    this.gotoBranchEnd(true);
    for (let b = 0; b < 3; b++) {
      if (this.rollHead[b] >= 0) {
        if (b === 0 || this.hasBranches) this.diag(this.chart.endLine, 'warning', '終わっていない連打が #END で終わります（8 を書き忘れていませんか）');
        this.insertNote(NoteKind.RollEnd, '8', b, -1, 0, 1, false);
      }
    }
  }

  // ---------------------------------------------------------------- 分岐
  private forEachCurrentBranch(f: (b: number) => void) {
    if (this.singleBranch) f(0);
    else if (!this.isEndedBranching) f(this.currentBranch);
    else for (let b = 0; b < 3; b++) f(b);
  }

  /** 分岐 b で作るものの分岐マスク（分岐のない譜面では全部の分岐） */
  private maskFor(b: number): number {
    return this.singleBranch ? BRANCH_ALL : 1 << b;
  }

  private get currentMask() {
    return this.isEndedBranching ? BRANCH_ALL : 1 << this.currentBranch;
  }

  private snapshot(): BranchPoint {
    return {
      measureCount: this.measureCount,
      time: this.nowTime,
      timeLast: this.lastTime,
      beatRe: this.beatRe,
      beatIm: this.beatIm,
      beatLastRe: this.lastBeatRe,
      beatLastIm: this.lastBeatIm,
      bpm: this.bpm,
      sigS: this.sigS,
      sigM: this.sigM,
    };
  }

  private saveBranchPoint() {
    this.branchStart = this.snapshot();
    this.branchEnd = this.snapshot();
    this.saveBranchScrollState();
  }

  private updateBranchEndPoint() {
    if (this.isTjap3Like || this.branchEnd.measureCount === this.branchStart.measureCount) {
      this.branchEnd.sigS = this.sigS;
      this.branchEnd.sigM = this.sigM;
      this.branchEnd.bpm = this.bpm;
    }
    if (this.measureCount >= this.branchEnd.measureCount) {
      if (this.measureCount > this.branchEnd.measureCount || this.nowTime > this.branchEnd.time) {
        this.branchEnd.measureCount = this.measureCount;
        this.branchEnd.time = this.nowTime;
        this.branchEnd.timeLast = this.lastTime;
        this.branchEnd.beatRe = this.beatRe;
        this.branchEnd.beatIm = this.beatIm;
        this.branchEnd.beatLastRe = this.lastBeatRe;
        this.branchEnd.beatLastIm = this.lastBeatIm;
      }
    }
  }

  private restore(bp: BranchPoint, withSig: boolean) {
    this.measureCount = bp.measureCount;
    this.nowTime = bp.time;
    this.lastTime = bp.timeLast;
    this.beatRe = bp.beatRe;
    this.beatIm = bp.beatIm;
    this.lastBeatRe = bp.beatLastRe;
    this.lastBeatIm = bp.beatLastIm;
    this.bpm = bp.bpm;
    if (withSig) {
      this.sigS = bp.sigS;
      this.sigM = bp.sigM;
    }
  }

  private switchBranch(b: number) {
    this.updateBranchEndPoint();
    this.saveBranchScrollState();
    this.isEndedBranching = false;
    this.currentBranch = b;
    this.restore(this.branchStart, true);
    this.restoreBranchScrollState();
  }

  private gotoBranchEnd(forced = false) {
    this.updateBranchEndPoint();
    if (!this.isTjap3Like || forced) this.restore(this.branchEnd, true);
    for (let b = 0; b < 3; b++) this.setBpmPointFor(b);
    this.saveBranchPoint();
    this.isEndedBranching = true;
    this.currentBranch = 0;
  }

  private saveBranchScrollState() {
    this.forEachCurrentBranch((b) => {
      this.branchScroll[b] = {
        mode: this.mode,
        scrollRe: this.scrollRe,
        scrollIm: this.scrollIm,
        hsRe: this.hsRe,
        hsIm: this.hsIm,
        direction: this.direction,
        barlineHidden: this.barlineHidden,
        suddenShow: this.suddenShow,
        suddenMove: this.suddenMove,
        gogo: this.gogo,
      };
    });
  }

  private restoreBranchScrollState() {
    const s = this.branchScroll[this.currentBranch];
    if (!s) return;
    this.mode = s.mode;
    this.scrollRe = s.scrollRe;
    this.scrollIm = s.scrollIm;
    this.hsRe = s.hsRe;
    this.hsIm = s.hsIm;
    this.direction = s.direction;
    this.barlineHidden = s.barlineHidden;
    this.suddenShow = s.suddenShow;
    this.suddenMove = s.suddenMove;
    this.gogo = s.gogo;
  }

  // ---------------------------------------------------------------- BPM点
  private setBpmPoint(delay = 0, delayStop = false, newPoint = false) {
    this.forEachCurrentBranch((b) => this.setBpmPointFor(b, newPoint, delay, delayStop));
  }

  /** OpenTaiko の SetBPMPointAtDefCursor（同じ位置の点はまとめる） */
  private setBpmPointFor(b: number, newPoint = false, delay = 0, delayStop = false): BpmPoint | null {
    if (this.measureCount <= 0) return null;
    const list = this.bpmPoints[b];
    const last = this.lastBpm[b];
    let pt: BpmPoint;
    if (
      !newPoint &&
      last &&
      delay === 0 &&
      !delayStop &&
      !last.delayStop &&
      last.delay === 0 &&
      last.time === this.nowTime &&
      last.beatRe === this.beatRe &&
      last.beatIm === this.beatIm
    ) {
      pt = last;
    } else {
      pt = {
        index: list.length,
        time: this.nowTime,
        beatRe: this.beatRe,
        beatIm: this.beatIm,
        bpm: this.bpm,
        hsRe: this.hsRe,
        hsIm: this.hsIm,
        scrollRe: this.scrollRe,
        scrollIm: this.scrollIm,
        mode: this.mode,
        delayStop,
        delay,
      };
      list.push(pt);
      this.lastBpm[b] = pt;
    }
    pt.bpm = this.bpm;
    pt.hsRe = this.hsRe;
    pt.hsIm = this.hsIm;
    pt.scrollRe = this.scrollRe;
    pt.scrollIm = this.scrollIm;
    pt.mode = this.mode;
    return pt;
  }

  private advanceBeatTh16(th16: number) {
    this.beatRe += th16 * this.hsRe;
    this.beatIm += th16 * this.hsIm;
  }

  private advanceBeatMs(ms: number) {
    this.advanceBeatTh16((ms * this.bpm) / 15000);
  }

  private sigRatio() {
    // OpenTaiko は float で持っているので合わせる
    return Math.fround(Math.fround(this.sigS) / Math.fround(this.sigM));
  }

  private gotoNextDiv(nDivs: number) {
    if (this.isBpmChangeInsertedBeforeDiv) {
      this.setBpmPoint();
      this.isBpmChangeInsertedBeforeDiv = false;
    }
    this.lastTime = this.nowTime;
    this.lastBeatRe = this.beatRe;
    this.lastBeatIm = this.beatIm;
    const r = this.sigRatio();
    this.nowTime += (15000.0 / this.bpm) * r * (16.0 / nDivs);
    this.advanceBeatTh16(r * (16.0 / nDivs));
  }

  // ---------------------------------------------------------------- 小節
  private beginTextMeasure(index: number) {
    this.textMeasure = index;
    this.divInMeasure = 0;
    this.measureBarInserted = false;
  }

  /** 小節の最初のノーツ行で小節線を置く（OpenTaiko と同じタイミング：その前の命令が反映された後） */
  private ensureBarline() {
    if (this.measureBarInserted) return;
    this.measureBarInserted = true;
    this.forEachCurrentBranch((b) => {
      this.barlines.push({
        time: this.nowTime,
        beatRe: this.beatRe,
        beatIm: this.beatIm,
        bpm: this.bpm,
        scrollRe: this.scrollRe,
        scrollIm: this.scrollIm,
        mode: this.mode,
        visible: !this.barlineHidden,
        textMeasure: this.textMeasure,
        measureNo: this.measureCount,
        branches: this.maskFor(b),
        branchStart: this.branchBarDraw[b],
        direction: this.direction,
      });
      this.branchBarDraw[b] = false;
    });
    this.measureStartTime = [this.nowTime, this.nowTime, this.nowTime];
    this.measureStartBeat = [this.beatRe, this.beatRe, this.beatRe];
    this.measureStartBpm = this.bpm;
    this.measureStartSig = [this.sigS, this.sigM];
  }

  private noteChars(line: number, start: number, end: number, divs: number) {
    const raw = this.p.lines[line];
    {
      const r = this.sigRatio();
      const nd = Math.max(1, divs);
      const dt = (15000.0 / this.bpm) * r * (16.0 / nd);
      const dBeat = r * (16.0 / nd) * this.hsRe;
      let count = 0;
      for (let n = start; n < end; n++) if (isNoteSymbolCode(raw.charCodeAt(n))) count++;
      this.forEachCurrentBranch((b) =>
        this.spans.push({
          line,
          start,
          end,
          time0: this.nowTime,
          dt,
          beat0Re: this.beatRe,
          dBeatRe: dBeat,
          textMeasure: this.textMeasure,
          measureNo: this.measureCount,
          divStart: this.divInMeasure,
          count,
          divs,
          branches: this.maskFor(b),
        }),
      );
    }
    for (let n = start; n < end; n++) {
      const c = raw.charCodeAt(n);
      if (!isNoteSymbolCode(c)) continue; // 空白・記号は数えない
      const ch = raw[n];
      const kind = noteKindOf(ch);
      if (kind !== NoteKind.Blank) {
        let firstInserted = true;
        const b0 = this.singleBranch || this.isEndedBranching ? 0 : this.currentBranch;
        const b1 = this.singleBranch ? 0 : this.isEndedBranching ? 2 : this.currentBranch;
        const head = isRollHead(kind);
        for (let b = b0; b <= b1; b++) {
          if (this.rollHead[b] >= 0) {
            if (head) {
              // 連打中の連打の頭は空白扱い
              continue;
            }
            if (kind !== NoteKind.RollEnd) {
              if (b === 0 || this.hasBranches) {
                this.diag(line, 'warning', '終わっていない連打が、次のノーツで終わります（8 を書き忘れていませんか）');
              }
              this.insertNote(NoteKind.RollEnd, '8', b, line, n, divs, false);
            }
          }
          if (kind === NoteKind.Unknown) {
            if (b === 0) this.diag(line, 'info', `「${ch}」はノーツ記号ではないので空白として扱われます`);
            continue;
          }
          if (kind === NoteKind.RollEnd && this.rollHead[b] < 0) {
            if (b === 0 || this.hasBranches) this.diag(line, 'warning', '対応する連打の頭がない終端(8)は無視されます');
            continue;
          }
          this.insertNote(kind, ch, b, line, n, divs, firstInserted);
          firstInserted = false;
        }
      }
      this.gotoNextDiv(Math.max(1, divs));
      this.divInMeasure++;
    }
  }

  private insertNote(kind: NoteKind, ch: string, b: number, line: number, col: number, divs: number, firstInsertedForDiv: boolean) {
    const idx = this.notes.length;
    const note: TimedNote = {
      kind,
      ch,
      time: this.nowTime,
      beatRe: this.beatRe,
      beatIm: this.beatIm,
      bpm: this.bpm,
      scrollRe: this.scrollRe,
      scrollIm: this.scrollIm,
      mode: this.mode,
      textMeasure: this.textMeasure,
      measureNo: this.measureCount,
      div: this.divInMeasure,
      divs,
      line,
      col,
      branches: this.maskFor(b),
      gogo: this.gogo,
      direction: this.direction,
      endIdx: -1,
      headIdx: -1,
      balloon: 0,
      balloonIndex: -1,
      balloonMissing: false,
      suddenShow: this.suddenShow,
      suddenMove: this.suddenMove,
    };
    if (isBalloonLike(kind)) this.assignBalloon(note, b, firstInsertedForDiv);
    if (kind === NoteKind.RollEnd) {
      const h = this.rollHead[b];
      if (h < 0) return;
      note.headIdx = h;
      this.notes[h].endIdx = idx;
      this.rollHead[b] = -1;
    } else if (isRollHead(kind)) {
      this.rollHead[b] = idx;
    }
    this.notes.push(note);
  }

  private assignBalloon(note: TimedNote, b: number, firstInsertedForDiv: boolean) {
    const maxDefined = Math.max(...this.balloonDefined);
    const isDef = this.balloonDefined.map((x) => x > 0 && x === maxDefined);
    let useCommon: boolean;
    let useCommonAsNor: boolean;
    if (!isDef[1] && !isDef[2] && !isDef[0]) [useCommon, useCommonAsNor] = [true, false];
    else if (isDef[0] && isDef[3]) [useCommon, useCommonAsNor] = [true, false];
    else if (!isDef[0] && isDef[3]) [useCommon, useCommonAsNor] = this.isTjap3Like ? [false, true] : [true, false];
    else [useCommon, useCommonAsNor] = [false, false];

    this.balloonLast[b]++;
    if (firstInsertedForDiv) this.balloonLast[3]++;
    const list = this.balloonLists[useCommon || (useCommonAsNor && b === 0) ? 3 : b];
    const i = this.balloonLast[useCommon ? 3 : b];
    note.balloonIndex = i;
    if (i < list.length) {
      note.balloon = list[i];
    } else {
      note.balloon = 5;
      note.balloonMissing = true;
      if (b === 0 || this.hasBranches) {
        this.diag(note.line, 'warning', `BALLOON の数が足りません（${i + 1}個目の風船。打数5として扱われます）`);
      }
    }
  }

  private comma(divs: number, m: { divs: number; firstLine: number; lastLine: number } | undefined) {
    if (divs === 0) this.gotoNextDiv(1);
    // 小節情報（分岐ごと）
    this.forEachCurrentBranch((b) => {
      this.measures.push({
        textMeasure: this.textMeasure,
        measureNo: this.measureCount,
        branches: this.maskFor(b),
        startTime: this.measureStartTime[b],
        endTime: this.nowTime,
        startBeatRe: this.measureStartBeat[b],
        bpm: this.measureStartBpm,
        sigNum: this.measureStartSig[0],
        sigDen: this.measureStartSig[1],
        divs,
        firstLine: m?.firstLine ?? -1,
        lastLine: m?.lastLine ?? -1,
      });
    });
    this.measureCount++;
    this.measureBarInserted = false;
    if (this.compat === 'jiro1' && this.isBpmChangedMeasure) {
      // 次郎: BPM変化のあった小節の長さは ms 単位に切り捨て
      this.msLastBpmChangeTime = this.nowTime = this.msLastBpmChangeTime + Math.trunc(this.nowTime - this.msLastBpmChangeTime);
      this.setBpmPoint(0, false, true);
    }
    this.isBpmChangedMeasure = false;
  }

  // ---------------------------------------------------------------- 命令
  private pushEvent(type: TimedEventType, name: string, arg: string, line: number, value = NaN, valueIm = 0, extra?: Partial<TimedEvent>) {
    this.events.push({
      type,
      name,
      arg,
      time: this.nowTime,
      beatRe: this.beatRe,
      textMeasure: this.textMeasure,
      measureNo: this.measureCount,
      div: this.divInMeasure,
      divs: this.chart.measures[this.textMeasure]?.divs ?? 0,
      line,
      branches: this.currentMask,
      value,
      valueIm,
      ...extra,
    });
  }

  private badArg(line: number, name: string, arg: string) {
    this.diag(line, 'error', `${name} の値「${arg}」が読めないため無視されます`);
  }

  private command(name: string, arg: string, argFull: string, line: number) {
    switch (name) {
      case '#BPMCHANGE': {
        const v = parseReal(arg);
        if (!Number.isFinite(v)) return this.badArg(line, name, arg);
        if (v === 0) this.diag(line, 'warning', '#BPMCHANGE 0 は時間が止まらなくなる（無限大になる）ので注意');
        this.bpm = v;
        if (this.compat === 'jiro1') {
          this.msLastBpmChangeTime = this.nowTime = this.msLastBpmChangeTime + Math.trunc(this.nowTime - this.msLastBpmChangeTime);
        }
        this.setBpmPoint();
        this.isBpmChangeInsertedBeforeDiv = true;
        this.isBpmChangedMeasure = true;
        this.pushEvent('bpm', name, arg, line, v);
        return;
      }
      case '#SCROLL': {
        const c: Complex = parseScrollArg(arg);
        if (Number.isNaN(c.re) || Number.isNaN(c.im)) return this.badArg(line, name, arg);
        this.scrollRe = c.re;
        this.scrollIm = c.im;
        this.setBpmPoint();
        this.pushEvent('scroll', name, arg, line, c.re, c.im);
        return;
      }
      case '#HISPEED': {
        const c: Complex = parseScrollArg(arg);
        if (Number.isNaN(c.re) || Number.isNaN(c.im)) return this.badArg(line, name, arg);
        this.hsRe = c.re;
        this.hsIm = c.im;
        this.setBpmPoint();
        this.pushEvent('hispeed', name, arg, line, c.re, c.im);
        return;
      }
      case '#MEASURE': {
        const parts = arg.split('/');
        const s = parseReal(parts[0]);
        const m = parseReal(parts[1]);
        if (parts.length < 2 || !Number.isFinite(s) || !Number.isFinite(m)) return this.badArg(line, name, arg);
        this.sigM = m;
        this.sigS = s;
        this.setBpmPoint();
        this.pushEvent('measure', name, arg, line, s / m, 0, { sigNum: s, sigDen: m });
        return;
      }
      case '#DELAY': {
        let d = parseReal(arg);
        if (!Number.isFinite(d)) return this.badArg(line, name, arg);
        d *= 1000;
        if (this.compat === 'jiro1') d = Math.trunc(d);
        this.pushEvent('delay', name, arg, line, d / 1000);
        this.delay(d);
        return;
      }
      case '#GOGOSTART':
        this.gogo = true;
        this.pushEvent('gogostart', name, arg, line);
        return;
      case '#GOGOEND':
        this.gogo = false;
        this.pushEvent('gogoend', name, arg, line);
        return;
      case '#BARLINEOFF':
        this.barlineHidden = true;
        this.pushEvent('barlineoff', name, arg, line);
        return;
      case '#BARLINEON':
        this.barlineHidden = false;
        this.pushEvent('barlineon', name, arg, line);
        return;
      case '#HBSCROLL':
        this.mode = ScrollMode.HB;
        this.setBpmPoint();
        this.pushEvent('hbscroll', name, arg, line);
        return;
      case '#BMSCROLL':
        this.mode = ScrollMode.BM;
        this.setBpmPoint();
        this.pushEvent('bmscroll', name, arg, line);
        return;
      case '#NMSCROLL':
        this.mode = ScrollMode.Normal;
        this.setBpmPoint();
        this.pushEvent('nmscroll', name, arg, line);
        return;
      case '#LYRIC':
        this.pushEvent('lyric', name, argFull, line);
        return;
      case '#DIRECTION': {
        const v = parseReal(arg);
        if (!Number.isFinite(v)) return this.badArg(line, name, arg);
        this.direction = Math.trunc(v);
        this.pushEvent('direction', name, arg, line, this.direction);
        return;
      }
      case '#SUDDEN': {
        const a = arg.split(' ').filter((x) => x !== '');
        const show = parseReal(a[0]);
        const move = parseReal(a[1]);
        if (!Number.isFinite(show) || !Number.isFinite(move)) return this.badArg(line, name, arg);
        const roundMove = this.isTjap3Like ? Math.trunc : (x: number) => x;
        const showMs = 1000 * show;
        const moveMs = 1000 * move;
        this.suddenShow = Math.abs(Math.trunc(showMs)) >= 1 ? showMs : Infinity;
        this.suddenMove = Math.abs(Math.trunc(moveMs)) >= 1 ? roundMove(moveMs) : Infinity;
        this.pushEvent('sudden', name, arg, line, show, move);
        return;
      }
      case '#SECTION':
        this.pushEvent('section', name, arg, line);
        return;
      case '#LEVELHOLD':
        this.pushEvent('levelhold', name, arg, line);
        return;
      case '#BRANCHSTART': {
        this.hasBranches = true;
        this.gotoBranchEnd();
        this.pushEvent('branchstart', name, arg, line);
        this.branchBarDraw = [true, true, true];
        this.isEndedBranching = this.compat !== 'jiro1';
        return;
      }
      case '#N':
      case '#E':
      case '#M': {
        const b = name === '#N' ? 0 : name === '#E' ? 1 : 2;
        this.switchBranch(b);
        this.pushEvent(name === '#N' ? 'n' : name === '#E' ? 'e' : 'm', name, arg, line);
        return;
      }
      case '#BRANCHEND':
        this.gotoBranchEnd();
        this.pushEvent('branchend', name, arg, line);
        return;
      case '#JPOSSCROLL':
        this.pushEvent('jposscroll', name, arg, line);
        return;
      default:
        // そのほかの命令（OpenTaiko独自の #OBJ・#CAM など）は、時刻に影響しないものとして残すだけ
        this.pushEvent('other', name, argFull, line);
        return;
    }
  }

  /** #DELAY（OpenTaiko の処理をそのまま移植） */
  private delay(d: number) {
    if (d < 0) {
      const timeSrc = this.nowTime;
      const beatSrcRe = this.beatRe;
      const beatSrcIm = this.beatIm;
      this.nowTime += d;
      this.advanceBeatMs(d);
      const timeDest = this.nowTime;
      const beatDestRe = this.beatRe;
      const beatDestIm = this.beatIm;
      this.setBpmPoint(0, false, true);
      this.nowTime = timeSrc;
      this.beatRe = beatSrcRe;
      this.beatIm = beatSrcIm;
      this.setBpmPoint(d, false, true);
      this.nowTime = timeDest;
      this.beatRe = beatDestRe;
      this.beatIm = beatDestIm;
      this.lastTime += d;
      const k = (d * this.bpm) / 15000;
      this.lastBeatRe += k * this.hsRe;
      this.lastBeatIm += k * this.hsIm;
    } else if (d > 0) {
      if (this.isTjap3Like) {
        // OpenTaiko既定 / TJAPlayer3: 止まっている間も見た目の拍は進む（HBSCROLLでもノーツは流れ続ける）
        this.setBpmPoint(d, false, true);
        this.nowTime += d;
        this.advanceBeatMs(d);
        this.setBpmPoint(0, false, true);
      } else {
        // 次郎: 直前のノーツ（最後の1文字）の位置で止まり、止まっている間は拍が進まない
        const timeSrc = this.nowTime;
        const beatSrcRe = this.beatRe;
        const beatSrcIm = this.beatIm;
        this.nowTime = this.lastTime;
        this.beatRe = this.lastBeatRe;
        this.beatIm = this.lastBeatIm;
        this.setBpmPoint(d, true, true);
        this.nowTime += d;
        this.setBpmPoint(0, false, true);
        this.nowTime = timeSrc + d;
        this.beatRe = beatSrcRe;
        this.beatIm = beatSrcIm;
        this.lastTime += d;
      }
    }
  }
}

// ==================================================================== 分岐のコピーをまとめる

/**
 * OpenTaiko は分岐していない部分のノーツを3つの分岐それぞれに作る。
 * ここでは、内容が同じで続いて作られたものを1つにまとめ、branches を 7（全分岐）にする。
 */
function mergeCopies<T extends { branches: number }>(arr: T[], same: (a: T, b: T) => boolean): T[] {
  const out: T[] = [];
  for (const x of arr) {
    const last = out[out.length - 1];
    if (last && !(last.branches & x.branches) && same(last, x)) last.branches |= x.branches;
    else out.push({ ...x });
  }
  return out;
}

function sameNote(a: TimedNote, x: TimedNote): boolean {
  return (
    !(a.branches & x.branches) &&
    a.line === x.line &&
    a.col === x.col &&
    a.kind === x.kind &&
    a.time === x.time &&
    a.beatRe === x.beatRe &&
    a.beatIm === x.beatIm &&
    a.bpm === x.bpm &&
    a.scrollRe === x.scrollRe &&
    a.scrollIm === x.scrollIm &&
    a.mode === x.mode &&
    a.gogo === x.gogo &&
    a.balloon === x.balloon &&
    a.balloonMissing === x.balloonMissing &&
    a.measureNo === x.measureNo
  );
}

function mergeNoteCopies(notes: TimedNote[]): TimedNote[] {
  const out: TimedNote[] = [];
  const map = new Int32Array(notes.length);
  for (let i = 0; i < notes.length; i++) {
    const x = notes[i];
    let target = -1;
    // 同じ時刻のものだけを少しさかのぼって探す（連打の自動終端と次のノーツが交互に並ぶ場合など）
    for (let k = out.length - 1; k >= 0 && k >= out.length - 8; k--) {
      if (out[k].time !== x.time) break;
      if (sameNote(out[k], x)) {
        target = k;
        break;
      }
    }
    if (target >= 0) {
      out[target].branches |= x.branches;
      map[i] = target;
    } else {
      map[i] = out.length;
      out.push(x);
    }
  }
  for (const n of out) {
    if (n.endIdx >= 0) n.endIdx = map[n.endIdx];
    if (n.headIdx >= 0) n.headIdx = map[n.headIdx];
  }
  return out;
}

// ==================================================================== 再生時の問い合わせ

const monotonicCache = new WeakMap<readonly BpmPoint[], boolean>();
function isMonotonic(points: readonly BpmPoint[]): boolean {
  let v = monotonicCache.get(points);
  if (v === undefined) {
    v = true;
    for (let i = 1; i < points.length; i++) if (points[i].time < points[i - 1].time) v = false;
    monotonicCache.set(points, v);
  }
  return v;
}

/** 時刻 t(ms) で有効な BPM 点：定義順で「時刻が t 以下の最後の点」 */
export function bpmPointAt(points: readonly BpmPoint[], t: number): BpmPoint {
  if (points.length === 0) throw new Error('BPM点がありません');
  if (isMonotonic(points)) {
    let lo = 0;
    let hi = points.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid].time <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return points[ans];
  }
  // 負の #DELAY で時刻が戻る譜面
  for (let i = points.length - 1; i >= 0; i--) if (points[i].time <= t) return points[i];
  return points[0];
}

/** 時刻 t(ms) の見た目の拍（OpenTaiko の GetNowPBMTime） */
export function beatAt(points: readonly BpmPoint[], t: number, compat: CompatMode): { re: number; im: number; point: BpmPoint } {
  const pt = bpmPointAt(points, t);
  if (pt.delayStop && compat === 'jiro1' && t < pt.time + pt.delay) {
    return { re: pt.beatRe, im: pt.beatIm, point: pt };
  }
  const th16 = ((t - pt.time) * pt.bpm) / 15000.0;
  return { re: pt.beatRe + th16 * pt.hsRe, im: pt.beatIm + th16 * pt.hsIm, point: pt };
}

/** コンボ数（分岐 b で数える） */
export function countCombo(notes: readonly TimedNote[], branchMask = 1): { combo: number; don: number; ka: number } {
  let combo = 0;
  let don = 0;
  let ka = 0;
  for (const n of notes) {
    if (!(n.branches & branchMask)) continue;
    if (!isComboNote(n.kind)) continue;
    combo++;
    if (n.kind === NoteKind.Don || n.kind === NoteKind.DonBig || n.kind === NoteKind.DonHand) don++;
    else if (n.kind === NoteKind.Ka || n.kind === NoteKind.KaBig || n.kind === NoteKind.KaHand) ka++;
  }
  return { combo, don, ka };
}
