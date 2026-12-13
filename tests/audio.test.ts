/**
 * 音の立ち上がり・OFFSET の推定・タップ BPM のテスト（作った音で確かめる）。
 */
import { describe, expect, it } from 'vitest';
import { computeOnsets, estimateShift } from '../src/audio/onsets';
import { bpmFromTaps, roundBpm, TapTempo } from '../src/audio/tap';

/** 乱数（毎回同じ並び） */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** 太鼓っぽい音（短く減衰する雑音＋低い音）を hits の時刻に置き、ずっと鳴る音と雑音を重ねる */
function makeSong(hits: number[], sec: number, sr = 44100): Float32Array {
  const r = rng(1);
  const x = new Float32Array(Math.floor(sec * sr));
  for (let i = 0; i < x.length; i++) x[i] = 0.02 * (r() * 2 - 1) + 0.1 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.05 * Math.sin((2 * Math.PI * 330 * i) / sr);
  for (const h of hits) {
    const s0 = Math.round(h * sr);
    for (let k = 0; k < sr * 0.12 && s0 + k < x.length; k++) {
      const env = Math.exp(-k / (sr * 0.02));
      x[s0 + k] += env * (0.6 * (r() * 2 - 1) + 0.5 * Math.sin((2 * Math.PI * 120 * k) / sr));
    }
  }
  return x;
}

describe('立ち上がりと OFFSET の推定', () => {
  const r = rng(7);
  const hits: number[] = [];
  // BPM 150 の16分のグリッドに、ところどころ抜けのあるリズム
  const step = 60 / 150 / 4;
  for (let t = 1; t < 28; t += step) if (r() < 0.55) hits.push(t);
  const song = makeSong(hits, 30);
  const d = computeOnsets(song, 44100);

  it('叩いた位置の近くに立ち上がりが見つかる', () => {
    let near = 0;
    for (const h of hits) if (d.onsets.some((o) => Math.abs(o - h) < 0.015)) near++;
    expect(near / hits.length).toBeGreaterThan(0.9);
  });

  it('ノーツが 37ms 早いとき、+37ms ずらせばよいと分かる', () => {
    const notes = hits.map((h) => h - 0.037);
    const e = estimateShift(d, notes)!;
    expect(Math.abs(e.shiftMs - 37)).toBeLessThanOrEqual(4);
    expect(e.confidence).toBe('high');
  });

  it('ノーツが 120ms 遅いとき、−120ms と分かる', () => {
    const e = estimateShift(d, hits.map((h) => h + 0.12))!;
    expect(Math.abs(e.shiftMs + 120)).toBeLessThanOrEqual(4);
  });

  it('ノーツが少なすぎるときは推定しない', () => {
    expect(estimateShift(d, [1, 2, 3])).toBeNull();
  });
});

describe('タップ BPM', () => {
  it('一定の間隔のタップから BPM を出す', () => {
    const times = Array.from({ length: 8 }, (_, i) => 1000 + i * 400);
    expect(bpmFromTaps(times)).toBeCloseTo(150, 5);
    expect(bpmFromTaps([0])).toBeNull();
  });

  it('ゆれがあっても近い値になり、整数に近ければ整数で出す', () => {
    const times = [0, 352, 698, 1055, 1400, 1748, 2104, 2450];
    expect(Math.abs(bpmFromTaps(times)! - 171.4)).toBeLessThan(1);
    expect(roundBpm(171.85)).toBe('172');
    expect(roundBpm(171.5)).toBe('171.5');
  });

  it('2秒以上あくと測り直す', () => {
    const t = new TapTempo();
    t.tap(0);
    t.tap(500);
    expect(t.tap(1000).count).toBe(3);
    expect(t.tap(4000)).toEqual({ bpm: null, count: 1 });
  });
});
