/**
 * tja の構造解析（パーサ）。
 *
 * 文章を「グローバルヘッダー / コース / 譜面ブロック(#START〜#END) / 小節 / 命令・ノーツ」に分ける。
 * 文字は一切書き換えない。各要素は元の行番号・列番号を持つので、
 * レーンエディタでの編集を「その小節の文字列だけを書き換える」操作に変換できる。
 *
 * 振る舞いは OpenTaiko 0.7 の CTja.cs に合わせている（仕様の出典は docs/tja-spec-notes.md）。
 */
import { isCourseLine, isNoteSymbolCode, lexLine, type LineToken } from './lexer';

export interface HeaderItem {
  line: number;
  key: string;
  value: string;
}

export type BodyItem =
  | { k: 'cmd'; line: number; name: string; arg: string; argFull: string }
  /** ノーツ文字の並び。[start, end) は行の文字列での位置（カンマの手前まで） */
  | { k: 'notes'; line: number; start: number; end: number }
  | { k: 'comma'; line: number; col: number }
  /** 譜面の中にあるが、譜面としては無視される行（ヘッダー・読めない命令） */
  | { k: 'ignored'; line: number };

export interface MeasureInfo {
  /** 譜面ブロック内での小節番号（0始まり、分岐も含めて書かれた順） */
  index: number;
  /** 1小節の文字数（OpenTaikoの数え方。カンマの後ろの英数字も数えてしまう点も同じ） */
  divs: number;
  /** items の範囲（両端を含む） */
  firstItem: number;
  lastItem: number;
  /** この小節に属する最初の行と最後の行 */
  firstLine: number;
  lastLine: number;
  /** 閉じカンマの位置（なければ -1：#ENDの手前で閉じていない小節） */
  commaLine: number;
  commaCol: number;
  /** カンマの後ろにあって無視される文字があるか */
  hasTrailingAfterComma: boolean;
}

export interface ChartBlock {
  /** #START の行（なければ -1） */
  startLine: number;
  /** #END の行（なければ -1） */
  endLine: number;
  /** #START の引数（'P1' / 'P2' など） */
  startArg: string;
  items: BodyItem[];
  measures: MeasureInfo[];
}

export interface CourseSection {
  /** 0:かんたん 1:ふつう 2:むずかしい 3:おに 4:エディット(裏) 5:タワー 6:段位 */
  difficulty: number;
  /** COURSE: の値（そのまま） */
  courseValue: string;
  /** COURSE: の行（なければ -1：COURSE: の無いファイル） */
  courseLine: number;
  /** このコースの範囲（行番号、両端を含む） */
  lineStart: number;
  lineEnd: number;
  headers: HeaderItem[];
  charts: ChartBlock[];
}

export type Severity = 'error' | 'warning' | 'info';
export interface Diagnostic {
  line: number;
  severity: Severity;
  message: string;
}

export interface ParsedTja {
  lines: readonly string[];
  tokens: LineToken[];
  /** 最初の COURSE: より前のヘッダー */
  globalHeaders: HeaderItem[];
  /** ファイル全体のヘッダー（OpenTaikoは BPM・OFFSET などをファイル全体から探し、最後のものを使う） */
  allHeaders: HeaderItem[];
  sections: CourseSection[];
  diagnostics: Diagnostic[];
}

export const DIFFICULTY_NAMES = ['Easy', 'Normal', 'Hard', 'Oni', 'Edit', 'Tower', 'Dan'] as const;
export const DIFFICULTY_LABELS_JA = ['かんたん', 'ふつう', 'むずかしい', 'おに', 'おに(裏)', 'タワー', '段位'] as const;

/** OpenTaiko の strConvertCourse と同じ */
export function courseValueToDifficulty(v: string): number {
  const s = v.trim().toLowerCase();
  const i = ['easy', 'normal', 'hard', 'oni', 'edit', 'tower', 'dan'].indexOf(s);
  if (i >= 0) return i;
  if (/^[+-]?\d+$/.test(s)) {
    const n = parseInt(s, 10);
    if (n >= 0 && n <= 6) return n;
  }
  return 3;
}

export function parseTja(text: string): ParsedTja {
  const lines = text.split('\n');
  return parseLines(lines);
}

export function parseLines(lines: readonly string[]): ParsedTja {
  const tokens = lines.map(lexLine);
  const diagnostics: Diagnostic[] = [];
  const globalHeaders: HeaderItem[] = [];
  const allHeaders: HeaderItem[] = [];
  const sections: CourseSection[] = [];

  let section: CourseSection | null = null;
  let chart: ChartBlock | null = null;
  /** 今の小節の状態 */
  let mStartItem = -1;
  let mDivs = 0;
  let mFirstLine = -1;
  let mTrailing = false;

  const newImplicitSection = (line: number): CourseSection => {
    const s: CourseSection = {
      difficulty: 3,
      courseValue: '',
      courseLine: -1,
      lineStart: line,
      lineEnd: line,
      headers: [],
      charts: [],
    };
    sections.push(s);
    return s;
  };

  const closeMeasure = (commaLine: number, commaCol: number, line: number) => {
    if (!chart) return;
    chart.measures.push({
      index: chart.measures.length,
      divs: mDivs,
      firstItem: mStartItem,
      lastItem: chart.items.length - 1,
      firstLine: mFirstLine,
      lastLine: line,
      commaLine,
      commaCol,
      hasTrailingAfterComma: mTrailing,
    });
    mStartItem = -1;
    mDivs = 0;
    mFirstLine = -1;
    mTrailing = false;
  };

  const startMeasureIfNeeded = (line: number) => {
    if (mStartItem < 0 && chart) {
      mStartItem = chart.items.length;
      mFirstLine = line;
    }
  };

  const endChart = (line: number) => {
    if (!chart) return;
    // カンマで閉じていない小節（#END の直前など）
    if (mStartItem >= 0 && chart.items.length > mStartItem) {
      const hasNotes = chart.items.slice(mStartItem).some((it) => it.k === 'notes');
      closeMeasure(-1, -1, line);
      if (hasNotes) {
        const m = chart.measures[chart.measures.length - 1];
        diagnostics.push({ line: m.firstLine, severity: 'warning', message: '小節がカンマ(,)で閉じられていません' });
      }
    } else {
      mStartItem = -1;
      mDivs = 0;
    }
    chart = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = tokens[i];

    // COURSE: でコースを区切る（譜面ブロックの中でも区切られる：OpenTaikoと同じ）
    if (t.kind === 'header' && isCourseLine(raw.slice(0, t.commentStart < 0 ? raw.length : t.commentStart))) {
      if (chart) {
        diagnostics.push({ line: chart.startLine, severity: 'error', message: '#END がないまま次の COURSE: が始まっています' });
        endChart(i - 1);
      }
      if (section) section.lineEnd = i - 1;
      section = {
        difficulty: courseValueToDifficulty(t.value ?? ''),
        courseValue: t.value ?? '',
        courseLine: i,
        lineStart: i,
        lineEnd: i,
        headers: [],
        charts: [],
      };
      sections.push(section);
      const h = { line: i, key: t.key!, value: t.value! };
      section.headers.push(h);
      allHeaders.push(h);
      continue;
    }

    if (t.kind === 'header') {
      const h = { line: i, key: t.key!, value: t.value! };
      allHeaders.push(h);
      if (chart) {
        chart.items.push({ k: 'ignored', line: i });
        // 譜面中のヘッダー（BALLOONなど）もコースのヘッダーとして読む（OpenTaikoと同じ）
        section!.headers.push(h);
      } else if (section) {
        section.headers.push(h);
      } else {
        globalHeaders.push(h);
      }
      continue;
    }

    if (t.kind === 'command') {
      const name = t.name!;
      if (name === '#START') {
        if (chart) {
          diagnostics.push({ line: i, severity: 'error', message: '前の #START に対応する #END がありません' });
          endChart(i - 1);
        }
        if (!section) section = newImplicitSection(i);
        chart = { startLine: i, endLine: -1, startArg: t.arg ?? '', items: [], measures: [] };
        section.charts.push(chart);
        continue;
      }
      if (name === '#END') {
        if (!chart) {
          diagnostics.push({ line: i, severity: 'error', message: '#START がないのに #END があります' });
          continue;
        }
        chart.endLine = i;
        endChart(i);
        continue;
      }
      if (!chart) {
        // #START より前の命令（#HBSCROLL など、ヘッダーと一緒に書かれることがある）
        if (!section) section = newImplicitSection(i);
        continue;
      }
      startMeasureIfNeeded(i);
      chart.items.push({ k: 'cmd', line: i, name, arg: t.arg ?? '', argFull: t.argFull ?? '' });
      continue;
    }

    if (t.kind === 'badcommand') {
      if (chart) chart.items.push({ k: 'ignored', line: i });
      diagnostics.push({ line: i, severity: 'warning', message: '命令として読めません（# の後は大文字の英字）' });
      continue;
    }

    if (t.kind === 'notes') {
      if (!chart) {
        // #START の外のノーツ行。OpenTaiko は #START が無い譜面として読もうとするが、ここでは警告だけ
        diagnostics.push({ line: i, severity: 'warning', message: '#START の外にノーツ行があります' });
        continue;
      }
      startMeasureIfNeeded(i);
      const comma = raw.indexOf(',', t.codeStart);
      const commaIn = comma >= 0 && comma < t.codeEnd;
      const end = commaIn ? comma : t.codeEnd;
      // 文字数を数える（英数字のみ）
      let count = 0;
      let invalid = false;
      for (let p = t.codeStart; p < end; p++) {
        const c = raw.charCodeAt(p);
        if (isNoteSymbolCode(c)) count++;
        else if (c !== 0x20 && c !== 0x09 && c !== 0x3000) invalid = true;
      }
      if (invalid) diagnostics.push({ line: i, severity: 'warning', message: 'ノーツ記号でない文字は無視されます' });
      if (end > t.codeStart) chart.items.push({ k: 'notes', line: i, start: t.codeStart, end });
      mDivs += count;
      if (commaIn) {
        // カンマの後ろの英数字も、OpenTaikoは文字数に数える（が、置かない）
        let trailing = 0;
        for (let p = comma + 1; p < t.codeEnd; p++) if (isNoteSymbolCode(raw.charCodeAt(p))) trailing++;
        if (comma + 1 < t.codeEnd && raw.slice(comma + 1, t.codeEnd).trim() !== '') {
          mTrailing = true;
          diagnostics.push({
            line: i,
            severity: 'warning',
            message: 'カンマの後ろの文字は無視されます（1行に1小節ずつ書いてください）',
          });
        }
        mDivs += trailing;
        chart.items.push({ k: 'comma', line: i, col: comma });
        closeMeasure(i, comma, i);
      }
      continue;
    }
    // blank / comment: 何もしない（文章にはそのまま残る）
  }
  if (chart) {
    const c = chart as ChartBlock;
    diagnostics.push({ line: c.startLine, severity: 'error', message: '#END がありません' });
    endChart(lines.length - 1);
  }
  if (section) section.lineEnd = lines.length - 1;

  return { lines, tokens, globalHeaders, allHeaders, sections, diagnostics };
}

/** ファイル全体のヘッダーから、最後に書かれた値を探す（OpenTaikoの BPM・OFFSET などの読み方） */
export function lastHeaderValue(p: ParsedTja, key: string): string | undefined {
  for (let i = p.allHeaders.length - 1; i >= 0; i--) if (p.allHeaders[i].key === key) return p.allHeaders[i].value;
  return undefined;
}

/** コースのヘッダー → なければグローバルヘッダー */
export function courseHeaderValue(p: ParsedTja, s: CourseSection, key: string): string | undefined {
  for (let i = s.headers.length - 1; i >= 0; i--) if (s.headers[i].key === key) return s.headers[i].value;
  for (let i = p.globalHeaders.length - 1; i >= 0; i--) if (p.globalHeaders[i].key === key) return p.globalHeaders[i].value;
  return undefined;
}
