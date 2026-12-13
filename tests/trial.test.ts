/**
 * 試し打ちの判定のテスト（OpenTaiko 0.7.0.21 の決まりに合わせる）。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { TrialJudge, zoneOf, zonesFor } from '../src/play/trial';

function chart(body: string[]) {
  const p = parseTja(['BPM:120', 'COURSE:Oni', '#START', ...body, '#END'].join('\n'));
  return computeTiming(p, p.sections[0], 0);
}

function judge(body: string[], opts: { speed?: number; difficulty?: number; range?: { start: number; end: number } } = {}) {
  const t = chart(body);
  const speed = opts.speed ?? 1;
  return { t, j: new TrialJudge(t.notes, 1, opts.range ?? { start: -1e9, end: 1e9 }, zonesFor(opts.difficulty ?? 3, speed), speed) };
}

describe('判定の幅', () => {
  it('むずかしい以上は 25/75/108、かんたん・ふつうは 42/108/125', () => {
    expect(zonesFor(3, 1)).toEqual({ good: 25, ok: 75, bad: 108 });
    expect(zonesFor(2, 1)).toEqual({ good: 25, ok: 75, bad: 108 });
    expect(zonesFor(4, 1)).toEqual({ good: 25, ok: 75, bad: 108 });
    expect(zonesFor(0, 1)).toEqual({ good: 42, ok: 108, bad: 125 });
    expect(zonesFor(1, 1)).toEqual({ good: 42, ok: 108, bad: 125 });
    // タワーは SIDE:Normal のときだけやさしい幅
    expect(zonesFor(5, 1, true)).toEqual({ good: 42, ok: 108, bad: 125 });
    expect(zonesFor(5, 1, false)).toEqual({ good: 25, ok: 75, bad: 108 });
  });
  it('再生速度を掛けて切り捨てる', () => {
    expect(zonesFor(3, 0.5)).toEqual({ good: 12, ok: 37, bad: 54 });
    expect(zonesFor(3, 1.5)).toEqual({ good: 37, ok: 112, bad: 162 });
  });
  it('境界は含む', () => {
    const z = zonesFor(3, 1);
    expect(zoneOf(25, z)).toBe('perfect');
    expect(zoneOf(26, z)).toBe('good');
    expect(zoneOf(75, z)).toBe('good');
    expect(zoneOf(76, z)).toBe('poor');
    expect(zoneOf(108, z)).toBe('poor');
    expect(zoneOf(109, z)).toBe('miss');
  });
});

describe('叩いたノーツの判定', () => {
  it('良・可・不可、差は整数に切り捨て', () => {
    // 4分のドン: 0, 500, 1000, 1500 ms
    const { j } = judge(['1111,']);
    expect(j.hit('don', 25.9)).toMatchObject({ type: 'judge', judge: 'perfect' });
    expect(j.hit('don', 500 - 60)).toMatchObject({ judge: 'good', delta: -60 });
    expect(j.hit('don', 1100)).toMatchObject({ judge: 'poor' });
    // 不可の幅の外は叩いても何も起きない
    expect(j.hit('don', 1500 + 200)).toMatchObject({ type: 'none' });
  });

  it('色が違うと叩けない（次の同じ色のノーツを探す）', () => {
    // ドン(0) カッ(125ms) … 16分
    const { j } = judge(['1200000000000000,']);
    // カッを 10ms で叩く → ドンは色が違うので、125ms のカッ（差115、不可の幅の外）… 何もなし
    expect(j.hit('ka', 10)).toMatchObject({ type: 'none' });
    // カッを 60ms で叩くと、カッ(125)に可
    expect(j.hit('ka', 60)).toMatchObject({ type: 'judge', judge: 'good', noteIdx: 1 });
    // ドンはまだ叩ける
    expect(j.hit('don', 30)).toMatchObject({ judge: 'good', noteIdx: 0 });
  });

  it('大音符は片手で判定される', () => {
    const { j } = judge(['3,']);
    expect(j.hit('don', 0)).toMatchObject({ type: 'judge', judge: 'perfect' });
  });

  it('不可の幅を過ぎると見逃し、コンボが切れる', () => {
    const { j } = judge(['1111,']);
    j.hit('don', 0);
    j.hit('don', 500);
    expect(j.combo).toBe(2);
    j.update(1000 + 109);
    const c = j.counts();
    expect(c.miss).toBe(1);
    expect(j.combo).toBe(0);
    expect(c.maxCombo).toBe(2);
  });

  it('過ぎたノーツが不可で、先のノーツが良なら先のノーツ', () => {
    // 16分（125ms 間隔）: ドン(0) ドン(125)
    const { j } = judge(['1100000000000000,']);
    // 100ms: ドン0 は差100（不可）、ドン125 は差25（良）→ 先のノーツ
    expect(j.hit('don', 100)).toMatchObject({ judge: 'perfect', noteIdx: 1 });
  });

  it('過ぎたノーツも先のノーツも良・可なら過ぎたほう', () => {
    // 32分（62.5ms 間隔）
    const { j } = judge(['11000000000000000000000000000000,']);
    expect(j.hit('don', 30)).toMatchObject({ noteIdx: 0, judge: 'good' });
  });

  it('紫ノーツはドンとカッを 50ms 以内に両方、1打目の時刻で判定', () => {
    const { j } = judge(['G000,']);
    expect(j.hit('don', 20)).toMatchObject({ type: 'wait' });
    // 同じ色ではだめ
    expect(j.hit('don', 30)).toMatchObject({ type: 'none' });
    expect(j.hit('ka', 60)).toMatchObject({ type: 'judge', judge: 'perfect', delta: 20 });
  });

  it('紫ノーツの待ちが切れたら、もう一度1打目から', () => {
    const { j } = judge(['G000,']);
    j.hit('ka', -30);
    // 50ms 過ぎてからのドンは新しい1打目
    expect(j.hit('don', 21)).toMatchObject({ type: 'wait' });
    expect(j.hit('ka', 40)).toMatchObject({ type: 'judge', judge: 'perfect', delta: 21 });
  });

  it('紫ノーツの1打目が不可ならその場で不可', () => {
    const { j } = judge(['G000,']);
    expect(j.hit('don', -100)).toMatchObject({ type: 'judge', judge: 'poor' });
  });

  it('連打はどちらの色でも、風船はドンだけ', () => {
    const { j, t } = judge(['5000000000000008,', '7000000000000008,'], {});
    void t;
    expect(j.hit('ka', 500)).toMatchObject({ type: 'roll' });
    expect(j.hit('don', 600)).toMatchObject({ type: 'roll' });
    expect(j.hit('ka', 2500)).toMatchObject({ type: 'none' });
    expect(j.hit('don', 2500)).toMatchObject({ type: 'roll' });
    expect(j.counts().roll).toBe(3);
  });

  it('区間の外のノーツは数えない', () => {
    // 0, 500, 1000, 1500, 2000(次の小節)...
    const { j } = judge(['1111,', '1111,'], { range: { start: 1000, end: 2500 } });
    expect(j.total).toBe(3);
    expect(j.hit('don', 0)).toMatchObject({ type: 'none' });
  });

  it('途中から始めたら、その前のノーツは数えない', () => {
    const { j } = judge(['1111,']);
    j.skipBefore(800);
    expect(j.total).toBe(2);
  });

  it('再生速度 0.5 では幅も半分', () => {
    const { j } = judge(['1,'], { speed: 0.5 });
    expect(j.hit('don', 13)).toMatchObject({ judge: 'good' });
  });

  it('結果の数と平均のずれ', () => {
    const { j } = judge(['1111,']);
    j.hit('don', 10);
    j.hit('don', 520);
    j.hit('don', 1090);
    j.update(5000);
    const c = j.counts();
    expect(c).toMatchObject({ perfect: 2, good: 0, poor: 1, miss: 1, judged: 4, total: 4, maxCombo: 2 });
    expect(c.meanDelta).toBe(15);
    expect(j.finished).toBe(true);
  });
});
