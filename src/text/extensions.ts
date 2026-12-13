/**
 * テキスト欄（CodeMirror 6）の拡張：色分け・命令の入力・候補・再生位置の表示。
 */
import { EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  crosshairCursor,
  dropCursor,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleLineComment } from '@codemirror/commands';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { autocompletion, completionKeymap, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { lexLine } from '../core/lexer';

// ---------------------------------------------------------------- 色分け

const markCache = new Map<string, Decoration>();
const mark = (cls: string) => {
  let d = markCache.get(cls);
  if (!d) markCache.set(cls, (d = Decoration.mark({ class: cls })));
  return d;
};

function noteClass(c: number): string {
  switch (c) {
    case 0x30:
      return 'tja-n0';
    case 0x31:
      return 'tja-n1';
    case 0x32:
      return 'tja-n2';
    case 0x33:
      return 'tja-n3';
    case 0x34:
      return 'tja-n4';
    case 0x35:
    case 0x36:
      return 'tja-n5';
    case 0x37:
    case 0x39:
      return 'tja-n7';
    case 0x38:
      return 'tja-n8';
    case 0x2c:
      return 'tja-comma';
    case 0x20:
    case 0x09:
      return '';
    default:
      if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) return 'tja-nx';
      return 'tja-bad';
  }
}

function buildDecorations(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      const text = line.text;
      const tk = lexLine(text);
      const base = line.from;
      const code = (a: number, e: number, cls: string) => {
        if (e > a && cls) b.add(base + a, base + e, mark(cls));
      };
      switch (tk.kind) {
        case 'header': {
          const colon = text.indexOf(':', tk.codeStart);
          code(tk.codeStart, colon, 'tja-hkey');
          code(colon, colon + 1, 'tja-punct');
          code(colon + 1, tk.codeEnd, 'tja-hval');
          break;
        }
        case 'command': {
          const nameEnd = tk.codeStart + (tk.name?.length ?? 0);
          code(tk.codeStart, nameEnd, 'tja-cmd');
          code(nameEnd, tk.codeEnd, 'tja-arg');
          break;
        }
        case 'badcommand':
          code(tk.codeStart, tk.codeEnd, 'tja-bad');
          break;
        case 'notes': {
          // 同じ種類の文字が続くところはまとめて1つの印にする
          let runStart = tk.codeStart;
          let runCls = noteClass(text.charCodeAt(tk.codeStart));
          for (let i = tk.codeStart + 1; i <= tk.codeEnd; i++) {
            const cls = i < tk.codeEnd ? noteClass(text.charCodeAt(i)) : '#end';
            if (cls !== runCls) {
              code(runStart, i, runCls);
              runStart = i;
              runCls = cls;
            }
          }
          break;
        }
      }
      if (tk.commentStart >= 0) code(tk.commentStart, text.length, 'tja-cmt');
      pos = line.to + 1;
    }
  }
  return b.finish();
}

const tjaHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = buildDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------------------------------------------------------------- 再生位置の印

export const setPlayhead = StateEffect.define<{ from: number; to: number } | null>();

const playheadField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setPlayhead)) {
        value = e.value && e.value.to > e.value.from ? Decoration.set([mark('tja-playhead').range(e.value.from, e.value.to)]) : Decoration.none;
      }
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---------------------------------------------------------------- 命令の入力

export interface CommandContext {
  /** カーソルの位置の BPM・SCROLL など（引数の初期値に使う） */
  valueAt(state: EditorState, pos: number): { bpm: number; scroll: string } | null;
}

/**
 * 命令をカーソルの位置に入れる。
 * - ノーツ行の途中なら、その位置で行を分けて間に入れる（小節は分かれない）。
 * - ノーツ行の頭なら、その行の上に入れる。ノーツ行の終わりなら、その行の下に入れる。
 * - 空行ならその行に、そのほかの行ならその下に入れる。
 * 入れたあとは引数を選んだ状態にする（すぐ数字を打てる）。
 */
export function insertCommand(view: EditorView, name: string, arg: string | null): boolean {
  const state = view.state;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const text = line.text;
  const col = sel.head - line.from;
  const tk = lexLine(text);
  const cmdText = arg === null ? name : `${name} ${arg}`;
  const argStartInCmd = arg === null ? cmdText.length : name.length + 1;
  let from: number;
  let to: number;
  let insert: string;
  let cmdOffset: number; // insert の中での命令の開始位置
  if (tk.kind === 'notes') {
    const isNote = (i: number) => {
      const c = text.charCodeAt(i);
      return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    };
    let before = false;
    let after = false;
    for (let i = tk.codeStart; i < tk.codeEnd; i++) {
      if (!isNote(i)) continue;
      if (i < col) before = true;
      else after = true;
    }
    if (!before) {
      from = to = line.from;
      insert = cmdText + '\n';
      cmdOffset = 0;
    } else if (!after) {
      from = to = line.to;
      insert = '\n' + cmdText;
      cmdOffset = 1;
    } else {
      // 行を分ける（左側の終わりの空白は消す）
      let cut = col;
      while (cut > 0 && (text[cut - 1] === ' ' || text[cut - 1] === '\t')) cut--;
      from = line.from + cut;
      to = line.from + col;
      insert = '\n' + cmdText + '\n';
      cmdOffset = 1;
    }
  } else if (tk.kind === 'blank' && tk.commentStart < 0) {
    // 空白だけの行は置き換える
    from = line.from;
    to = line.to;
    insert = cmdText;
    cmdOffset = 0;
  } else {
    from = to = line.to;
    insert = '\n' + cmdText;
    cmdOffset = 1;
  }
  view.dispatch({
    changes: { from, to, insert },
    selection: argSelection(from + cmdOffset, cmdText, argStartInCmd),
    userEvent: 'input.command',
    scrollIntoView: true,
  });
  return true;
}

function argSelection(cmdStart: number, cmdText: string, argStart: number) {
  return EditorSelection.single(cmdStart + argStart, cmdStart + cmdText.length);
}

export interface CommandSpec {
  name: string;
  /** 引数の初期値（null なら引数なし。関数ならカーソル位置の値から作る） */
  arg: string | null | ((v: { bpm: number; scroll: string } | null) => string);
  key?: string;
  desc: string;
}

export const COMMANDS: CommandSpec[] = [
  { name: '#BPMCHANGE', arg: (v) => (v ? String(v.bpm) : '120'), key: 'Alt-b', desc: 'BPMを変える（小節の途中でも可）' },
  { name: '#MEASURE', arg: '4/4', key: 'Alt-m', desc: '拍子を変える（次の小節から。小節の途中に書くと、その位置から）' },
  { name: '#SCROLL', arg: (v) => v?.scroll ?? '1', key: 'Alt-s', desc: 'スクロール速度を変える' },
  { name: '#DELAY', arg: '0', key: 'Alt-w', desc: '譜面を指定秒ずらす（止まる・待つ）' },
  { name: '#GOGOSTART', arg: null, key: 'Alt-g', desc: 'ゴーゴータイム開始' },
  { name: '#GOGOEND', arg: null, key: 'Alt-Shift-g', desc: 'ゴーゴータイム終了' },
  { name: '#BARLINEOFF', arg: null, key: 'Alt-n', desc: '小節線を消す' },
  { name: '#BARLINEON', arg: null, key: 'Alt-Shift-n', desc: '小節線を出す' },
  { name: '#HBSCROLL', arg: null, key: 'Alt-h', desc: 'HBスクロール（BPM・SCROLLの両方が効く拍基準の流れ方）' },
  { name: '#BMSCROLL', arg: null, key: 'Alt-Shift-h', desc: 'BMスクロール（SCROLLが効かない拍基準の流れ方）' },
  { name: '#NMSCROLL', arg: null, desc: '通常のスクロールに戻す（OpenTaiko）' },
  { name: '#LYRIC', arg: '', key: 'Alt-y', desc: '歌詞を表示する' },
  { name: '#START', arg: null, desc: '譜面の始まり（P1/P2 を付けると2人用）' },
  { name: '#END', arg: null, desc: '譜面の終わり' },
  { name: '#BRANCHSTART', arg: 'p,0,0', desc: '譜面分岐の始まり（条件,玄人,達人）' },
  { name: '#N', arg: null, desc: '分岐：普通譜面' },
  { name: '#E', arg: null, desc: '分岐：玄人譜面' },
  { name: '#M', arg: null, desc: '分岐：達人譜面' },
  { name: '#BRANCHEND', arg: null, desc: '譜面分岐の終わり' },
  { name: '#SECTION', arg: null, desc: '分岐の判定をリセット' },
  { name: '#LEVELHOLD', arg: null, desc: '今の分岐で固定する' },
  { name: '#DIRECTION', arg: '0', desc: 'ノーツの流れる向き（0〜7、OpenTaiko）' },
  { name: '#SUDDEN', arg: '0 0', desc: 'ノーツを途中で出す（出す秒 動く秒、OpenTaiko）' },
  { name: '#JPOSSCROLL', arg: '0 0 0', desc: '判定枠を動かす（秒 距離 向き、OpenTaiko）' },
];

export const HEADERS: { name: string; desc: string }[] = [
  { name: 'TITLE', desc: '曲名' },
  { name: 'SUBTITLE', desc: 'サブタイトル（--で始めると選曲画面に出さない）' },
  { name: 'BPM', desc: '最初のBPM' },
  { name: 'WAVE', desc: '曲の音声ファイル名' },
  { name: 'OFFSET', desc: '曲と譜面のずれ（秒）' },
  { name: 'DEMOSTART', desc: '選曲画面で流す位置（秒）' },
  { name: 'SONGVOL', desc: '曲の音量（%）' },
  { name: 'SEVOL', desc: '効果音の音量（%）' },
  { name: 'SCOREINIT', desc: '初項（スコア）' },
  { name: 'SCOREDIFF', desc: '公差（スコア）' },
  { name: 'SCOREMODE', desc: '配点方式' },
  { name: 'COURSE', desc: 'コース（Easy/Normal/Hard/Oni/Edit または 0〜4）' },
  { name: 'LEVEL', desc: '★の数' },
  { name: 'BALLOON', desc: '風船の打数（カンマ区切り）' },
  { name: 'BALLOONNOR', desc: '分岐：普通の風船の打数' },
  { name: 'BALLOONEXP', desc: '分岐：玄人の風船の打数' },
  { name: 'BALLOONMAS', desc: '分岐：達人の風船の打数' },
  { name: 'GENRE', desc: 'ジャンル' },
  { name: 'MAKER', desc: '譜面の作者' },
  { name: 'STYLE', desc: 'Single/Double' },
  { name: 'COMPAT', desc: '互換モード（OpenTaiko: oos/tjap3/jiro1 など）' },
];

function makeCommandKeymap(ctx: CommandContext) {
  return COMMANDS.filter((c) => c.key).map((c) => ({
    key: c.key!,
    preventDefault: true,
    run: (view: EditorView) => {
      const arg = typeof c.arg === 'function' ? c.arg(ctx.valueAt(view.state, view.state.selection.main.head)) : c.arg;
      return insertCommand(view, c.name, arg);
    },
  }));
}

// ---------------------------------------------------------------- 候補（# と ヘッダー）

function makeCompletion(ctx: CommandContext) {
  return (cx: CompletionContext): CompletionResult | null => {
    const line = cx.state.doc.lineAt(cx.pos);
    const before = line.text.slice(0, cx.pos - line.from);
    const m = /^\s*(#[A-Z]*)$/i.exec(before);
    if (m) {
      const from = cx.pos - m[1].length;
      return {
        from,
        validFor: /^#[A-Z]*$/i,
        options: COMMANDS.map((c) => ({
          label: c.name,
          detail: c.desc,
          type: 'keyword',
          apply: (view: EditorView, _c: unknown, f: number, t: number) => {
            const arg = typeof c.arg === 'function' ? c.arg(ctx.valueAt(view.state, f)) : c.arg;
            const text = arg === null ? c.name : `${c.name} ${arg}`;
            const argStart = arg === null ? text.length : c.name.length + 1;
            view.dispatch({
              changes: { from: f, to: t, insert: text },
              selection: EditorSelection.single(f + argStart, f + text.length),
              userEvent: 'input.complete',
            });
          },
        })),
      };
    }
    const h = /^([A-Z]+)$/.exec(before);
    if (h && (cx.explicit || h[1].length >= 2)) {
      return {
        from: line.from,
        validFor: /^[A-Z]*$/,
        options: HEADERS.map((x) => ({ label: x.name + ':', detail: x.desc, type: 'property' })),
      };
    }
    return null;
  };
}

// ---------------------------------------------------------------- まとめ

export interface TextExtensionsOptions {
  commandContext: CommandContext;
  /** テキスト欄の中でも効くキー（再生・速度など） */
  globalKeys: { key: string; run: () => boolean; preventDefault?: boolean }[];
  extra?: Extension[];
}

export function createTextExtensions(o: TextExtensionsOptions): Extension {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    // リアルタイム打ち込み（input.type.record）は、1回の録音ぶんを1つの Undo にまとめる
    history({ minDepth: 100000, newGroupDelay: 500, joinToEvent: (tr, adjacent) => adjacent || tr.isUserEvent('input.type.record') }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    autocompletion({ override: [makeCompletion(o.commandContext)], activateOnTyping: true, icons: false }),
    EditorState.languageData.of(() => [{ commentTokens: { line: '//' } }]),
    tjaHighlight,
    playheadField,
    keymap.of([
      ...o.globalKeys.map((k) => ({ key: k.key, run: () => k.run(), preventDefault: k.preventDefault ?? true })),
      ...makeCommandKeymap(o.commandContext),
      { key: 'Mod-/', run: toggleLineComment },
      ...completionKeymap,
      ...searchKeymap,
      ...historyKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
    ...(o.extra ?? []),
  ];
}

export const tjaEditorTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '14px' },
  '.cm-scroller': {
    fontFamily: '"BIZ UDGothic", "BIZ UDゴシック", Consolas, "Cascadia Mono", Menlo, "Noto Sans Mono CJK JP", monospace',
    lineHeight: '1.45',
  },
  '.cm-gutters': { userSelect: 'none' },
});
