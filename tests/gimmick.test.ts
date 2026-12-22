/**
 * 第3段階（ギミック支援）のテスト：#SCROLL の自動挿入・カーブ・見た目の速さ・ひな形。
 * 見た目は、プレビューと同じ OpenTaiko の式（scrollOffset / beatAt）で確かめる。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { beatAt, computeTiming, ScrollMode, type TimedChart } from '../src/core/timing';
import { applyEditsToText } from '../src/core/edit';
import { frac } from '../src/core/frac';
import { LaneModel } from '../src/lanes/model';
import { buildLaneEdits, type LaneChange } from '../src/lanes/ops';
import { scrollOffset } from '../src/preview/position';
import {
  alternateScroll,
  clearGimmicks,
  clearGimmicksOfNotes,
  ease,
  GimmickError,
  hispeedSection,
  keepVisualSpeed,
  perNoteScroll,
  readScroll,
  reverseScroll,
  scrollCurve,
  scrollForVisual,
  scrollText,
  verticalScroll,
  visualBpm,
} from '../src/gimmick/scrollOps';
import { scrollSeries } from '../src/gimmick/scrollGraph';

const T = (...body: string[]) => ['BPM:120', 'COURSE:Oni', '#START', ...body, '#END'].join('\n');

function setup(text: string) {
  const parsed = parseTja(text);
  const section = parsed.sections[0];
  const t = computeTiming(parsed, section, 0);
  const model = new LaneModel(t, 0);
  const lines = text.split('\n');
  return { parsed, section, t, model, lines, ctx: { lines, parsed, section, chart: section.charts[0], model, opts: { width: 'min' as const } } };
}
const applyChange = (text: string, ch: LaneChange) => applyEditsToText(text, buildLaneEdits(setup(text).ctx, ch));
const idxOf = (model: LaneModel, ...pos: [number, number, number][]) =>
  pos.map(([tm, n, d]) => model.noteAt({ tm, pos: frac(n, d) }));
const notesOf = (text: string) => {
  const s = setup(text);
  return s.t.notes.map((n) => ({ ch: n.ch, time: Math.round(n.time * 1000) / 1000, s: scrollText({ re: n.scrollRe, im: n.scrollIm }) }));
};

/** 時刻 now でのノーツの判定枠からのずれ（OpenTaiko の式） */
function offsetAt(t: TimedChart, i: number, now: number): [number, number] {
  const n = t.notes[i];
  const nb = beatAt(t.bpmPoints[0], now, t.compat);
  return scrollOffset({ ...n, direction: n.direction }, now, nb, 960, 1, t.compat);
}

describe('ノーツごとの SCROLL（二重スクロール）', () => {
  it('選んだノーツの直前に #SCROLL を入れ、後ろで元に戻す。時刻は変わらない', () => {
    const text = T('1111,', '1111,');
    const { model, parsed, lines } = setup(text);
    const ch = perNoteScroll(model, parsed, lines, idxOf(model, [0, 1, 4], [0, 3, 4]), () => ({ re: 2, im: 0 }));
    const out = applyChange(text, ch);
    expect(out).toBe(T('1', '#SCROLL 2', '1', '#SCROLL 1', '1', '#SCROLL 2', '1,', '#SCROLL 1', '1111,'));
    expect(notesOf(out).map((n) => n.s)).toEqual(['1', '2', '1', '2', '1', '1', '1', '1']);
    expect(notesOf(out).map((n) => n.time)).toEqual(notesOf(text).map((n) => n.time));
  });

  it('1つおき：2つ目から1つおきに値を変える。範囲の中の古い #SCROLL は書き直す', () => {
    const text = T('1111', '#SCROLL 1.5', '1111,', '2222,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i).filter((i) => model.notes[i].textMeasure === 0);
    const out = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 3, im: 0 }));
    const s = notesOf(out).map((n) => n.s);
    expect(s).toEqual(['1', '3', '1', '3', '1.5', '3', '1.5', '3', '1.5', '1.5', '1.5', '1.5']);
    expect(out.match(/#SCROLL/g)!.length).toBe(8);
  });

  it('1/4小節ごと：区切りの中のノーツはまとめて同じ値、区切りごとに交互', () => {
    const text = T('1111111111111111,', '11111111,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    const out = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 2, im: 0 }, 4));
    const s = notesOf(out).map((n) => n.s);
    expect(s).toEqual([
      ...['1', '1', '1', '1', '2', '2', '2', '2', '1', '1', '1', '1', '2', '2', '2', '2'],
      ...['1', '1', '2', '2', '1', '1', '2', '2'],
    ]);
    expect(notesOf(out).map((n) => n.time)).toEqual(notesOf(text).map((n) => n.time));
  });

  it('1小節ごと：小節ごとに交互。ノーツのない区切りも1つと数える', () => {
    const text = T('1111,', '0000,', '1111,', '1111,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    const out = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 3, im: 0 }, 1));
    expect(notesOf(out).map((n) => n.s)).toEqual(['1', '1', '1', '1', '1', '1', '1', '1', '3', '3', '3', '3']);
  });

  it('1/2小節ごと：途中から選んでも、最初のノーツの区切りはそのまま', () => {
    const text = T('1111,', '1111,');
    const { model, parsed, lines } = setup(text);
    const out = applyChange(text, alternateScroll(model, parsed, lines, idxOf(model, [0, 1, 4], [0, 2, 4], [0, 3, 4], [1, 0, 4], [1, 2, 4]), { re: 2, im: 0 }, 2));
    expect(notesOf(out).map((n) => n.s)).toEqual(['1', '1', '2', '2', '1', '1', '2', '1']);
  });

  it('#MEASURE が違う小節でも、小節を同じ数に分けて数える', () => {
    const text = T('#MEASURE 3/4', '111111,', '#MEASURE 4/4', '11111111,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    const out = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 2, im: 0 }, 2));
    expect(notesOf(out).map((n) => n.s)).toEqual(['1', '1', '1', '2', '2', '2', '1', '1', '1', '1', '2', '2', '2', '2']);
  });

  it('区切り目の音符だけ：区切りの頭にあるノーツはすべて変え、ほかはそのまま', () => {
    const text = T('1111111111111111,', '0110,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    const out = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 2, im: 0 }, 4, { headsOnly: true }));
    expect(notesOf(out).map((n) => n.s)).toEqual([...Array(4).fill(['2', '1', '1', '1']).flat(), '2', '2']);
    const half = applyChange(text, alternateScroll(model, parsed, lines, all, { re: 2, im: 0 }, 2, { headsOnly: true }));
    expect(notesOf(half).flatMap((n, i) => (n.s === '2' ? [i] : []))).toEqual([0, 8, 17]);
    expect(notesOf(out).map((n) => n.time)).toEqual(notesOf(text).map((n) => n.time));
  });

  it('区切り目の音符だけ：頭にノーツがなければ知らせる', () => {
    const { model, parsed, lines } = setup(T('0101,'));
    expect(() => alternateScroll(model, parsed, lines, [0, 1], { re: 2, im: 0 }, 1, { headsOnly: true })).toThrow(GimmickError);
  });

  it('大音符にする：SCROLL を変えたノーツだけ大きくなる（ノーツごと・区切りごと・区切り目だけ）', () => {
    const text = T('12121212,', '5008,', '#SCROLL 1', '1111,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    const run = (unit: 'notes' | number, headsOnly = false) =>
      notesOf(applyChange(text, alternateScroll(model, parsed, lines, all, { re: 2, im: 0 }, unit, { big: true, headsOnly })));
    for (const res of [run('notes'), run(4), run(2, true)]) {
      const orig = notesOf(text);
      expect(res.map((n) => n.time)).toEqual(orig.map((n) => n.time));
      res.forEach((n, i) => {
        const o = orig[i].ch;
        expect(n.ch).toBe(n.s === '2' ? ({ '1': '3', '2': '4', '5': '6' }[o] ?? o) : o);
      });
      expect(res.some((n) => n.s === '2')).toBe(true);
    }
    expect(run(2, true).map((n) => n.ch).join('')).toBe('32123212683131');
  });

  it('見た目で確かめる：同じ時刻に判定枠に来るが、速いノーツは遠くにいる', () => {
    const text = T('1111,');
    const { model, parsed, lines } = setup(text);
    const out = applyChange(text, perNoteScroll(model, parsed, lines, idxOf(model, [0, 1, 4]), () => ({ re: 2, im: 0 })));
    const t = setup(out).t;
    // 2つ目のノーツ（SCROLL 2）は判定時刻ちょうどに x=0
    expect(offsetAt(t, 1, t.notes[1].time)[0]).toBeCloseTo(0);
    // 0.5秒前には、ふつうの速さのノーツの2倍遠い
    const n1 = offsetAt(t, 1, t.notes[1].time - 500)[0];
    const n2 = offsetAt(t, 2, t.notes[2].time - 500)[0];
    expect(n1).toBeCloseTo(n2 * 2);
  });

  it('連打の終わりは頭と同じ値。ノーツがないとエラー', () => {
    const text = T('5008,');
    const { model, parsed, lines } = setup(text);
    const out = applyChange(text, perNoteScroll(model, parsed, lines, idxOf(model, [0, 0, 1]), () => ({ re: 2, im: 0 })));
    expect(notesOf(out).filter((n) => n.ch !== '0').map((n) => n.s)).toEqual(['2', '2']);
    expect(() => perNoteScroll(model, parsed, lines, [], () => null)).toThrow(GimmickError);
  });

  it('逆走・縦から：値は今の SCROLL から作る', () => {
    const text = T('#SCROLL 1.5', '11,');
    const { model, parsed, lines } = setup(text);
    const all = model.notes.map((_, i) => i);
    expect(notesOf(applyChange(text, reverseScroll(model, parsed, lines, all))).map((n) => n.s)).toEqual(['-1.5', '-1.5']);
    const v = applyChange(text, verticalScroll(model, parsed, lines, all, 'below'));
    expect(notesOf(v).map((n) => n.s)).toEqual(['0+1.5i', '0+1.5i']);
    // OpenTaiko では虚数が正なら下（y が正）から来る
    const t = setup(v).t;
    const [x, y] = offsetAt(t, 0, t.notes[0].time - 500);
    expect(x).toBeCloseTo(0);
    expect(y).toBeGreaterThan(0);
  });

  it('分岐の外と中をまたぐとエラー', () => {
    const text = T('1111,', '#BRANCHSTART p,80,90', '#N', '1111,', '#E', '1111,', '#M', '1111,', '#BRANCHEND', '1111,');
    const { model, parsed, lines } = setup(text);
    expect(() => perNoteScroll(model, parsed, lines, [0, 5], () => ({ re: 2, im: 0 }))).toThrow(/またぐ/);
  });
});

describe('スクロールのカーブ', () => {
  it('ノーツごと：最初が from、最後が to、途中は時刻の割合', () => {
    const text = T('1111,', '1111,', '1111,');
    const { model, parsed, lines } = setup(text);
    const ch = scrollCurve(model, parsed, lines, { tm: 0, pos: frac(0, 1) }, { tm: 1, pos: frac(0, 1) }, {
      from: { re: 0.5, im: 0 },
      to: { re: 2, im: 0 },
      ease: 'linear',
      step: 'notes',
      restore: true,
    });
    const out = applyChange(text, ch);
    expect(notesOf(out).map((n) => n.s)).toEqual(['0.5', '1', '1.5', '2', '1', '1', '1', '1', '1', '1', '1', '1']);
  });

  it('戻さないときは最後の値が続く。グリッドごとにも置ける', () => {
    const text = T('1000,', '1111,');
    const { model, parsed, lines } = setup(text);
    const ch = scrollCurve(model, parsed, lines, { tm: 0, pos: frac(0, 1) }, { tm: 1, pos: frac(0, 1) }, {
      from: { re: 1, im: 0 },
      to: { re: 4, im: 0 },
      ease: 'linear',
      step: 4,
      restore: false,
    });
    const out = applyChange(text, ch);
    expect(out).toBe(T('1', '#SCROLL 2', '0', '#SCROLL 3', '0', '#SCROLL 4', '0,', '1111,'));
    expect(notesOf(out).map((n) => n.s).slice(1)).toEqual(['4', '4', '4', '4']);
  });

  it('なめらかさの形', () => {
    expect(ease('linear', 0.5)).toBe(0.5);
    expect(ease('in', 0.5)).toBe(0.25);
    expect(ease('out', 0.5)).toBe(0.75);
    expect(ease('inout', 0.25)).toBe(0.125);
  });
});

describe('見た目の速さ（逆算）', () => {
  it('BPM × SCROLL。目標の見た目 BPM から SCROLL を出す（向きは保つ）', () => {
    expect(visualBpm(200, { re: 0.75, im: 0 })).toBe(150);
    expect(scrollForVisual(150, 200, { re: 1, im: 0 })).toEqual({ re: 0.75, im: 0 });
    expect(scrollForVisual(150, 200, { re: -2, im: 0 })).toEqual({ re: -0.75, im: 0 });
    const c = scrollForVisual(100, 100, { re: 0, im: 2 });
    expect(c.re).toBeCloseTo(0);
    expect(c.im).toBeCloseTo(1);
  });

  it('BPM が変わっても見た目の速さを保つ #SCROLL を入れる', () => {
    const text = T('1111,', '#BPMCHANGE 240', '1111,', '#BPMCHANGE 60', '1111,', '1111,');
    const { model, parsed, lines } = setup(text);
    const out = applyChange(text, keepVisualSpeed(model, parsed, lines, { tm: 0, pos: frac(0, 1) }, { tm: 3, pos: frac(0, 1) }));
    expect(out).toBe(T('1111,', '#BPMCHANGE 240', '#SCROLL 0.5', '1111,', '#BPMCHANGE 60', '#SCROLL 2', '1111,', '#SCROLL 1', '1111,'));
    const t = setup(out).t;
    for (const n of t.notes.slice(0, 12)) expect(n.bpm * n.scrollRe).toBeCloseTo(120);
  });

  it('値の読み書き', () => {
    expect(readScroll('1+2i')).toEqual({ re: 1, im: 2 });
    expect(readScroll('abc')).toBeNull();
    expect(scrollText({ re: 0.33333, im: 0 })).toBe('0.333');
    expect(scrollText({ re: 1, im: -2 })).toBe('1-2i');
  });
});

describe('ひな形（#HBSCROLL + #HISPEED）', () => {
  it('停止：止まっている間、後ろのノーツは画面の同じ位置にいて、時刻ちょうどに判定枠に来る', () => {
    const text = T('1111,', '0000,', '1111,');
    const { model } = setup(text);
    const r = hispeedSection(model, { tm: 1, pos: frac(0, 1) }, { tm: 2, pos: frac(0, 1) }, 0);
    expect(r.notesInside).toBe(0);
    expect(r.addedHb).toBe(true);
    const out = applyChange(text, r.change);
    expect(out).toBe(T('1111,', '#HBSCROLL', '#HISPEED 0', '0000,', '#HISPEED 1', '1111,'));
    const t = setup(out).t;
    // 小節2の頭のノーツは、止まっている間ずっと判定枠の上で待つ。2つ目のノーツで確かめる
    const i = t.notes.findIndex((n) => n.textMeasure === 2) + 1;
    expect(t.notes[i].mode).toBe(ScrollMode.HB);
    expect(offsetAt(t, i - 1, 2500)[0]).toBeCloseTo(0);
    // 小節2（2000〜4000ms）の間は動かない
    const a = offsetAt(t, i, 2100)[0];
    const b = offsetAt(t, i, 3900)[0];
    expect(a).toBeGreaterThan(0);
    expect(b).toBeCloseTo(a);
    // 自分の時刻ちょうどに判定枠
    expect(offsetAt(t, i, t.notes[i].time)[0]).toBeCloseTo(0);
    // 時刻は変わらない
    expect(notesOf(out).map((n) => n.time)).toEqual(notesOf(text).map((n) => n.time));
  });

  it('途中で加速：その間は画面のノーツ全部が k 倍の速さで動き、判定は時刻ちょうど', () => {
    const text = T('1111,', '1111,', '1111,');
    const { model } = setup(text);
    const out = applyChange(text, hispeedSection(model, { tm: 1, pos: frac(0, 1) }, { tm: 2, pos: frac(0, 1) }, 2).change);
    const t = setup(out).t;
    const i = t.notes.findIndex((n) => n.textMeasure === 2);
    const v1 = offsetAt(t, i, 2100)[0] - offsetAt(t, i, 2200)[0];
    const v0 = offsetAt(t, i, 4100)[0] - offsetAt(t, i, 4200)[0];
    expect(v1).toBeCloseTo(v0 * 2);
    for (let k = 0; k < t.notes.length; k++) expect(offsetAt(t, k, t.notes[k].time)[0]).toBeCloseTo(0);
  });

  it('もう HBSCROLL なら入れない。範囲の中に #HISPEED があるとエラー', () => {
    const text = T('#HBSCROLL', '1111,', '1111,');
    const { model } = setup(text);
    const r = hispeedSection(model, { tm: 0, pos: frac(1, 2) }, { tm: 1, pos: frac(0, 1) }, 0.5);
    expect(r.addedHb).toBe(false);
    expect(r.notesInside).toBe(1);
    const t2 = T('1111,', '#HISPEED 2', '1111,');
    const s2 = setup(t2);
    expect(() => hispeedSection(s2.model, { tm: 0, pos: frac(0, 1) }, { tm: 1, pos: frac(0, 1) }, 0)).toThrow(/HISPEED/);
  });
});

describe('スクロール速度グラフ', () => {
  it('ノーツごとの見た目の速さ（ふつう: BPM×SCROLL、HB: 今の BPM×HISPEED×SCROLL、BM: BPM×HISPEED）', () => {
    const text = T('#SCROLL 2', '11,', '#BPMCHANGE 60', '11,', '#BMSCROLL', '#SCROLL 3', '11,');
    const { t } = setup(text);
    const s = scrollSeries(t, 0);
    expect(s.points.map((p) => p.visual)).toEqual([240, 240, 120, 120, 60, 60]);
    expect(s.points.map((p) => p.scroll)).toEqual([2, 2, 2, 2, 3, 3]);
    expect(s.min).toBe(60);
    expect(s.max).toBe(240);
  });
});

describe('ギミックの解除（元に戻す）', () => {
  const P = (tm: number, n = 0, d = 1) => ({ tm, pos: frac(n, d) });

  it('ノーツごとの SCROLL を入れた後、同じノーツを選んで解除すると元の譜面に戻る', () => {
    const text = T('1111,', '1111,');
    const s = setup(text);
    const out = applyChange(text, perNoteScroll(s.model, s.parsed, s.lines, idxOf(s.model, [0, 1, 4], [0, 2, 4]), () => ({ re: 2, im: 0 })));
    expect(out).not.toBe(text);
    const s2 = setup(out);
    const r = clearGimmicksOfNotes(s2.model, s2.parsed, s2.lines, idxOf(s2.model, [0, 1, 4], [0, 2, 4]), false);
    expect(applyChange(out, r.change)).toBe(text);
    expect(r.restored).toEqual([]);
  });

  it('カーブを入れた範囲を解除すると元に戻る（範囲の終わりの戻す #SCROLL も消える）', () => {
    const text = T('#SCROLL 1.5', '1111,', '1111,', '1111,');
    const s = setup(text);
    const out = applyChange(text, scrollCurve(s.model, s.parsed, s.lines, P(1), P(2), { from: { re: 0.5, im: 0 }, to: { re: 3, im: 0 }, ease: 'in', step: 'notes', restore: true }));
    const s2 = setup(out);
    const r = clearGimmicks(s2.model, s2.parsed, s2.lines, P(1), P(2), false);
    const back = applyChange(out, r.change);
    expect(back).toBe(text);
    expect(notesOf(back).map((n) => n.s)).toEqual(Array(12).fill('1.5'));
  });

  it('範囲の後ろの速さは変えない（必要なら範囲の終わりに元の SCROLL を入れ直す）', () => {
    const text = T('1111,', '#SCROLL 2', '1111,', '1111,');
    const s = setup(text);
    const r = clearGimmicks(s.model, s.parsed, s.lines, P(1), P(1, 1, 2), false);
    expect(r.restored).toEqual(['#SCROLL 2']);
    const out = applyChange(text, r.change);
    expect(notesOf(out).map((n) => n.s)).toEqual(['1', '1', '1', '1', '1', '1', '2', '2', '2', '2', '2', '2']);
    expect(notesOf(out).map((n) => n.time)).toEqual(notesOf(text).map((n) => n.time));
  });

  it('範囲の終わりに別の値の #SCROLL があれば、それはそのまま', () => {
    const text = T('#SCROLL 2', '1111,', '#SCROLL 3', '1111,');
    const s = setup(text);
    const r = clearGimmicks(s.model, s.parsed, s.lines, P(0), P(1), false);
    expect(applyChange(text, r.change)).toBe(T('1111,', '#SCROLL 3', '1111,'));
  });

  it('まとめて解除：停止のひな形を消す。後ろの流れ方（HB）は保つ', () => {
    const text = T('1111,', '0000,', '1111,');
    const s = setup(text);
    const out = applyChange(text, hispeedSection(s.model, P(1), P(2), 0).change);
    const s2 = setup(out);
    // SCROLL だけの解除では消すものがない
    expect(() => clearGimmicks(s2.model, s2.parsed, s2.lines, P(1), P(2), false)).toThrow(GimmickError);
    const r = clearGimmicks(s2.model, s2.parsed, s2.lines, P(1), P(2), true);
    expect(r.restored).toEqual(['#HBSCROLL']);
    const back = applyChange(out, r.change);
    expect(back).toBe(T('1111,', '0000,', '#HBSCROLL', '1111,'));
    const t = setup(back).t;
    expect(t.notes.filter((n) => n.textMeasure < 2).every((n) => n.mode === ScrollMode.Normal)).toBe(true);
    expect(t.notes.filter((n) => n.textMeasure === 2).every((n) => n.mode === ScrollMode.HB)).toBe(true);
  });

  it('まとめて解除：範囲が後ろまで全部なら HBSCROLL も残らない', () => {
    const text = T('1111,', '#HBSCROLL', '#HISPEED 0', '0000,', '#HISPEED 1', '1111,');
    const s = setup(text);
    const r = clearGimmicks(s.model, s.parsed, s.lines, P(1), null, true);
    expect(applyChange(text, r.change)).toBe(T('1111,', '0000,', '1111,'));
  });

  it('分けた行はつなげ直す。ほかの命令やコメントのある所はそのまま', () => {
    const text = T('1', '#SCROLL 2', '1', '#BPMCHANGE 200', '1', '#SCROLL 3 // メモ', '1,', '1111,');
    const s = setup(text);
    const r = clearGimmicks(s.model, s.parsed, s.lines, P(0), null, false);
    expect(applyChange(text, r.change)).toBe(T('11', '#BPMCHANGE 200', '1', '// メモ', '1,', '1111,'));
  });

  it('範囲に #SCROLL がないとエラー', () => {
    const text = T('1111,', '1111,');
    const s = setup(text);
    expect(() => clearGimmicks(s.model, s.parsed, s.lines, P(0), P(1), false)).toThrow(/SCROLL/);
  });
});
