/**
 * Songs 一覧のための情報の読み取りのテスト。
 */
import { describe, expect, it } from 'vitest';
import { coursesLabel, foldForSearch, genreFromDef, readSongInfo } from '../src/songs/songIndex';

describe('曲の情報', () => {
  it('曲名・サブタイトル・コースとレベルを読む', () => {
    const text = [
      'TITLE:千本桜 // コメント',
      'SUBTITLE:--黒うさP',
      'BPM:154',
      'COURSE:Oni',
      'LEVEL:9',
      '#START',
      'TITLE:ここは読まない',
      '#END',
      'COURSE:Edit',
      'LEVEL:10',
      '#START P1',
      '#END',
      '#START P2',
      '#END',
      'COURSE:1',
      'LEVEL:4',
      '#START',
      '#END',
    ].join('\r\n');
    const s = readSongInfo(text);
    expect(s.title).toBe('千本桜');
    expect(s.subtitle).toBe('黒うさP');
    expect(s.courses).toEqual([
      { difficulty: 1, level: 4 },
      { difficulty: 3, level: 9 },
      { difficulty: 4, level: 10 },
    ]);
    expect(coursesLabel(s.courses)).toBe('ふ4 鬼9 裏10');
  });

  it('COURSE: が無ければおに', () => {
    expect(readSongInfo('TITLE:a\nLEVEL:7\n#START\n#END').courses).toEqual([{ difficulty: 3, level: 7 }]);
  });

  it('ジャンルの定義ファイルを読む', () => {
    expect(genreFromDef('#TITLE:x\n#GENRE:ボーカロイド\n')).toBe('ボーカロイド');
    expect(genreFromDef('[Genre]\r\nGenreName=ナムコオリジナル\r\n')).toBe('ナムコオリジナル');
    expect(genreFromDef('nothing')).toBeNull();
  });

  it('探すときは ひらがな／カタカナ・全角／半角を区別しない', () => {
    expect(foldForSearch('センボンザクラ')).toBe(foldForSearch('せんぼんざくら'));
    expect(foldForSearch('ＡＢＣ 1')).toBe('abc1');
  });
});
