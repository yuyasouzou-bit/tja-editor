/**
 * 重さの確認：1コース5万ノーツ以上・192分の譜面でも、読み込みと時刻計算が十分速いこと。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { computeTiming } from '../src/core/timing';
import { SourceFile } from '../src/core/sourcefile';
import { makeHugeChart } from './helpers/huge';

describe('重さ', () => {
  it('5万ノーツ・192分の譜面を読み込んで時刻計算できる', () => {
    const text = makeHugeChart();
    const t0 = performance.now();
    const p = parseTja(text);
    const t1 = performance.now();
    const t = computeTiming(p, p.sections[0], 0);
    const t2 = performance.now();
    expect(t.notes.length).toBeGreaterThanOrEqual(50000);
    // 遅いマシンでも落ちないよう、ゆるい上限にする（目安: どちらも数十ミリ秒）
    expect(t1 - t0).toBeLessThan(2000);
    expect(t2 - t1).toBeLessThan(3000);
    console.log(`parse ${(t1 - t0).toFixed(1)}ms, timing ${(t2 - t1).toFixed(1)}ms, notes ${t.notes.length}`);
  });

  it('5万ノーツの譜面でも、1行だけ変えた保存が速く、ほかの行は1バイトも変わらない', () => {
    const text = makeHugeChart();
    const enc = new TextEncoder();
    const src = SourceFile.fromBytes(enc.encode(text), { encoding: 'utf-8' });
    const lines = src.text.split('\n');
    lines[100] = lines[100].replace('1', '2');
    const t0 = performance.now();
    const r = src.serialize(lines.join('\n'));
    const t1 = performance.now();
    expect(r.changedLines).toBe(1);
    expect(t1 - t0).toBeLessThan(2000);
    console.log(`serialize ${(t1 - t0).toFixed(1)}ms`);
  });
});
