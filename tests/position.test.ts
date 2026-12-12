/**
 * プレビューのノーツ位置が OpenTaiko と同じ式で計算されているか。
 */
import { describe, expect, it } from 'vitest';
import { scrollOffset, PX_PER_4BEATS } from '../src/preview/position';
import { ScrollMode, beatAt, computeTiming } from '../src/core/timing';
import { parseTja } from '../src/core/parser';

const base = { beatRe: 0, beatIm: 0, bpm: 120, scrollRe: 1, scrollIm: 0, mode: ScrollMode.Normal, direction: 0 };
const now0 = { re: 0, im: 0 };

describe('ノーツの位置', () => {
  it('通常: 1拍先(BPM120なら500ms)は 960/4=240px 右', () => {
    const [x, y] = scrollOffset({ ...base, time: 500 }, 0, now0, PX_PER_4BEATS, 1, 'oos');
    expect(x).toBeCloseTo(240);
    expect(y).toBe(0);
  });
  it('通常: SCROLL 2 なら2倍、見た目の倍率も掛かる', () => {
    expect(scrollOffset({ ...base, time: 500, scrollRe: 2 }, 0, now0, 960, 1, 'oos')[0]).toBeCloseTo(480);
    expect(scrollOffset({ ...base, time: 500 }, 0, now0, 960, 1.5, 'oos')[0]).toBeCloseTo(360);
  });
  it('HBSCROLL: 拍の差（16分=1）で決まる。16分4つ=1拍=240px、SCROLL 2 で 480px', () => {
    const o = { ...base, time: 99999, beatRe: 4, mode: ScrollMode.HB };
    expect(scrollOffset(o, 0, now0, 960, 1, 'oos')[0]).toBeCloseTo(240);
    expect(scrollOffset({ ...o, scrollRe: 2 }, 0, now0, 960, 1, 'oos')[0]).toBeCloseTo(480);
  });
  it('BMSCROLL: SCROLL は効かない', () => {
    const o = { ...base, beatRe: 4, scrollRe: 3, mode: ScrollMode.BM, time: 0 };
    expect(scrollOffset(o, 0, now0, 960, 1, 'oos')[0]).toBeCloseTo(240);
  });
  it('複素数の SCROLL は縦にも動く（OpenTaiko は下向き、次郎互換は上向き）', () => {
    const o = { ...base, time: 500, scrollRe: 0, scrollIm: 1 };
    const [x1, y1] = scrollOffset(o, 0, now0, 960, 1, 'oos');
    expect(x1).toBeCloseTo(0);
    expect(y1).toBeCloseTo(240);
    expect(scrollOffset(o, 0, now0, 960, 1, 'jiro1')[1]).toBeCloseTo(-240);
  });
  it('#DIRECTION 5（→）は左右が逆になる', () => {
    expect(scrollOffset({ ...base, time: 500, direction: 5 }, 0, now0, 960, 1, 'oos')[0]).toBeCloseTo(-240);
  });
  it('HBSCROLL + #DELAY: OpenTaiko は止まっている間もノーツが流れ、次郎互換は止まる', () => {
    const tja = ['BPM:120', 'COURSE:Oni', '#START', '#HBSCROLL', '1000,', '#DELAY 1', '1000,', '#END'].join('\n');
    const p = parseTja(tja);
    const oos = computeTiming(p, p.sections[0], 0, { compat: 'oos' });
    const jiro = computeTiming(p, p.sections[0], 0, { compat: 'jiro1' });
    // 2小節目のノーツは 2000ms + 1000ms = 3000ms
    expect(oos.notes[1].time).toBeCloseTo(3000);
    expect(jiro.notes[1].time).toBeCloseTo(3000);
    // 2500ms の時点の位置
    const at = (t: typeof oos, now: number) => scrollOffset(t.notes[1], now, beatAt(t.bpmPoints[0], now, t.compat), 960, 1, t.compat)[0];
    // OpenTaiko: 拍も進むので、2000ms→2500ms でノーツは近づく
    expect(at(oos, 2500)).toBeLessThan(at(oos, 2000));
    // 次郎互換: DELAY の間は拍が止まるので、位置が変わらない
    expect(at(jiro, 2500)).toBeCloseTo(at(jiro, 2200));
  });
});
