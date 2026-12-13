/**
 * 小節の細かさの変換・くり返し配置・リズム辞書のテスト。
 */
import { describe, expect, it } from 'vitest';
import { parseTja } from '../src/core/parser';
import { applyEditsToText } from '../src/core/edit';
import { MeasureOpError, repeatEdits, resampleEdits } from '../src/core/measureOps';
import { makeBranchEdits, removeBranchEdits, branchBlocks } from '../src/core/branches';
import { computeTiming } from '../src/core/timing';
import { BUILTIN_RHYTHMS, rhythmFromText, rhythmLabel, sanitizeRhythms } from '../src/lanes/rhythms';

const head = ['TITLE:t', 'BPM:120', 'COURSE:Oni', 'BALLOON:', '#START'];
const mk = (...body: string[]) => [...head, ...body, '#END'].join('\n');
const chartOf = (t: string) => parseTja(t).sections[0].charts[0];
const apply = (t: string, edits: ReturnType<typeof resampleEdits>) => applyEditsToText(t, edits);
const noteTimes = (t: string) => {
  const p = parseTja(t);
  return computeTiming(p, p.sections[0], 0)
    .notes.filter((n) => n.ch !== '0')
    .map((n) => [n.ch, Math.round(n.time * 1000) / 1000]);
};

describe('細かさの変換', () => {
  it('2倍にすると各文字の後ろに 0 が入り、時刻は変わらない', () => {
    const t = mk('1020,', '12', '#SCROLL 2', '34,', '1111,');
    const out = apply(t, resampleEdits(t.split('\n'), chartOf(t), [0, 1], 2));
    expect(out).toBe(mk('10002000,', '1020', '#SCROLL 2', '3040,', '1111,'));
    expect(noteTimes(out)).toEqual(noteTimes(t));
  });

  it('半分にすると1つおきの 0 を消す。消えるノーツがあれば変えない', () => {
    const t = mk('10002000,', '1020', '3040,', '1100,');
    const out = apply(t, resampleEdits(t.split('\n'), chartOf(t), [0, 1], 0.5));
    expect(out).toBe(mk('1020,', '12', '34,', '1100,'));
    expect(noteTimes(out)).toEqual(noteTimes(t));
    expect(() => resampleEdits(t.split('\n'), chartOf(t), [2], 0.5)).toThrow(MeasureOpError);
    const odd = mk('101,');
    expect(() => resampleEdits(odd.split('\n'), chartOf(odd), [0], 0.5)).toThrow(/3 文字/);
  });

  it('行をまたいで奇数の文字数でも、小節全体で1つおきに数える', () => {
    const t = mk('100', '020,');
    const out = apply(t, resampleEdits(t.split('\n'), chartOf(t), [0], 0.5));
    expect(out).toBe(mk('10', '2,'));
  });
});

describe('くり返し配置', () => {
  it('小節を命令・コメントごと後ろに写す（すぐ上のコメント行も）', () => {
    const t = mk('1111,', '// サビ', '#GOGOSTART', '1010, // メモ', '2020,', '3333,');
    const out = applyEditsToText(t, repeatEdits(t.split('\n'), chartOf(t), 1, 2, 2));
    expect(out).toBe(
      mk('1111,', '// サビ', '#GOGOSTART', '1010, // メモ', '2020,', '// サビ', '#GOGOSTART', '1010, // メモ', '2020,', '// サビ', '#GOGOSTART', '1010, // メモ', '2020,', '3333,'),
    );
  });

  it('分岐の中だけをくり返すときは、#N などを写さない', () => {
    const t = mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND', '2222,');
    const c = chartOf(t);
    // 小節 1 は #N の中の 1000
    const out = applyEditsToText(t, repeatEdits(t.split('\n'), c, 1, 1, 1));
    expect(out).toBe(mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND', '2222,'));
    // 分岐の後の小節は #BRANCHEND を写さない
    const out2 = applyEditsToText(t, repeatEdits(t.split('\n'), c, 4, 4, 1));
    expect(out2).toBe(mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND', '2222,', '2222,'));
  });

  it('分岐をまるごと含むときは、分岐ごと写す（#BRANCHEND も）', () => {
    const t = mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND', '2222,');
    const out = applyEditsToText(t, repeatEdits(t.split('\n'), chartOf(t), 1, 3, 1));
    const block = ['#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND'];
    expect(out).toBe(mk('1111,', ...block, ...block, '2222,'));
    expect(branchBlocks(chartOf(out))).toHaveLength(2);
  });

  it('分岐の途中で切れる範囲や、境目をまたぐ範囲はくり返さない', () => {
    const t = mk('1111,', '#BRANCHSTART p,80,90', '#N', '1000,', '#E', '1100,', '#M', '1111,', '#BRANCHEND', '2222,');
    const c = chartOf(t);
    expect(() => repeatEdits(t.split('\n'), c, 0, 1, 1)).toThrow(/途中/);
    expect(() => repeatEdits(t.split('\n'), c, 1, 2, 1)).toThrow(/境目/);
    expect(() => repeatEdits(t.split('\n'), c, 3, 4, 1)).toThrow(/途中/);
    expect(() => repeatEdits(t.split('\n'), c, 0, 0, 0)).toThrow(/回数/);
  });

  it('1行に2小節あるところはくり返さない', () => {
    const t = mk('1111,2222,', '3333,');
    expect(() => repeatEdits(t.split('\n'), chartOf(t), 0, 0, 1)).toThrow(/テキスト欄/);
  });
});

describe('分岐の後の小節', () => {
  it('分岐のすぐ後の小節も分岐にできる（#BRANCHEND の後ろに作る）', () => {
    const t = mk('#BRANCHSTART p,80,90', '#N', '1,', '#E', '1,', '#M', '1,', '#BRANCHEND', '2222,');
    const c = chartOf(t);
    const out = applyEditsToText(t, makeBranchEdits(t.split('\n'), c, 3, 3, 'p,80,90'));
    expect(branchBlocks(chartOf(out))).toHaveLength(2);
    expect(out).toContain('#BRANCHEND\n#BRANCHSTART p,80,90\n#N\n2222,\n#E\n2222,\n#M\n2222,\n#BRANCHEND');
    // 分岐をやめても、後ろの小節は残る
    const back = applyEditsToText(out, removeBranchEdits(out.split('\n'), branchBlocks(chartOf(out))[1], 2));
    expect(back).toBe(t);
  });
});

describe('リズム辞書', () => {
  it('文字の並びからリズムを作る', () => {
    expect(rhythmFromText('1201', 16)).toEqual([
      { w: { n: 0, d: 1 }, ch: '1' },
      { w: { n: 1, d: 16 }, ch: '2' },
      { w: { n: 3, d: 16 }, ch: '1' },
    ]);
    expect(rhythmLabel(rhythmFromText('1234', 16))).toBe('ドカドンカッ');
    expect(BUILTIN_RHYTHMS.length).toBeGreaterThan(5);
  });

  it('保存された形のおかしいリズムは捨てる', () => {
    const v = sanitizeRhythms([{ name: 'a', items: [{ w: { n: 1, d: 8 }, ch: '1' }, { w: { n: 1, d: 0 }, ch: '2' }] }, { name: 3 }, null]);
    expect(v).toEqual([{ name: 'a', items: [{ w: { n: 1, d: 8 }, ch: '1', balloon: undefined }] }]);
    expect(sanitizeRhythms('x')).toEqual([]);
  });
});
