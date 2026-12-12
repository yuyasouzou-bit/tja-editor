import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SourceFile } from '../src/core/sourcefile';
import { decodeBytes, detectEncoding, encodeText } from '../src/core/encoding';

const sjis = (s: string) => encodeText(s, 'shift_jis').bytes;
const utf8 = (s: string) => new TextEncoder().encode(s);
const eqBytes = (a: Uint8Array, b: Uint8Array) => expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);

describe('文字コードの判定', () => {
  it('Shift_JIS の日本語を判定できる', () => {
    expect(detectEncoding(sjis('TITLE:千本桜\r\n')).encoding).toBe('shift_jis');
  });
  it('UTF-8 の日本語を判定できる', () => {
    expect(detectEncoding(utf8('TITLE:千本桜\n')).encoding).toBe('utf-8');
  });
  it('BOM付き UTF-8 を判定できる', () => {
    const d = detectEncoding(Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8('TITLE:a')));
    expect(d).toMatchObject({ encoding: 'utf-8', bom: true });
  });
  it('半角だけなら既定は Shift_JIS', () => {
    expect(detectEncoding(utf8('BPM:120\n'))).toMatchObject({ encoding: 'shift_jis', asciiOnly: true });
  });
});

describe('何も変えずに保存すると1バイトも変わらない', () => {
  const cases: Record<string, Uint8Array> = {
    'Shift_JIS・CRLF・最後の改行なし': sjis('TITLE:テスト\r\nBPM:120\r\n\r\n#START\r\n1111,//メモ\r\n#END'),
    'Shift_JIS・CRLF・最後の改行あり': sjis('TITLE:テスト\r\n#START\r\n1111,\r\n#END\r\n'),
    'UTF-8・LF': utf8('TITLE:テスト\n#START\n1111, // コメント\n#END\n'),
    'UTF-8 BOM付き': Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8('TITLE:テスト\r\n#END\r\n')),
    '改行コードが混在': sjis('A:1\r\nB:2\nC:3\rD:4\r\n\n\r\n'),
    '空ファイル': new Uint8Array(0),
    '改行だけ': sjis('\r\n\r\n'),
    'タブと全角スペース': sjis('\tTITLE:　あ\t\r\n  #START  \r\n'),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    it(name, () => {
      const f = SourceFile.fromBytes(bytes);
      eqBytes(f.serialize(f.text).bytes, bytes);
    });
  }

  it('NEC選定IBM拡張文字など「同じ文字に読める別のバイト」も元のまま', () => {
    // 0xED40 と 0xFA5C はどちらも「纊」として読まれる。書き出しで勝手に変えてはいけない
    const bytes = Uint8Array.of(...sjis('TITLE:'), 0xed, 0x40, 0x0d, 0x0a, ...sjis('BPM:1'));
    const f = SourceFile.fromBytes(bytes);
    eqBytes(f.serialize(f.text).bytes, bytes);
    // 別の行を編集しても、その行のバイトは元のまま
    const edited = f.text.replace('BPM:1', 'BPM:2');
    const out = f.serialize(edited).bytes;
    eqBytes(out.subarray(0, 8), bytes.subarray(0, 8));
    expect(decodeBytes(out, 'shift_jis')).toBe('TITLE:纊\r\nBPM:2');
  });
});

describe('編集した行だけが変わる', () => {
  const original = sjis('TITLE:テスト\r\nBPM:120\r\n#START\r\n1111,\r\n2222,// メモ\r\n#END');
  const f = SourceFile.fromBytes(original);

  it('1行を書き換える', () => {
    const r = f.serialize(f.text.replace('1111,', '1212,'));
    expect(decodeBytes(r.bytes, 'shift_jis')).toBe('TITLE:テスト\r\nBPM:120\r\n#START\r\n1212,\r\n2222,// メモ\r\n#END');
    expect(r.changedLines).toBe(1);
  });
  it('行を足すと、ファイルの改行コード(CRLF)で足される', () => {
    const r = f.serialize(f.text.replace('#START\n', '#START\n#BPMCHANGE 200\n'));
    expect(decodeBytes(r.bytes, 'shift_jis')).toContain('#START\r\n#BPMCHANGE 200\r\n1111,');
  });
  it('最後に行を足すと、元の最後の行に改行が付く', () => {
    const r = f.serialize(f.text + '\n// おわり');
    expect(decodeBytes(r.bytes, 'shift_jis').endsWith('#END\r\n// おわり')).toBe(true);
  });
  it('行を消しても、ほかの行のコメントは残る', () => {
    const r = f.serialize(f.text.replace('BPM:120\n', ''));
    expect(decodeBytes(r.bytes, 'shift_jis')).toBe('TITLE:テスト\r\n#START\r\n1111,\r\n2222,// メモ\r\n#END');
  });
  it('Shift_JIS で表せない文字は知らせる', () => {
    const r = f.serialize(f.text + '\n// 🥁');
    expect(r.unmappable).toEqual(['🥁']);
  });
  it('UTF-8 に変えて保存できる', () => {
    const r = f.serialize(f.text, 'utf-8', false);
    expect(new TextDecoder().decode(r.bytes)).toBe('TITLE:テスト\r\nBPM:120\r\n#START\r\n1111,\r\n2222,// メモ\r\n#END');
  });
});

describe('大きな差分でも動く', () => {
  it('1万行の入れ替え', () => {
    const lines = Array.from({ length: 10000 }, (_, i) => `${i % 7}0${i % 3},`);
    const f = SourceFile.fromBytes(sjis(lines.join('\r\n')));
    const shuffled = [...lines].reverse();
    const r = f.serialize(shuffled.join('\n'));
    expect(decodeBytes(r.bytes, 'shift_jis')).toBe(shuffled.join('\r\n'));
  });
});

// 手元の譜面（local-fixtures/ に置いたもの。公開リポジトリには入れない）
const localDir = join(__dirname, '..', 'local-fixtures');
const localFiles = existsSync(localDir) ? readdirSync(localDir).filter((n) => n.toLowerCase().endsWith('.tja')) : [];
describe.skipIf(localFiles.length === 0)('手元の譜面で往復テスト', () => {
  for (const name of localFiles) {
    it(name, () => {
      const bytes = new Uint8Array(readFileSync(join(localDir, name)));
      const f = SourceFile.fromBytes(bytes);
      eqBytes(f.serialize(f.text).bytes, bytes);
      // 1行目を変えて戻しても同じ
      const lines = f.text.split('\n');
      const changed = [...lines];
      changed[0] = changed[0] + 'x';
      const g = SourceFile.fromBytes(f.serialize(changed.join('\n')).bytes);
      eqBytes(g.serialize(lines.join('\n')).bytes.subarray(0, 0), new Uint8Array(0));
      expect(decodeBytes(g.serialize(lines.join('\n')).bytes, f.encoding)).toBe(decodeBytes(bytes, f.encoding));
    });
  }
});
