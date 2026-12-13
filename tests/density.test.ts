/**
 * 密度と統計のテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { densityStats, instantSeries, measureSeries, npsAt } from '../src/stats/density';

function stats(body: string[], head: string[] = []) {
  const p = parseTja(['BPM:120', ...head, 'COURSE:Oni', 'BALLOON:7', '#START', ...body, '#END'].join('\n'));
  const t = computeTiming(p, p.sections[0], 0);
  return { t, st: densityStats(t, 0) };
}

describe('密度', () => {
  it('数と内訳・連打の秒数・風船', () => {
    // BPM120: 1小節 = 2秒。16分 = 125ms
    const { st } = stats(['1234500000080000,', '7000000080000000,']);
    expect(st.combo).toBe(4);
    expect([st.don, st.ka, st.donBig, st.kaBig]).toEqual([1, 1, 1, 1]);
    expect(st.rolls).toBe(1);
    expect(st.rollSeconds).toBeCloseTo(0.875);
    expect(st.balloons).toBe(1);
    expect(st.balloonHits).toBe(7);
  });

  it('最大密度（1秒に入る数）とその位置', () => {
    // 1小節目は4分（1秒に2個）、2小節目は16分（1秒に8個）
    const { st } = stats(['1111,', '1111111111111111,']);
    expect(st.max1s.count).toBe(8);
    expect(st.max1s.start).toBeCloseTo(2000);
    expect(st.avgNps).toBeCloseTo(20 / 3.875);
  });

  it('1秒ごと（なめらか・区切り）、瞬間、小節ごと', () => {
    const { t, st } = stats(['1111,', '1111111111111111,']);
    expect(npsAt(st, 3000, 'sliding')).toBe(8);
    expect(npsAt(st, 500, 'bucket')).toBe(2);
    expect(npsAt(st, 2500, 'bucket')).toBe(8);
    const inst = instantSeries(st);
    expect(inst[1]).toBeCloseTo(2); // 4分の間隔 500ms → 2/秒
    expect(inst[inst.length - 1]).toBeCloseTo(8); // 16分 125ms → 8/秒
    const ms = measureSeries(t, st, 0);
    expect(ms.map((m) => m.nps)).toEqual([2, 8]);
  });

  it('ノーツが無い譜面', () => {
    const { st } = stats(['0,']);
    expect(st.combo).toBe(0);
    expect(st.max1s.count).toBe(0);
  });
});
