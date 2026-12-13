/**
 * 運手の分析（色の切り替わり）のテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { donRatio, handStats, topChangeMeasures } from '../src/stats/hands';

function chart(body: string[], head: string[] = []) {
  const p = parseTja(['BPM:120', ...head, 'COURSE:Oni', '#START', ...body, '#END'].join('\n'));
  return computeTiming(p, p.sections[0], 0);
}

describe('運手の分析', () => {
  it('ドド・ドカ・カド・カカを数える（16分のつながり）', () => {
    // 16分で ド カ カ ド ド
    const t = chart(['1221100000000000,']);
    const st = handStats(t, 0);
    expect(st.pairs).toEqual({ dd: 1, dk: 1, kd: 1, kk: 1 });
    expect(st.changeRate).toBeCloseTo(0.5);
    expect(st.streams.length).toBe(1);
    expect(st.longest?.count).toBe(5);
    expect(st.longest?.changes).toBe(2);
    expect([st.don, st.ka]).toEqual([3, 2]);
  });

  it('間が16分より長いとつながりが切れる（8分にすると、つながる）', () => {
    // 8分おき（16分の間に0が1つ）で ド カ ド カ
    const t = chart(['1020102000000000,']);
    expect(handStats(t, 0, 16).streams.length).toBe(0);
    expect(handStats(t, 0, 16).pairs).toEqual({ dd: 0, dk: 0, kd: 0, kk: 0 });
    const st8 = handStats(t, 0, 8);
    expect(st8.pairs).toEqual({ dd: 0, dk: 2, kd: 1, kk: 0 });
    expect(st8.streams[0].count).toBe(4);
    // 「全部」なら離れていてもつながる
    const t2 = chart(['1000,', '2000,']);
    expect(handStats(t2, 0, 0).pairs.dk).toBe(1);
    expect(handStats(t2, 0, 16).pairs.dk).toBe(0);
  });

  it('BPM が変わると音符の長さも変わる', () => {
    // BPM240 の16分 = 62.5ms。BPM120 の32分と同じ間
    const t = chart(['#BPMCHANGE 240', '1212000000000000,']);
    expect(handStats(t, 0, 16).pairs.dk).toBe(2);
    const t2 = chart(['12120000000000000000000000000000,']);
    expect(handStats(t2, 0, 16).pairs.dk).toBe(2);
  });

  it('大音符は同じ色、紫ノーツはつながりを切る、連打は数えない', () => {
    const t = chart(['13240000000000000000000000000000,']); // 32分 ド 大ド カ 大カ
    const st = handStats(t, 0, 32);
    expect(st.pairs).toEqual({ dd: 1, dk: 1, kd: 0, kk: 1 });
    expect(st.measures[0].big).toBe(2);
    const t2 = chart(['1G21000000000000,']);
    const s2 = handStats(t2, 0);
    expect(s2.purple).toBe(1);
    expect(s2.pairs).toEqual({ dd: 0, dk: 0, kd: 1, kk: 0 });
    const t3 = chart(['1500000800000000,']);
    expect(handStats(t3, 0).don).toBe(1);
  });

  it('小節ごとの色の割合と、切り替わりの多い小節', () => {
    const t = chart(['1111,', '1212121212121212,', '2222,', '0,']);
    const st = handStats(t, 0);
    expect(st.measures.map((m) => donRatio(m))).toEqual([1, 0.5, 0, null]);
    const top = topChangeMeasures(st);
    expect(top[0].measureNo).toBe(2);
    expect(top[0].pairs.dk + top[0].pairs.kd).toBe(15);
  });

  it('同じ色が続いたいちばん長い数', () => {
    const t = chart(['1111122000000000,']);
    const st = handStats(t, 0);
    expect(st.longestSameColor?.count).toBe(5);
    expect(st.longestSameColor?.color).toBe('don');
  });

  it('分岐ごとに分けて数える', () => {
    const t = chart(['#BRANCHSTART p,50,80', '#N', '1111000000000000,', '#E', '1212000000000000,', '#M', '1221000000000000,', '#BRANCHEND']);
    expect(handStats(t, 0).pairs.dd).toBe(3);
    expect(handStats(t, 1).pairs.dk).toBe(2);
    expect(handStats(t, 2).pairs).toEqual({ dd: 0, dk: 1, kd: 1, kk: 1 });
  });
});
