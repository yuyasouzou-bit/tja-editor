/**
 * マーカー（BPM・SCROLL などの命令）のコピー・切り取り・貼り付けのテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { applyEditsToText } from '../src/core/edit';
import { frac } from '../src/core/frac';
import { LaneModel, type Pos } from '../src/lanes/model';
import { buildLaneEdits, type LaneChange } from '../src/lanes/ops';
import { copyMarkers, cutMarkerEdits, findPlaced, pasteMarkers } from '../src/lanes/markers';

const T = (...body: string[]) => ['BPM:120', 'COURSE:Oni', '#START', ...body, '#END'].join('\n');
function setup(text: string) {
  const parsed = parseTja(text);
  const section = parsed.sections[0];
  const model = new LaneModel(computeTiming(parsed, section, 0), 0);
  const lines = text.split('\n');
  const apply = (ch: LaneChange) => applyEditsToText(text, buildLaneEdits({ lines, parsed, section, chart: section.charts[0], model, opts: { width: 'min' } }, ch));
  return { model, lines, apply };
}
const at = (tm: number, n = 0, d = 1): Pos => ({ tm, pos: frac(n, d) });
/** 種類で選んでコピー → 貼り付け（cut なら先に切り取る） */
function run(text: string, names: string[], to: Pos, cut = false) {
  const a = setup(text);
  const evs = a.model.events.filter((e) => names.includes(e.name));
  const clip = copyMarkers(a.model, a.lines, evs, null, false);
  const b = cut ? setup(a.apply({ lineEdits: cutMarkerEdits(a.lines, clip.events) })) : a;
  const p = pasteMarkers(b.model, b.lines, to, clip.items);
  return { text: b.apply(p.change), clip, paste: p };
}

describe('マーカーのコピーと貼り付け', () => {
  it('小節の頭の BPM を、別の小節の途中に写す', () => {
    const r = run(T('#BPMCHANGE 200', '1111,', '2222,'), ['#BPMCHANGE'], at(1, 1, 2));
    expect(r.text).toBe(T('#BPMCHANGE 200', '1111,', '22', '#BPMCHANGE 200', '22,'));
  });
  it('切り取ると元の場所から消え、分かれていたノーツの行は1行に戻る', () => {
    const r = run(T('11', '#SCROLL 2', '11,', '2222,'), ['#SCROLL'], at(1), true);
    expect(r.text).toBe(T('1111,', '#SCROLL 2', '2222,'));
  });
  it('長い行（48文字ごとの改行）は、切り取ってもつなげない', () => {
    const l = '1'.repeat(48);
    const r = run(T(l, '#SCROLL 2', `${l},`, '2,'), ['#SCROLL'], at(1), true);
    expect(r.text).toBe(T(l, `${l},`, '#SCROLL 2', '2,'));
  });
  it('いくつもの SCROLL を、間の長さを保って写す（拍子の違う小節をまたぐ）', () => {
    const r = run(T('1', '#SCROLL 1.5', '1', '#SCROLL 1+2i', '11,', '#MEASURE 2/4', '22,', '22,'), ['#SCROLL'], at(1, 1, 2));
    expect(r.text).toContain(['#MEASURE 2/4', '2', '#SCROLL 1.5', '2,', '#SCROLL 1+2i', '22,'].join('\n'));
  });
  it('BPM と SCROLL を同じ順で写す', () => {
    const r = run(T('#BPMCHANGE 200', '#SCROLL 0.5', '1,', '2,'), ['#BPMCHANGE', '#SCROLL'], at(1));
    expect(r.text).toBe(T('#BPMCHANGE 200', '#SCROLL 0.5', '1,', '#BPMCHANGE 200', '#SCROLL 0.5', '2,'));
  });
  it('同じ位置に同じ命令があれば、値を置き換える（コメントは残す）', () => {
    const r = run(T('#BPMCHANGE 200', '1,', '#SCROLL 3', '#BPMCHANGE 90 // ゆっくり', '2,'), ['#BPMCHANGE'], at(1));
    // 2つとも選ばれるので、最初の1つを小節2に置く
    expect(r.paste.replaced).toBe(1);
    expect(r.text).toContain('#SCROLL 3\n#BPMCHANGE 200 // ゆっくり\n2,');
  });
  it('GOGOEND は、同じ位置の GOGOSTART の手前に入れる', () => {
    const t = T('#GOGOSTART', '1,', '#GOGOEND', '2,', '3,', '#GOGOSTART', '4,', '#GOGOEND', '1,');
    const a = setup(t);
    const clip = copyMarkers(a.model, a.lines, a.model.events.slice(0, 2), null, false);
    const out = a.apply(pasteMarkers(a.model, a.lines, at(2), clip.items).change);
    expect(out).toBe(T('#GOGOSTART', '1,', '#GOGOEND', '2,', '#GOGOSTART', '3,', '#GOGOEND', '#GOGOSTART', '4,', '#GOGOEND', '1,'));
  });
  it('拍子だけなら小節の頭に写す。ほかと一緒なら外す', () => {
    const t = T('#MEASURE 3/4', '#SCROLL 2', '111,', '111,');
    expect(run(t, ['#MEASURE'], at(1, 1, 3)).text).toBe(T('#MEASURE 3/4', '#SCROLL 2', '111,', '#MEASURE 3/4', '111,'));
    const r = run(t, ['#MEASURE', '#SCROLL'], at(1));
    expect(r.clip.measuresLeft).toBe(1);
    expect(r.text).toBe(T('#MEASURE 3/4', '#SCROLL 2', '111,', '#SCROLL 2', '111,'));
  });
  it('分岐の区切りはコピーしない。譜面の終わりより後ろには置かない', () => {
    const t = T('#SCROLL 2', '1,', '#SECTION', '#SCROLL 3', '1,');
    const a = setup(t);
    const clip = copyMarkers(a.model, a.lines, a.model.events, null, false);
    expect(clip.skipped).toBe(1);
    expect(clip.items.map((x) => x.arg)).toEqual(['2', '3']);
    const p = pasteMarkers(a.model, a.lines, at(1), clip.items);
    expect(p.outside).toBe(1);
  });
  it('空の小節にも貼れる。貼ったものを選び直せる', () => {
    const r = run(T('#SCROLL 2', '1,', ',', '1,'), ['#SCROLL'], at(1, 1, 4));
    const b = setup(r.text);
    const ev = b.model.events.filter((e) => e.name === '#SCROLL');
    expect(ev).toHaveLength(2);
    expect(b.model.timeAt(at(1, 1, 4))).toBeCloseTo(ev[1].time);
    expect(findPlaced(b.model, r.paste.placed)).toEqual([ev[1].line]);
  });
  it('ノーツとマーカーを1回の書き換えで貼る', () => {
    const a = setup(T('#SCROLL 2', '1020,', '0000,'));
    const clip = copyMarkers(a.model, a.lines, a.model.events, frac(0, 1), true);
    const p = pasteMarkers(a.model, a.lines, at(1), clip.items);
    expect(a.apply({ ...p.change, notes: [{ p: at(1), ch: '1' }, { p: at(1, 1, 2), ch: '2' }] })).toBe(T('#SCROLL 2', '1020,', '#SCROLL 2', '1020,'));
  });
});
