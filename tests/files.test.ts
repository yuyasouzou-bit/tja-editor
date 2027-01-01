import { describe, expect, it } from 'vitest';
import { collectFiles, inputAccept, isIos } from '../src/io/files';

describe('ファイル選択（iPhone・iPad）', () => {
  it('tja を選ぶときは accept を指定しない（iOS で .tja が灰色にならないように）', () => {
    expect(inputAccept('tja')).toBe('');
  });

  it('iPad は Mac と名乗っていても見分ける', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
    expect(isIos({ userAgent: mac, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: mac, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/150', platform: 'Win32', maxTouchPoints: 10 })).toBe(false);
  });

  it('音声を選ぶときは今まで通り音声に絞る', () => {
    const a = inputAccept('audio');
    expect(a).toContain('.mp3');
    expect(a).toContain('audio/*');
  });

  it('何でも選べても、読み込むときに tja と音声だけを分ける', async () => {
    const files = [
      new File([new Uint8Array([0x23, 0x0a])], '人生.tja'),
      new File([new Uint8Array([1, 2, 3])], '人生.mp3'),
      new File(['x'], '人生.tja.score.ini'),
      new File(['x'], '人生.tjhiscr2'),
    ];
    const set = await collectFiles(files);
    expect(set.tjas.map((f) => f.name)).toEqual(['人生.tja']);
    expect([...set.audios.keys()]).toEqual(['人生.mp3']);
  });

  it('Shift_JIS のバイトはそのまま読む', async () => {
    const sjis = new Uint8Array([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]); // 「テスト」
    const set = await collectFiles([new File([sjis], 'a.TJA')]);
    expect([...set.tjas[0].bytes]).toEqual([...sjis]);
  });
});
