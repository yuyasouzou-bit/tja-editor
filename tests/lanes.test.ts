/**
 * レーンの位置計算と、レーン操作 → 文字の書き換え のテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { applyEditsToText } from '../src/core/edit';
import { frac } from '../src/core/frac';
import { LaneModel } from '../src/lanes/model';
import { buildLaneEdits, type LaneChange } from '../src/lanes/ops';

function setup(text: string) {
  const parsed = parseTja(text);
  const section = parsed.sections[0];
  const t = computeTiming(parsed, section, 0);
  const model = new LaneModel(t, 0);
  return { parsed, section, t, model, ctx: { lines: text.split('\n'), parsed, section, chart: section.charts[0], model, opts: { width: 'min' as const } } };
}
function apply(text: string, ch: LaneChange) {
  const s = setup(text);
  return applyEditsToText(text, buildLaneEdits(s.ctx, ch));
}

const T = (...body: string[]) => ['BPM:120', 'COURSE:Oni', '#START', ...body, '#END'].join('\n');

describe('位置と時刻', () => {
  it('BPM120・4/4 の小節は2秒。途中のBPM変化も反映', () => {
    const { model } = setup(T('1111,', '11', '#BPMCHANGE 240', '11,'));
    expect(model.timeAt({ tm: 0, pos: frac(1, 2) })).toBeCloseTo(1000);
    expect(model.timeAt({ tm: 1, pos: frac(1, 2) })).toBeCloseTo(3000);
    expect(model.timeAt({ tm: 1, pos: frac(3, 4) })).toBeCloseTo(3250);
    const p = model.snap(3260, 16)!;
    expect(p.tm).toBe(1);
    expect(p.pos).toEqual(frac(3, 4));
  });
  it('グリッドで進む・戻る（小節をまたぐ）', () => {
    const { model } = setup(T('#MEASURE 3/4', '111,', '111,'));
    expect(model.step({ tm: 0, pos: frac(2, 3) }, 4, 1)).toEqual({ tm: 1, pos: frac(0, 1) });
    expect(model.step({ tm: 1, pos: frac(0, 1) }, 4, -1)).toEqual({ tm: 0, pos: frac(2, 3) });
    expect(model.step({ tm: 0, pos: frac(1, 6) }, 4, 1)).toEqual({ tm: 0, pos: frac(1, 3) });
  });
  it('全音符の長さ ⇔ 位置', () => {
    const { model } = setup(T('#MEASURE 3/4', '111,', '#MEASURE 4/4', '1111,'));
    expect(model.wholeOf({ tm: 1, pos: frac(1, 4) })).toEqual(frac(1, 1));
    expect(model.posOfWhole(frac(5, 8))).toEqual({ tm: 0, pos: frac(5, 6) });
  });
  it('DELAY の後ろは時刻がずれる', () => {
    const { model } = setup(T('11', '#DELAY 1', '11,'));
    expect(model.timeAt({ tm: 0, pos: frac(1, 2) })).toBeCloseTo(2000);
  });
});

describe('レーン操作の書き換え', () => {
  it('ノーツを置く・消す（複数の小節を1回で）', () => {
    const t = T('1000, // a', '2000,');
    expect(apply(t, { notes: [{ p: { tm: 0, pos: frac(1, 4) }, ch: '2' }, { p: { tm: 1, pos: frac(0, 1) }, ch: '0' }] })).toBe(T('1200, // a', '0000,'));
  });
  it('風船を置くと BALLOON に打数が入る（間に入れる）', () => {
    const t = ['BPM:120', 'COURSE:Oni', 'BALLOON:10,30', '#START', '7008,', '0000,', '7008,', '#END'].join('\n');
    const out = apply(t, { notes: [{ p: { tm: 1, pos: frac(0, 1) }, ch: '7', balloon: 20 }, { p: { tm: 1, pos: frac(1, 2) }, ch: '8' }] });
    expect(out).toContain('BALLOON:10,20,30');
    expect(out).toContain('7080,');
  });
  it('風船を消すと BALLOON から抜ける', () => {
    const t = ['BPM:120', 'COURSE:Oni', 'BALLOON:10,30', '#START', '7008,', '7008,', '#END'].join('\n');
    const out = apply(t, { notes: [{ p: { tm: 0, pos: frac(0, 1) }, ch: '0' }, { p: { tm: 0, pos: frac(3, 4) }, ch: '0' }] });
    expect(out).toContain('BALLOON:30\n');
  });
  it('COURSE より前に BALLOON があれば、その値を元にコースに作る', () => {
    const t = ['BALLOON:8', 'COURSE:Oni', '#START', '7008,', '0,', '#END'].join('\n');
    const out = apply(t, { notes: [{ p: { tm: 1, pos: frac(0, 1) }, ch: '7', balloon: 4 }] });
    expect(out.split('\n').slice(0, 3)).toEqual(['BALLOON:8', 'COURSE:Oni', 'BALLOON:8,4']);
  });
  it('打数を変える', () => {
    const t = ['COURSE:Oni', 'BALLOON: 10, 30', '#START', '7008,', '7008,', '#END'].join('\n');
    expect(apply(t, { balloonSet: [{ index: 1, value: 99 }] })).toContain('BALLOON:10,99');
  });
});
