import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTja } from '../src/core/parser';
import { beatAt, computeTiming, countCombo, ScrollMode, type CompatMode } from '../src/core/timing';
import { NoteKind } from '../src/core/notes';
import { SourceFile } from '../src/core/sourcefile';

function timing(body: string, header = 'BPM:120', compat: CompatMode = 'oos') {
  const p = parseTja(`${header}\nCOURSE:Oni\n#START\n${body}\n#END`);
  return computeTiming(p, p.sections[0], 0, { compat });
}
const times = (t: ReturnType<typeof timing>) => t.notes.map((n) => +n.time.toFixed(6));

describe('基本の時刻', () => {
  it('BPM120・4/4・4分音符', () => {
    const t = timing('1111,\n1,');
    expect(times(t)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(t.notes.map((n) => n.beatRe)).toEqual([0, 4, 8, 12, 16]);
    expect(t.measures.map((m) => m.startTime)).toEqual([0, 2000]);
  });
  it('空の小節（,）も1小節分進む', () => {
    expect(times(timing(',\n,\n1,'))).toEqual([4000]);
  });
  it('#MEASURE 3/4', () => {
    expect(times(timing('#MEASURE 3/4\n111,\n1,'))).toEqual([0, 500, 1000, 1500]);
  });
  it('#MEASURE 7/8（小節の長さが変わる）', () => {
    const t = timing('#MEASURE 7/8\n1000000,\n1,');
    expect(t.notes[1].time).toBeCloseTo(1750, 6);
  });
  it('小節の途中の #BPMCHANGE', () => {
    expect(times(timing('11\n#BPMCHANGE 240\n11,\n1,'))).toEqual([0, 500, 1000, 1250, 1500]);
  });
  it('小節の途中の #MEASURE（OpenTaikoは残りの文字の長さが変わる）', () => {
    // 4文字のうち2文字目のあとで 2/4 に → 残り2文字は 1/4 小節×(2/4)
    const t = timing('11\n#MEASURE 2/4\n11,\n1,');
    expect(times(t)).toEqual([0, 500, 1000, 1250, 1500]);
  });
  it('OFFSET はms単位に切り捨て', () => {
    expect(timing('1,', 'BPM:120\nOFFSET:-1.2345').offsetMs).toBe(-1234);
  });
  it('BPM: はファイルの最後のものが使われる（OpenTaikoの読み方）', () => {
    const p = parseTja('BPM:100\nCOURSE:Oni\nBPM:200\n#START\n11,\n#END');
    expect(computeTiming(p, p.sections[0], 0).notes[1].time).toBeCloseTo(600, 6);
  });
});

describe('#DELAY', () => {
  it('OpenTaiko既定: 時刻が進み、見た目の拍も進む（HBSCROLLでもノーツは流れ続ける）', () => {
    const t = timing('1,\n#DELAY 1\n1,', 'BPM:120', 'oos');
    expect(times(t)).toEqual([0, 3000]);
    expect(t.notes[1].beatRe).toBeCloseTo(16 + 8, 9); // 1秒 = BPM120 で 8分×... 16分8個
  });
  it('次郎互換: 時刻は進むが、見た目の拍は止まる', () => {
    const t = timing('1,\n#DELAY 1\n1,', 'BPM:120', 'jiro1');
    expect(times(t)).toEqual([0, 3000]);
    expect(t.notes[1].beatRe).toBeCloseTo(16, 9);
    // 停止中は拍が進まない
    const pts = t.bpmPoints[0];
    const stop = pts.find((p) => p.delayStop)!;
    expect(stop).toBeTruthy();
    expect(beatAt(pts, stop.time + 500, 'jiro1').re).toBeCloseTo(stop.beatRe, 9);
  });
  it('負の #DELAY で時刻が戻る', () => {
    const t = timing('1,\n#DELAY -0.5\n1,');
    expect(times(t)).toEqual([0, 1500]);
  });
  it('COMPAT: ヘッダーがあればそれに従う', () => {
    const t = timing('1,\n#DELAY 1\n1,', 'BPM:120\nCOMPAT:jiro1', 'oos');
    expect(t.compat).toBe('jiro1');
  });
});

describe('スクロール', () => {
  it('#SCROLL と #HBSCROLL', () => {
    const t = timing('#HBSCROLL\n#SCROLL 2\n1,\n#SCROLL 1+0.5i\n1,');
    expect(t.notes[0]).toMatchObject({ mode: ScrollMode.HB, scrollRe: 2, scrollIm: 0 });
    expect(t.notes[1]).toMatchObject({ scrollRe: 1, scrollIm: 0.5 });
  });
  it('#START の前の #HBSCROLL も効く', () => {
    const p = parseTja('BPM:120\nCOURSE:Oni\n#HBSCROLL\n#START\n1,\n#END');
    expect(computeTiming(p, p.sections[0], 0).notes[0].mode).toBe(ScrollMode.HB);
  });
  it('再生中の拍（BPM変化をまたぐ）', () => {
    const t = timing('1,\n#BPMCHANGE 60\n1,');
    const pts = t.bpmPoints[0];
    expect(beatAt(pts, 1000, 'oos').re).toBeCloseTo(8, 9);
    expect(beatAt(pts, 2000 + 1000, 'oos').re).toBeCloseTo(16 + 4, 9);
  });
});

describe('連打・風船', () => {
  it('連打の頭と終わりがつながる', () => {
    const t = timing('5008,');
    expect(t.notes.map((n) => n.kind)).toEqual([NoteKind.Roll, NoteKind.RollEnd]);
    expect(t.notes[0].endIdx).toBe(1);
    expect(t.notes[1].time).toBe(1500);
  });
  it('BALLOON の打数が順に割り当てられ、足りなければ警告', () => {
    const p = parseTja('BPM:120\nCOURSE:Oni\nBALLOON:10,20\n#START\n7008,\n7008,\n7008,\n#END');
    const t = computeTiming(p, p.sections[0], 0);
    expect(t.notes.filter((n) => n.kind === NoteKind.Balloon).map((n) => n.balloon)).toEqual([10, 20, 5]);
    expect(t.diagnostics.some((d) => d.message.includes('BALLOON'))).toBe(true);
  });
  it('連打中の連打の頭（9009 の2つ目の9）は空白', () => {
    const t = timing('9009,\n8,');
    expect(t.notes.filter((n) => n.kind === NoteKind.Kusudama)).toHaveLength(1);
  });
  it('終端のない連打は次のノーツで終わる（警告つき）', () => {
    const t = timing('5001,');
    expect(t.notes.map((n) => n.kind)).toEqual([NoteKind.Roll, NoteKind.RollEnd, NoteKind.Don]);
    expect(t.diagnostics.length).toBeGreaterThan(0);
  });
});

describe('分岐', () => {
  const body = `1111,
#BRANCHSTART p,80,90
#N
1,
#E
11,
#M
1111,
#BRANCHEND
2,`;
  const t = timing(body);
  it('分岐ごとのノーツ数', () => {
    expect(countCombo(t.notes, 1).combo).toBe(4 + 1 + 1);
    expect(countCombo(t.notes, 2).combo).toBe(4 + 2 + 1);
    expect(countCombo(t.notes, 4).combo).toBe(4 + 4 + 1);
  });
  it('分岐していない部分は1つにまとまる', () => {
    expect(t.notes.filter((n) => n.branches === 7)).toHaveLength(5);
  });
  it('分岐後の小節の時刻は揃う', () => {
    expect(t.notes[t.notes.length - 1].time).toBe(4000);
  });
});

describe('ゴーゴー・小節線', () => {
  it('ゴーゴー中のノーツ', () => {
    const t = timing('1,\n#GOGOSTART\n1,\n#GOGOEND\n1,');
    expect(t.notes.map((n) => n.gogo)).toEqual([false, true, false]);
  });
  it('#BARLINEOFF', () => {
    const t = timing('1,\n#BARLINEOFF\n1,\n#BARLINEON\n1,');
    expect(t.barlines.map((b) => b.visible)).toEqual([true, false, true]);
  });
});

const fixture = join(__dirname, '..', 'local-fixtures', 'senbonzakura.sjis.tja');
// 手元にないとき（GitHub の自動テストなど）は飛ばす。ファイルは、あるときだけ読む
const hasFixture = existsSync(fixture);
describe.skipIf(!hasFixture)('千本桜（手元の譜面）', () => {
  const f = hasFixture ? SourceFile.fromBytes(new Uint8Array(readFileSync(fixture))) : SourceFile.empty();
  const p = parseTja(f.text);
  const expected: Record<number, { combo: number; don: number; ka: number }> = {
    4: { combo: 1000, don: 551, ka: 449 },
    3: { combo: 831, don: 474, ka: 357 },
    2: { combo: 576, don: 422, ka: 154 },
    1: { combo: 400, don: 302, ka: 98 },
    0: { combo: 224, don: 153, ka: 71 },
  };
  it('5コースある', () => expect(p.sections.map((s) => s.difficulty)).toEqual([4, 3, 2, 1, 0]));
  for (const s of p.sections) {
    it(`コース${s.difficulty}: コンボ数・小節数・長さ`, () => {
      const t = computeTiming(p, s, 0);
      expect(countCombo(t.notes)).toEqual(expected[s.difficulty]);
      expect(s.charts[0].measures).toHaveLength(116);
      expect(t.endTime).toBeCloseTo(116 * 4 * (60000 / 154), 3);
      expect(t.offsetMs).toBe(-1000);
      expect(t.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    });
  }
});
