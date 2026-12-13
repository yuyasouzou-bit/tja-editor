/**
 * レーンの編集 → 小節の書き換え のテスト。
 * 「触っていない部分は1文字も変わらない」「コメントが残る」を確かめる。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { applyEditsToText, deleteCommandLine, editBalloonHeader, editCommandArg, editMeasure, readMeasureChars, EditError } from '../src/core/edit';
import { frac, toFrac } from '../src/core/frac';

const head = ['TITLE:t', 'BPM:120', 'COURSE:Oni', 'BALLOON:10,20', '#START'];
const mk = (...body: string[]) => [...head, ...body, '#END'].join('\n');

function run(text: string, mi: number, req: Parameters<typeof editMeasure>[3], width: 'min' | 'fixed96' = 'min') {
  const p = parseTja(text);
  const lines = text.split('\n');
  return applyEditsToText(text, editMeasure(lines, p.sections[0].charts[0], mi, req, { width }));
}

describe('分数', () => {
  it('約分と近い分数', () => {
    expect(frac(6, 16)).toEqual({ n: 3, d: 8 });
    expect(toFrac(0.375)).toEqual({ n: 3, d: 8 });
    expect(toFrac(1 / 3)).toEqual({ n: 1, d: 3 });
    expect(toFrac(5 / 192)).toEqual({ n: 5, d: 192 });
  });
});

describe('小節の書き換え', () => {
  it('置ける細かさなら、その文字だけ変わる（ほかの行・コメントはそのまま）', () => {
    const t = mk('// 前のメモ', '1000 1000, // 行末メモ', '2222,');
    const out = run(t, 0, { notes: [{ pos: frac(1, 8), ch: '2' }], commands: [] });
    expect(out).toBe(mk('// 前のメモ', '1200 1000, // 行末メモ', '2222,'));
  });

  it('48×2行の小節も、改行の位置を変えずに書き換える', () => {
    const a = '1'.padEnd(48, '0');
    const b = '0'.repeat(48);
    const t = mk(a, b + ',');
    const out = run(t, 0, { notes: [{ pos: frac(1, 2), ch: '4' }, { pos: frac(0, 1), ch: '0' }], commands: [] });
    expect(out).toBe(mk('0'.repeat(48), '4'.padEnd(48, '0') + ','));
  });

  it('入りきらないときは最小限に増やす（16 → 48）', () => {
    const t = mk('1000100010001000,');
    const out = run(t, 0, { notes: [{ pos: frac(1, 24), ch: '2' }], commands: [] }, 'min');
    const chars = parseTja(out).sections[0].charts[0].measures[0].divs;
    expect(chars).toBe(48);
    const p = parseTja(out);
    const c = readMeasureChars(out.split('\n'), p.sections[0].charts[0], 0);
    expect(c[0]).toBe('1');
    expect(c[2]).toBe('2');
    expect(c[12]).toBe('1');
    expect(c[24]).toBe('1');
  });

  it('96固定の設定では、1行の小節を増やすと 48×2行になる', () => {
    const t = mk('1000100010001000, // メモ');
    const out = run(t, 0, { notes: [{ pos: frac(1, 24), ch: '2' }], commands: [] }, 'fixed96');
    const lines = out.split('\n');
    const i = lines.findIndex((l) => l.startsWith('1'));
    expect(lines[i]).toHaveLength(48);
    expect(lines[i + 1]).toBe('1' + '0'.repeat(23) + '1' + '0'.repeat(23) + ', // メモ');
    expect(parseTja(out).sections[0].charts[0].measures[0].divs).toBe(96);
  });

  it('空の小節 "," にノーツを置く', () => {
    const t = mk('1111,', ',', '2222,');
    expect(run(t, 1, { notes: [{ pos: frac(1, 4), ch: '1' }], commands: [] }, 'min')).toBe(mk('1111,', '0100,', '2222,'));
    const o96 = run(t, 1, { notes: [{ pos: frac(1, 4), ch: '1' }], commands: [] }, 'fixed96');
    expect(o96).toBe(mk('1111,', '0'.repeat(24) + '1' + '0'.repeat(23), '0'.repeat(48) + ',', '2222,'));
  });

  it('命令を小節の途中に入れると、行を分けて入れる', () => {
    const t = mk('1111, // メモ');
    expect(run(t, 0, { notes: [], commands: [{ pos: frac(1, 2), text: '#BPMCHANGE 200' }] })).toBe(mk('11', '#BPMCHANGE 200', '11, // メモ'));
  });

  it('命令を小節の頭に入れると、ノーツ行の上に入る', () => {
    const t = mk('#SCROLL 2', '1111,');
    expect(run(t, 0, { notes: [], commands: [{ pos: frac(0, 1), text: '#GOGOSTART' }] })).toBe(mk('#SCROLL 2', '#GOGOSTART', '1111,'));
  });

  it('命令が置けない細かさなら、文字数を増やしてから入れる', () => {
    const t = mk('1111,');
    expect(run(t, 0, { notes: [], commands: [{ pos: frac(1, 8), text: '#SCROLL 2' }] })).toBe(mk('1', '#SCROLL 2', '0101010,'));
  });

  it('空の小節の頭に命令を入れる', () => {
    const t = mk(',');
    expect(run(t, 0, { notes: [], commands: [{ pos: frac(0, 1), text: '#DELAY 1' }] })).toBe(mk('#DELAY 1', ','));
  });

  it('カンマの後ろに文字がある小節は書き換えない', () => {
    const t = mk('1111,2222');
    expect(() => run(t, 0, { notes: [{ pos: frac(0, 1), ch: '2' }], commands: [] })).toThrow(EditError);
  });
});

describe('命令の値・削除', () => {
  it('引数を変えてもコメントは残る', () => {
    const t = mk('#BPMCHANGE 150 // サビ', '1111,');
    const lines = t.split('\n');
    expect(applyEditsToText(t, [editCommandArg(lines, 5, '180')])).toBe(mk('#BPMCHANGE 180 // サビ', '1111,'));
  });
  it('命令を消す：コメントがあればコメントだけ残す', () => {
    const t = mk('#SCROLL 2 // ここ', '#GOGOSTART', '1111,');
    const lines = t.split('\n');
    expect(applyEditsToText(t, [deleteCommandLine(lines, 5)])).toBe(mk('// ここ', '#GOGOSTART', '1111,'));
    expect(applyEditsToText(t, [deleteCommandLine(lines, 6)])).toBe(mk('#SCROLL 2 // ここ', '1111,'));
  });
});

describe('BALLOON の連動', () => {
  const t = mk('7008,');
  const p = parseTja(t);
  const lines = t.split('\n');
  const sec = p.sections[0];
  it('間に入れる・消す・変える', () => {
    expect(applyEditsToText(t, [editBalloonHeader(lines, sec, 'BALLOON', { insertAt: 1, value: 5 })!])).toContain('BALLOON:10,5,20');
    expect(applyEditsToText(t, [editBalloonHeader(lines, sec, 'BALLOON', { removeAt: 0 })!])).toContain('BALLOON:20\n');
    expect(applyEditsToText(t, [editBalloonHeader(lines, sec, 'BALLOON', { setAt: 3, value: 7 })!])).toContain('BALLOON:10,20,5,7');
  });
  it('BALLOON が無ければ COURSE の下に作る', () => {
    const t2 = ['COURSE:Oni', '#START', '7008,', '#END'].join('\n');
    const p2 = parseTja(t2);
    const out = applyEditsToText(t2, [editBalloonHeader(t2.split('\n'), p2.sections[0], 'BALLOON', { insertAt: 0, value: 12 })!]);
    expect(out).toBe(['COURSE:Oni', 'BALLOON:12', '#START', '7008,', '#END'].join('\n'));
  });
});

describe('ヘッダーの値', () => {
  it('OFFSET を 0.01 秒ずつずらす（桁数は保つ）', async () => {
    const { shiftOffsetValue, editHeaderValue } = await import('../src/core/edit');
    expect(shiftOffsetValue('-1', 0.01)).toBe('-0.99');
    expect(shiftOffsetValue('-1.234', -0.01)).toBe('-1.244');
    expect(shiftOffsetValue('0.01', -0.01)).toBe('0.00');
    expect(shiftOffsetValue('', 0.1)).toBe('0.10');
    const t = ['OFFSET: -1.5 // メモ', '#START'].join('\n');
    const p = parseTja(t);
    expect(applyEditsToText(t, [editHeaderValue(t.split('\n'), p.allHeaders[0], '-1.49')])).toBe('OFFSET: -1.49 // メモ\n#START');
  });
});
