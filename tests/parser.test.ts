import { describe, expect, it } from 'vitest';
import { lexLine } from '../src/core/lexer';
import { parseTja, courseValueToDifficulty } from '../src/core/parser';
import { parseComplex, parseReal, parseScrollArg } from '../src/core/numbers';

describe('行の分類（OpenTaikoと同じ読み方）', () => {
  it('ヘッダー', () => {
    expect(lexLine('TITLE:千本桜')).toMatchObject({ kind: 'header', key: 'TITLE', value: '千本桜' });
    expect(lexLine(' BPM : 154 ')).toMatchObject({ kind: 'header', key: 'BPM', value: '154' });
  });
  it('命令と引数', () => {
    expect(lexLine('#BPMCHANGE 200')).toMatchObject({ kind: 'command', name: '#BPMCHANGE', arg: '200' });
    expect(lexLine('#BPMCHANGE200')).toMatchObject({ kind: 'command', name: '#BPMCHANGE', arg: '200' });
    expect(lexLine('#START P1')).toMatchObject({ kind: 'command', name: '#START', arg: 'P1' });
    expect(lexLine('#SCROLL 1.5,')).toMatchObject({ kind: 'command', name: '#SCROLL', arg: '1.5' });
    expect(lexLine('#LYRIC こんにちは 世界')).toMatchObject({ kind: 'command', name: '#LYRIC', argFull: 'こんにちは 世界' });
    expect(lexLine('#N')).toMatchObject({ kind: 'command', name: '#N', arg: '' });
  });
  it('コメント（行全体・行末）', () => {
    expect(lexLine('// メモ')).toMatchObject({ kind: 'comment', commentStart: 0 });
    expect(lexLine('1010,//36')).toMatchObject({ kind: 'notes', commentStart: 5, codeStart: 0, codeEnd: 5 });
    expect(lexLine('#GOGOSTART // サビ')).toMatchObject({ kind: 'command', name: '#GOGOSTART', arg: '' });
  });
  it('空行・読めない命令', () => {
    expect(lexLine('')).toMatchObject({ kind: 'blank' });
    expect(lexLine('   \t')).toMatchObject({ kind: 'blank' });
    expect(lexLine('#bpmchange 1')).toMatchObject({ kind: 'badcommand' });
  });
  it('ノーツ行（先頭が数字、または : を含まない）', () => {
    expect(lexLine('1000200010002000,')).toMatchObject({ kind: 'notes' });
    expect(lexLine('A0B0,')).toMatchObject({ kind: 'notes' });
    expect(lexLine(',')).toMatchObject({ kind: 'notes' });
  });
});

describe('数値の読み方', () => {
  it('実数', () => {
    expect(parseReal('1.5')).toBe(1.5);
    expect(parseReal(' -2 ')).toBe(-2);
    expect(parseReal('1e2')).toBe(100);
    expect(parseReal('inf')).toBe(Infinity);
    expect(parseReal('abc')).toBeNaN();
    expect(parseReal('120abc')).toBeNaN();
  });
  it('複素数スクロール', () => {
    expect(parseComplex('1+2i')).toEqual({ re: 1, im: 2 });
    expect(parseComplex('2i')).toEqual({ re: 0, im: 2 });
    expect(parseComplex('-i')).toEqual({ re: 0, im: -1 });
    expect(parseComplex('1.5-0.5i')).toEqual({ re: 1.5, im: -0.5 });
    expect(parseScrollArg('2')).toEqual({ re: 2, im: 0 });
  });
});

describe('コース名', () => {
  it.each([
    ['Easy', 0],
    ['normal', 1],
    ['HARD', 2],
    ['Oni', 3],
    ['Edit', 4],
    ['4', 4],
    ['Tower', 5],
    ['Dan', 6],
    ['???', 3],
  ])('%s → %i', (v, d) => expect(courseValueToDifficulty(v)).toBe(d));
});

const sample = `// 自分用メモ
TITLE:テスト曲
BPM:120
OFFSET:-1.5

COURSE:Oni
LEVEL:10
BALLOON:10,20

#START
#HBSCROLL
1010,
// サビ前
#BPMCHANGE 240
1111
2222,

#GOGOSTART
500000000000000000000000000008000000000000000000,
#END

COURSE:Edit
#START
3,
#END`;

describe('構造の解析', () => {
  const p = parseTja(sample);
  it('グローバルヘッダーとコース', () => {
    expect(p.globalHeaders.map((h) => h.key)).toEqual(['TITLE', 'BPM', 'OFFSET']);
    expect(p.sections.map((s) => s.difficulty)).toEqual([3, 4]);
    expect(p.sections[0].headers.map((h) => h.key)).toEqual(['COURSE', 'LEVEL', 'BALLOON']);
  });
  it('小節と行の対応（コメントや命令の行も小節に含まれる）', () => {
    const c = p.sections[0].charts[0];
    expect(c.measures).toHaveLength(3);
    const [m0, m1, m2] = c.measures;
    expect(m0).toMatchObject({ divs: 4, firstLine: 10, lastLine: 11, commaLine: 11 });
    expect(m1).toMatchObject({ divs: 8, firstLine: 13, lastLine: 15, commaLine: 15 });
    expect(m2).toMatchObject({ divs: 48, commaLine: 18 });
    expect(c.startLine).toBe(9);
    expect(c.endLine).toBe(19);
  });
  it('全ての行がそのまま残っている', () => {
    expect(p.lines.join('\n')).toBe(sample);
  });
  it('#END がないと知らせる', () => {
    const q = parseTja('#START\n1111,');
    expect(q.diagnostics.some((d) => d.message.includes('#END'))).toBe(true);
  });
  it('カンマの後ろの文字は無視され、警告が出る', () => {
    const q = parseTja('#START\n1010,2020,\n#END');
    expect(q.sections[0].charts[0].measures).toHaveLength(1);
    expect(q.sections[0].charts[0].measures[0].divs).toBe(8); // OpenTaikoの数え方
    expect(q.diagnostics.some((d) => d.message.includes('カンマの後ろ'))).toBe(true);
  });
  it('96文字（48文字×2行）の小節', () => {
    const l = '100000'.repeat(8);
    const q = parseTja(`#START\n${l}\n${l},\n#END`);
    expect(q.sections[0].charts[0].measures[0]).toMatchObject({ divs: 96, firstLine: 1, lastLine: 2 });
  });
});
