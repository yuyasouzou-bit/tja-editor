/**
 * 文字コード（Shift_JIS / UTF-8）の判定・変換。
 *
 * - 読み込み: ブラウザ標準の TextDecoder を使う（'shift_jis' は WHATWG 仕様で
 *   Windows-31J(CP932) として扱われる）。
 * - 書き出し: ブラウザ標準では Shift_JIS に変換できないため encoding-japanese を使う。
 */
import Encoding from 'encoding-japanese';

export type TextEncodingName = 'shift_jis' | 'utf-8';

const UTF8_BOM = [0xef, 0xbb, 0xbf];

export function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === UTF8_BOM[0] && bytes[1] === UTF8_BOM[1] && bytes[2] === UTF8_BOM[2];
}

function isAscii(bytes: Uint8Array, start = 0): boolean {
  for (let i = start; i < bytes.length; i++) if (bytes[i] >= 0x80) return false;
  return true;
}

function isValidUtf8(bytes: Uint8Array, start = 0): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start));
    return true;
  } catch {
    return false;
  }
}

export interface DetectedEncoding {
  encoding: TextEncodingName;
  bom: boolean;
  /** 半角英数字だけで、どちらの文字コードとも決められなかった */
  asciiOnly: boolean;
}

/**
 * 文字コードを判定する。
 * BOM付き→UTF-8 / UTF-8として正しく読めて非ASCIIを含む→UTF-8 / それ以外→Shift_JIS。
 * 半角だけのファイルは、太鼓さん次郎でも読める Shift_JIS を既定にする（設定で変更可）。
 */
export function detectEncoding(bytes: Uint8Array, asciiDefault: TextEncodingName = 'shift_jis'): DetectedEncoding {
  if (hasUtf8Bom(bytes)) return { encoding: 'utf-8', bom: true, asciiOnly: false };
  if (isAscii(bytes)) return { encoding: asciiDefault, bom: false, asciiOnly: true };
  if (isValidUtf8(bytes)) return { encoding: 'utf-8', bom: false, asciiOnly: false };
  return { encoding: 'shift_jis', bom: false, asciiOnly: false };
}

const decoders: Partial<Record<TextEncodingName, TextDecoder>> = {};
function decoderFor(enc: TextEncodingName): TextDecoder {
  return (decoders[enc] ??= new TextDecoder(enc, { ignoreBOM: true }));
}

/** バイト列を文字列にする（BOMは含めない部分を渡すこと） */
export function decodeBytes(bytes: Uint8Array, enc: TextEncodingName): string {
  return decoderFor(enc).decode(bytes);
}

const utf8Encoder = new TextEncoder();

export interface EncodeResult {
  bytes: Uint8Array;
  /** この文字コードで表せない文字（Shift_JISで絵文字など）。'?' に置き換わる */
  unmappable: string[];
}

/** 文字列をバイト列にする */
export function encodeText(text: string, enc: TextEncodingName): EncodeResult {
  if (enc === 'utf-8') return { bytes: utf8Encoder.encode(text), unmappable: [] };
  if (isAsciiString(text)) {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
    return { bytes: out, unmappable: [] };
  }
  try {
    const codes = Encoding.stringToCode(text);
    const sjis = Encoding.convert(codes, { to: 'SJIS', from: 'UNICODE', fallback: 'error' } as never) as unknown;
    if (Array.isArray(sjis)) {
      const bytes = Uint8Array.from(sjis as number[]);
      // 念のため往復確認（読み直して同じ文字列に戻ること）
      if (decodeBytes(bytes, 'shift_jis') === text) return { bytes, unmappable: [] };
    }
  } catch {
    // 表せない文字がある → 1文字ずつ調べる
  }
  return encodeSjisSlow(text);
}

function isAsciiString(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 0x80) return false;
  return true;
}

function encodeSjisSlow(text: string): EncodeResult {
  const out: number[] = [];
  const unmappable: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      out.push(cp);
      continue;
    }
    // CP932 の外字領域（U+E000〜U+E757 ⇔ 0xF040〜0xF9FC）は encoding-japanese に表がないため自前で変換
    if (cp >= 0xe000 && cp <= 0xe757) {
      const idx = cp - 0xe000;
      const lead = 0xf0 + Math.floor(idx / 188);
      const t = idx % 188;
      out.push(lead, t < 63 ? 0x40 + t : 0x80 + (t - 63));
      continue;
    }
    const conv = Encoding.convert(Encoding.stringToCode(ch), { to: 'SJIS', from: 'UNICODE' }) as number[];
    // 往復して同じ文字に戻らなければ「表せない文字」
    const back = decodeBytes(Uint8Array.from(conv), 'shift_jis');
    if (back !== ch) {
      unmappable.push(ch);
      out.push(0x3f); // '?'
    } else {
      out.push(...conv);
    }
  }
  return { bytes: Uint8Array.from(out), unmappable };
}

/** 文字コード名を画面表示用に */
export function encodingLabel(enc: TextEncodingName, bom: boolean): string {
  return enc === 'utf-8' ? (bom ? 'UTF-8 (BOM付き)' : 'UTF-8') : 'Shift_JIS';
}
