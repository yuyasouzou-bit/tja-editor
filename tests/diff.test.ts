/**
 * 2つの版の比べっこ（行の差分）のテスト。
 */
import { describe, expect, it } from 'vitest';
import { diffHunks, diffLines, locateLine, revertChange } from '../src/core/diff';
import { parseTja } from '../src/core/parser';

function lcs(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  return dp[0][0];
}

describe('行の差分', () => {
  it('ランダムな2つの並びで、元に戻せて、いちばん少ない変更になる', () => {
    let s = 3;
    const r = () => ((s = (s * 1103515245 + 12345) >>> 0) % 1000) / 1000;
    for (let t = 0; t < 400; t++) {
      const pick = () => Array.from({ length: Math.floor(r() * 12) }, () => 'abcd'[Math.floor(r() * 4)]);
      const a = pick();
      const b = r() < 0.3 ? a.slice() : pick();
      const ops = diffLines(a, b);
      // a の行は 'same' と 'del' に順に1回ずつ、b の行は 'same' と 'add' に順に1回ずつ出る
      expect(ops.filter((o) => o.kind !== 'add').map((o) => a[o.a])).toEqual(a);
      expect(ops.filter((o) => o.kind !== 'del').map((o) => b[o.b])).toEqual(b);
      for (const o of ops) if (o.kind === 'same') expect(a[o.a]).toBe(b[o.b]);
      expect(ops.filter((o) => o.kind === 'same').length).toBe(lcs(a, b));
    }
  });

  it('変わった所を前後2行つきでまとめる', () => {
    const a = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
    const b = ['1', '2', '3', 'x', '5', '6', '7', '8', '9', '10', '11', '12', '13'];
    const h = diffHunks(a, b);
    expect(h.length).toBe(2);
    expect(h[0].lines.map((l) => `${l.kind[0]}${l.text}`)).toEqual(['s2', 's3', 'd4', 'ax', 's5', 's6']);
    expect([h[0].aStart, h[0].aEnd, h[0].bStart, h[0].bEnd]).toEqual([3, 4, 3, 4]);
    expect(h[1].lines.map((l) => `${l.kind[0]}${l.text}`)).toEqual(['s11', 's12', 'a13']);
  });

  it('近い変更は1つにまとめる', () => {
    const a = ['1', '2', '3', '4', '5', '6'];
    const b = ['1', 'x', '3', '4', 'y', '6'];
    expect(diffHunks(a, b).length).toBe(1);
  });

  it('同じなら空', () => {
    expect(diffHunks(['a', 'b'], ['a', 'b'])).toEqual([]);
  });
});

describe('行の場所', () => {
  const text = [
    'TITLE:x', //0
    'BPM:120', //1
    'COURSE:Oni', //2
    '#START', //3
    '1111,', //4
    '#BRANCHSTART p,80,90', //5
    '#N', //6
    '1000,', //7
    '#E', //8
    '1100,', //9
    '#M', //10
    '1110,', //11
    '#BRANCHEND', //12
    '2222,', //13
    '#END', //14
    'COURSE:Hard', //15
    '#START', //16
    '1,', //17
    '#END', //18
  ].join('\n');
  const p = parseTja(text);
  it('コース・小節・分岐が分かる', () => {
    expect(locateLine(p, 0).section).toBe(-1);
    expect(locateLine(p, 4)).toEqual({ section: 0, chart: 0, measure: 1, branch: -1 });
    expect(locateLine(p, 7)).toMatchObject({ section: 0, branch: 0 });
    expect(locateLine(p, 11)).toMatchObject({ section: 0, branch: 2 });
    expect(locateLine(p, 13)).toMatchObject({ section: 0, branch: -1 });
    expect(locateLine(p, 17)).toMatchObject({ section: 1, measure: 1 });
  });
});

describe('大きなファイル', () => {
  it('5000行で少し変えても速く、全部違っても止まらない', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `${i % 7}${i}`);
    const b = a.slice();
    b[100] = 'x';
    b.splice(3000, 2);
    const t0 = performance.now();
    expect(diffHunks(a, b).length).toBe(2);
    const c = Array.from({ length: 5000 }, (_, i) => `z${i}`);
    const ops = diffLines(a, c);
    expect(ops.filter((o) => o.kind === 'del').length).toBe(5000);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe('その所だけ戻す', () => {
  it('ランダムな版で、どのまとまりを戻しても、その所だけ元に戻る', () => {
    let s = 11;
    const r = () => ((s = (s * 1103515245 + 12345) >>> 0) % 1000) / 1000;
    for (let t = 0; t < 300; t++) {
      const pick = () => Array.from({ length: Math.floor(r() * 10) }, () => 'abcde'[Math.floor(r() * 5)]);
      const a = pick();
      const b = pick();
      // 譜面の文章は必ず1行以上（空でも空行が1つ）
      if (b.length === 0) b.push('');
      const hunks = diffHunks(a, b, 0);
      for (const h of hunks) {
        const text = b.join('\n');
        const c = revertChange(text, a, h);
        const out = text.slice(0, c.from) + c.insert + text.slice(c.to);
        const want = [...b.slice(0, h.bStart), ...a.slice(h.aStart, h.aEnd), ...b.slice(h.bEnd)];
        // 空の譜面は行が1つ（空行）と同じなので、そろえて比べる
        expect(out.split('\n')).toEqual(want.length === 0 ? [''] : want);
      }
    }
  });
});
