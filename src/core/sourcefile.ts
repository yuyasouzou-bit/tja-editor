/**
 * 「何も消さない」保存のための、元ファイルの記憶と書き出し。
 *
 * 仕組み:
 * - 読み込み時に、元のバイト列を行ごと（改行コードも含めて）覚えておく。
 * - 保存時は、今の文章と元の文章を行単位で突き合わせ（差分）、
 *   変わっていない行は「元のバイト列＋元の改行コード」をそのまま書き出す。
 * - 変わった行・新しい行だけを、元の文字コードで変換し、ファイルで一番多い改行コードを付ける。
 * → 何も変えなければ、元のファイルと1バイトも変わらない。
 */
import { decodeBytes, detectEncoding, encodeText, type TextEncodingName } from './encoding';
import { matchLines } from './linediff';

export type Eol = '' | '\n' | '\r\n' | '\r';

export interface SourceLine {
  text: string;
  /** この行の中身のバイト列（改行は含まない） */
  bytes: Uint8Array;
  eol: Eol;
}

export interface SaveResult {
  bytes: Uint8Array;
  /** 元の文字コードで表せなかった文字 */
  unmappable: string[];
  /** 書き換えた（元のバイト列を使えなかった）行の数 */
  changedLines: number;
}

export class SourceFile {
  readonly encoding: TextEncodingName;
  readonly bom: boolean;
  readonly lines: readonly SourceLine[];
  readonly originalBytes: Uint8Array;
  /** 新しい行に付ける改行コード（元ファイルで一番多いもの） */
  readonly dominantEol: Exclude<Eol, ''>;
  /** 編集画面に渡す文章（改行は \n にそろえる） */
  readonly text: string;

  private constructor(
    bytes: Uint8Array,
    encoding: TextEncodingName,
    bom: boolean,
    lines: SourceLine[],
    dominantEol: Exclude<Eol, ''>,
  ) {
    this.originalBytes = bytes;
    this.encoding = encoding;
    this.bom = bom;
    this.lines = lines;
    this.dominantEol = dominantEol;
    this.text = lines.map((l) => l.text).join('\n');
  }

  static fromBytes(bytes: Uint8Array, opts?: { encoding?: TextEncodingName; asciiDefault?: TextEncodingName }): SourceFile {
    const det = detectEncoding(bytes, opts?.asciiDefault);
    const encoding = opts?.encoding ?? det.encoding;
    const bom = det.bom && encoding === 'utf-8';
    const start = bom ? 3 : 0;
    const lines: SourceLine[] = [];
    const eolCount = { '\n': 0, '\r\n': 0, '\r': 0 };
    let lineStart = start;
    // Shift_JIS・UTF-8 ともに 0x0A / 0x0D が2バイト文字の途中に現れることはないので、バイト単位で区切ってよい
    for (let i = start; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x0a || b === 0x0d) {
        let eol: Exclude<Eol, ''>;
        if (b === 0x0d && bytes[i + 1] === 0x0a) eol = '\r\n';
        else eol = b === 0x0a ? '\n' : '\r';
        const content = bytes.subarray(lineStart, i);
        lines.push({ text: decodeBytes(content, encoding), bytes: content, eol });
        eolCount[eol]++;
        if (eol === '\r\n') i++;
        lineStart = i + 1;
      }
    }
    const last = bytes.subarray(lineStart);
    lines.push({ text: decodeBytes(last, encoding), bytes: last, eol: '' });

    let dominantEol: Exclude<Eol, ''> = '\r\n'; // Windows で作られた譜面が多いので既定は CRLF
    const best = Math.max(eolCount['\n'], eolCount['\r\n'], eolCount['\r']);
    if (best > 0) {
      if (eolCount['\r\n'] === best) dominantEol = '\r\n';
      else if (eolCount['\n'] === best) dominantEol = '\n';
      else dominantEol = '\r';
    }
    return new SourceFile(bytes, encoding, bom, lines, dominantEol);
  }

  /** 新しいファイル（元ファイルなし）。 */
  static empty(encoding: TextEncodingName = 'shift_jis', eol: Exclude<Eol, ''> = '\r\n'): SourceFile {
    const bytes = new Uint8Array(0);
    return new SourceFile(bytes, encoding, false, [{ text: '', bytes, eol: '' }], eol);
  }

  /** 元の文章から何も変わっていないか */
  isUnchanged(text: string): boolean {
    return text === this.text;
  }

  /**
   * 文章をバイト列にする。変わっていない行は元のバイト列をそのまま使う。
   * @param encoding 別の文字コードで保存する場合に指定（このときは全行を変換し直す）
   */
  serialize(text: string, encoding: TextEncodingName = this.encoding, bom: boolean = this.bom): SaveResult {
    const sameEncoding = encoding === this.encoding && bom === this.bom;
    if (sameEncoding && text === this.text) {
      return { bytes: this.originalBytes.slice(), unmappable: [], changedLines: 0 };
    }
    const newLines = text.split('\n');
    const oldTexts = this.lines.map((l) => l.text);
    const map = sameEncoding ? matchLines(oldTexts, newLines) : new Int32Array(newLines.length).fill(-1);

    const chunks: Uint8Array[] = [];
    const unmappable = new Set<string>();
    let changedLines = 0;
    let total = 0;
    const push = (u: Uint8Array) => {
      chunks.push(u);
      total += u.length;
    };
    if (bom && encoding === 'utf-8') push(Uint8Array.of(0xef, 0xbb, 0xbf));
    const eolBytes: Record<Exclude<Eol, ''>, Uint8Array> = {
      '\n': Uint8Array.of(0x0a),
      '\r\n': Uint8Array.of(0x0d, 0x0a),
      '\r': Uint8Array.of(0x0d),
    };
    for (let j = 0; j < newLines.length; j++) {
      const i = map[j];
      const isLast = j === newLines.length - 1;
      let eol: Eol;
      if (i >= 0) {
        const src = this.lines[i];
        push(src.bytes);
        eol = isLast ? '' : src.eol || this.dominantEol;
      } else {
        const r = encodeText(newLines[j], encoding);
        r.unmappable.forEach((c) => unmappable.add(c));
        push(r.bytes);
        changedLines++;
        eol = isLast ? '' : this.dominantEol;
      }
      if (eol) push(eolBytes[eol]);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return { bytes: out, unmappable: [...unmappable], changedLines };
  }
}
