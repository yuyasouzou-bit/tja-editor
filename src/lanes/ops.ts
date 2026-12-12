/**
 * レーンでの操作（ノーツを置く・消す・命令を入れる…）を、tja の文字の書き換えにまとめる。
 * 1回の操作は1つの書き換え（＝1回の Undo）になる。
 */
import { courseHeaderValue, type ChartBlock, type CourseSection, type ParsedTja } from '../core/parser';
import { editBalloonList, editMeasure, type EditOptions, type MeasureEditRequest, type TextEdit } from '../core/edit';
import { fracKey } from '../core/frac';
import { type LaneModel, type Pos } from './model';

export interface NotePlace {
  p: Pos;
  /** '0' で消す */
  ch: string;
  /** 風船・くすだまの打数（新しく置くとき） */
  balloon?: number;
}

export interface LaneChange {
  notes?: NotePlace[];
  commands?: { p: Pos; text: string }[];
  /** 命令の行の書き換え・削除など */
  lineEdits?: TextEdit[];
  /** 風船の打数を変える（BALLOON の何番目か → 打数） */
  balloonSet?: { index: number; value: number }[];
}

export interface EditContext {
  lines: readonly string[];
  parsed: ParsedTja;
  section: CourseSection;
  chart: ChartBlock;
  model: LaneModel;
  opts: EditOptions;
}

const isBalloonCh = (c: string) => c === '7' || c === '9';
export const DEFAULT_BALLOON = 5;

/** その分岐で使う BALLOON の名前 */
export function balloonKey(ctx: EditContext): string {
  if (ctx.model.t.hasBranches) {
    const k = ['BALLOONNOR', 'BALLOONEXP', 'BALLOONMAS'][ctx.model.branch];
    if (courseHeaderValue(ctx.parsed, ctx.section, k) !== undefined) return k;
  }
  return 'BALLOON';
}

export function buildLaneEdits(ctx: EditContext, ch: LaneChange): TextEdit[] {
  const { model } = ctx;
  const reqs = new Map<number, MeasureEditRequest>();
  const req = (tm: number) => {
    let r = reqs.get(tm);
    if (!r) reqs.set(tm, (r = { notes: [], commands: [] }));
    return r;
  };
  // 同じ位置への置き換えは最後のものだけ
  const places = new Map<string, NotePlace>();
  for (const n of ch.notes ?? []) places.set(`${n.p.tm}:${fracKey(n.p.pos)}`, n);
  for (const n of places.values()) req(n.p.tm).notes.push({ pos: n.p.pos, ch: n.ch });
  for (const c of ch.commands ?? []) req(c.p.tm).commands.push({ pos: c.p.pos, text: c.text });

  const edits: TextEdit[] = [];
  for (const [tm, r] of reqs) edits.push(...editMeasure(ctx.lines, ctx.chart, tm, r, ctx.opts));
  edits.push(...(ch.lineEdits ?? []));

  // ---- 風船の打数（BALLOON）を、風船の増減に合わせる
  const removed = new Set<number>();
  const inserts: { p: Pos; value: number }[] = [];
  for (const n of places.values()) {
    const i = model.noteAt(n.p);
    const old = i >= 0 ? model.notes[i] : null;
    const wasBalloon = !!old && old.balloonIndex >= 0;
    const isBalloon = isBalloonCh(n.ch);
    if (wasBalloon && !isBalloon) removed.add(old!.balloonIndex);
    if (!wasBalloon && isBalloon) inserts.push({ p: n.p, value: n.balloon ?? DEFAULT_BALLOON });
  }
  const sets = ch.balloonSet ?? [];
  if (removed.size || inserts.length || sets.length) {
    const balloons = model.notes.filter((n) => n.balloonIndex >= 0);
    const key = balloonKey(ctx);
    const globalValue = (() => {
      for (let i = ctx.parsed.globalHeaders.length - 1; i >= 0; i--) if (ctx.parsed.globalHeaders[i].key === key) return ctx.parsed.globalHeaders[i].value;
      return undefined;
    })();
    const e = editBalloonList(
      ctx.lines,
      ctx.section,
      key,
      (vals) => {
        const pad = (n: number) => {
          while (vals.length < n) vals.push(String(DEFAULT_BALLOON));
        };
        for (const s of sets) {
          pad(s.index + 1);
          vals[s.index] = String(s.value);
        }
        // 新しい風船は「後ろにある風船の番号の手前」に入れる
        const anchored = new Map<number, string[]>();
        const sortedIns = [...inserts].sort((a, b) => model.cmp(a.p, b.p));
        for (const ins of sortedIns) {
          let anchor = -1;
          let lastBefore = -1;
          for (const b of balloons) {
            const c = model.cmp({ tm: b.textMeasure, pos: { n: b.divs ? b.div : 0, d: b.divs || 1 } }, ins.p);
            if (c > 0) {
              anchor = anchor < 0 ? b.balloonIndex : Math.min(anchor, b.balloonIndex);
            } else lastBefore = Math.max(lastBefore, b.balloonIndex);
          }
          if (anchor < 0) anchor = lastBefore + 1;
          pad(anchor);
          if (!anchored.has(anchor)) anchored.set(anchor, []);
          anchored.get(anchor)!.push(String(ins.value));
        }
        const out: string[] = [];
        for (let i = 0; i <= vals.length; i++) {
          out.push(...(anchored.get(i) ?? []));
          if (i < vals.length && !removed.has(i)) out.push(vals[i]);
        }
        return out;
      },
      globalValue,
    );
    if (e) edits.push(e);
  }
  return edits;
}
