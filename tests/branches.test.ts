/**
 * 分岐（#BRANCHSTART〜#BRANCHEND）の読み取り・作成・削除と、譜面チェックのテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { applyEditsToText } from '../src/core/edit';
import { branchBlocks, makeBranchEdits, removeBranchEdits, BranchEditError } from '../src/core/branches';
import { computeTiming } from '../src/core/timing';
import { checkChart, checkDocument } from '../src/check/chartCheck';

const head = ['TITLE:t', 'BPM:120', 'COURSE:Oni', 'BALLOON:', '#START'];
const mk = (...body: string[]) => [...head, ...body, '#END'].join('\n');

function check(text: string) {
  const p = parseTja(text);
  return checkDocument(p, (si, ci) => computeTiming(p, p.sections[si], ci));
}

describe('分岐の区間を読む', () => {
  it('#N #E #M の小節の数を数える', () => {
    const t = mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '1100,', '#M', '1111,', '#BRANCHEND', '2222,');
    const p = parseTja(t);
    const bl = branchBlocks(p.sections[0].charts[0]);
    expect(bl).toHaveLength(1);
    expect(bl[0].arg).toBe('p,80,90');
    expect(bl[0].measures.map((m) => m.length)).toEqual([1, 2, 1]);
    expect(bl[0].endLine).toBe(14);
  });

  it('#BRANCHEND が無いときは次の #BRANCHSTART で区切る', () => {
    const t = mk('#BRANCHSTART p,80,90', '#N', '1,', '#E', '1,', '#M', '1,', '#BRANCHSTART r,5,10', '#N', '2,', '#E', '2,', '#M', '2,');
    const bl = branchBlocks(parseTja(t).sections[0].charts[0]);
    expect(bl).toHaveLength(2);
    expect(bl.map((b) => b.measures.map((m) => m.length))).toEqual([[1, 1, 1], [1, 1, 1]]);
  });
});

describe('分岐を作る・やめる', () => {
  it('選んだ小節を3つの分岐にコピーする（命令・コメントもそのまま）', () => {
    const t = mk('1111,', '#BPMCHANGE 150', '1010, // メモ', '2020,', '3333,');
    const p = parseTja(t);
    const out = applyEditsToText(t, makeBranchEdits(t.split('\n'), p.sections[0].charts[0], 1, 2, 'p,80,90'));
    const body = ['#BPMCHANGE 150', '1010, // メモ', '2020,'];
    expect(out).toBe(mk('1111,', '#BRANCHSTART p,80,90', '#N', ...body, '#E', ...body, '#M', ...body, '#BRANCHEND', '3333,'));
    // 作った分岐はチェックで何も言われない
    const p2 = parseTja(out);
    const items = checkChart(p2, 0, 0, computeTiming(p2, p2.sections[0], 0)).filter((x) => x.severity !== 'info');
    expect(items).toEqual([]);
    const tm = computeTiming(p2, p2.sections[0], 0);
    expect(tm.hasBranches).toBe(true);
  });

  it('改行が CRLF の文章でも CRLF で入れる', () => {
    const t = mk('1111,', '2222,', '3333,').replace(/\n/g, '\r\n');
    const p = parseTja(t);
    const out = applyEditsToText(t, makeBranchEdits(t.split('\n'), p.sections[0].charts[0], 1, 1, 'p,80,90'));
    expect(out).toBe(mk('1111,', '#BRANCHSTART p,80,90', '#N', '2222,', '#E', '2222,', '#M', '2222,', '#BRANCHEND', '3333,').replace(/\n/g, '\r\n'));
  });

  it('もう分岐になっている小節は、分岐にできない', () => {
    const t = mk('#BRANCHSTART p,80,90', '#N', '1,', '#E', '1,', '#M', '1,', '#BRANCHEND', '2,');
    const p = parseTja(t);
    const c = p.sections[0].charts[0];
    expect(() => makeBranchEdits(t.split('\n'), c, 0, 1, 'p,80,90')).toThrow(BranchEditError);
  });

  it('分岐をやめると、選んだ分岐の中身だけが残る', () => {
    const t = mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '2222,', '#BRANCHEND', '3333,');
    const p = parseTja(t);
    const bl = branchBlocks(p.sections[0].charts[0]);
    expect(applyEditsToText(t, removeBranchEdits(t.split('\n'), bl[0], 2))).toBe(mk('1111,', '1111,', '2222,', '3333,'));
    expect(applyEditsToText(t, removeBranchEdits(t.split('\n'), bl[0], 0))).toBe(mk('1111,', '1000,', '3333,'));
  });
});

describe('譜面チェック', () => {
  const msgs = (text: string) => check(text).map((x) => x.message);

  it('分岐ごとの小節の数のずれ', () => {
    const m = msgs(mk('#BRANCHSTART p,80,90', '#N', '1,', '#E', '1,', '1,', '#M', '1,', '#BRANCHEND'));
    expect(m.some((s) => s.includes('小節の数がそろっていません（普通 1、玄人 2、達人 1）'))).toBe(true);
  });

  it('小節の数は同じでも、長さがずれている', () => {
    const m = msgs(mk('#BRANCHSTART p,80,90', '#N', '1,', '#E', '#MEASURE 3/4', '1,', '#M', '1,', '#BRANCHEND'));
    expect(m.some((s) => s.includes('長さが 500ms ずれています'))).toBe(true);
  });

  it('書かれていない分岐・読めない条件・分岐の外の #E', () => {
    const m = msgs(mk('#E', '1,', '#BRANCHSTART x', '#N', '1,', '#M', '1,', '#BRANCHEND'));
    expect(m.some((s) => s.includes('玄人（#E）が書かれていません'))).toBe(true);
    expect(m.some((s) => s.includes('条件「x」が読めません'))).toBe(true);
    expect(m.some((s) => s.includes('#E が #BRANCHSTART の外にあります'))).toBe(true);
  });

  it('行ごとの文字数の不揃い（48 と 47）', () => {
    const items = check(mk('1'.repeat(48), '0'.repeat(47) + ','));
    const w = items.find((x) => x.message.includes('行ごとの文字数がそろっていません'));
    expect(w?.severity).toBe('warning');
    expect(w?.message).toContain('48・47');
  });

  it('区切りに合わない文字数はメモ、ふつうの文字数は何も言わない', () => {
    const items = check(mk('10000,', '1000100010001000,', '#MEASURE 7/8', '10101010101010,'));
    expect(items.filter((x) => x.message.includes('区切りに合わない')).map((x) => x.line)).toEqual([5]);
    expect(items.find((x) => x.line === 5)?.severity).toBe('info');
  });

  it('連打の終わり忘れ・BALLOON の不足と多すぎ', () => {
    expect(msgs(mk('5000,', '1000,'))).toContain('終わっていない連打が、次のノーツで終わります（8 を書き忘れていませんか）');
    expect(msgs(mk('7008,')).some((s) => s.includes('BALLOON の数が足りません'))).toBe(true);
    const t = mk('7008,').replace('BALLOON:', 'BALLOON:5,6,7');
    expect(msgs(t).some((s) => s.includes('BALLOON の値が 3 個ありますが、風船は 1 個です'))).toBe(true);
  });

  it('きれいな譜面では何も出ない', () => {
    expect(check(mk('1000100010001000,', '2020202020202020,', '7008,').replace('BALLOON:', 'BALLOON:10'))).toEqual([]);
  });
});
