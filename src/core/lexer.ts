/**
 * 1行ずつの分類（字句解析）。行の文字は一切変えず、「どこが命令で、どこがコメントか」だけを調べる。
 *
 * 分類のしかたは OpenTaiko 0.7（CTja.cs）に合わせている:
 * - `//` から行末まではコメント（行のどこにあっても）。
 * - タブは空白とみなし、前後の空白を除いて判定する。
 * - `#` + 大文字英字 で始まる → 命令（例: `#BPMCHANGE 200`）。
 * - 先頭が数字、または `#` で始まらず `:` を含まない → ノーツ行。
 * - それ以外で `:` を含む → ヘッダー（例: `TITLE:曲名`）。
 */

export type LineKind =
  | 'blank' // 空行
  | 'comment' // コメントだけの行
  | 'header' // KEY:VALUE
  | 'command' // #命令
  | 'notes' // ノーツ行
  | 'badcommand'; // # で始まるが命令として読めない行（OpenTaikoは無視する）

export interface LineToken {
  kind: LineKind;
  /** コメントを除き、前後の空白を除いた「中身」の開始位置・終了位置（行の文字列での位置） */
  codeStart: number;
  codeEnd: number;
  /** `//` の位置。なければ -1 */
  commentStart: number;
  /** ヘッダー: キー（大文字小文字はそのまま） */
  key?: string;
  /** ヘッダー: 値（前後の空白を除く） */
  value?: string;
  /** 命令: 名前（例 '#BPMCHANGE'） */
  name?: string;
  /** 命令: 引数（末尾の , と空白を除く。OpenTaikoの argument と同じ） */
  arg?: string;
  /** 命令: 引数（そのまま） */
  argFull?: string;
}

const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x3000 || (c >= 0x0a && c <= 0x0d) || c === 0xa0 || c === 0xfeff;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isUpper = (c: number) => c >= 0x41 && c <= 0x5a;

/** 行を分類する。line には改行を含めないこと。 */
export function lexLine(line: string): LineToken {
  const commentStart = line.indexOf('//');
  const end0 = commentStart < 0 ? line.length : commentStart;
  let s = 0;
  let e = end0;
  while (s < e && isWs(line.charCodeAt(s))) s++;
  while (e > s && isWs(line.charCodeAt(e - 1))) e--;
  if (s >= e) {
    return { kind: commentStart < 0 ? 'blank' : 'comment', codeStart: s, codeEnd: s, commentStart };
  }
  const c0 = line.charCodeAt(s);
  if (c0 === 0x23 /* # */) {
    // ^(#[A-Z]+)(?:\s?)(.+?)?$
    let p = s + 1;
    while (p < e && isUpper(line.charCodeAt(p))) p++;
    if (p === s + 1) return { kind: 'badcommand', codeStart: s, codeEnd: e, commentStart };
    const name = line.slice(s, p);
    let q = p;
    if (q < e && isWs(line.charCodeAt(q))) q++;
    const argFull = line.slice(q, e).replace(/\t/g, ' ');
    const arg = argFull.replace(/[, ]+$/, '');
    return { kind: 'command', codeStart: s, codeEnd: e, commentStart, name, arg, argFull };
  }
  const colon = line.indexOf(':', s);
  const hasColon = colon >= 0 && colon < e;
  if (isDigit(c0) || !hasColon) {
    return { kind: 'notes', codeStart: s, codeEnd: e, commentStart };
  }
  return {
    kind: 'header',
    codeStart: s,
    codeEnd: e,
    commentStart,
    key: line.slice(s, colon).trim(),
    value: line.slice(colon + 1, e).trim(),
  };
}

/** COURSE: で始まる行か（OpenTaikoはコメント除去後の行頭で、大文字小文字を区別せずに判定する） */
export function isCourseLine(line: string): boolean {
  return /^COURSE\s*:/i.test(line.replace(/\t/g, ' '));
}

/** 英数字か（ノーツ記号として数えられる文字。OpenTaiko の char.IsAsciiLetterOrDigit と同じ） */
export function isNoteSymbolCode(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}
