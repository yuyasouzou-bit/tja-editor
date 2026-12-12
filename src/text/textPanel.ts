/**
 * テキスト欄：tja の本文をそのまま編集する。
 * 左に「小節番号」と「その行までのコンボ数」、下にカーソル位置の情報と合計のコンボ数を出す。
 */
import { StateEffect, type Transaction } from '@codemirror/state';
import { EditorView, GutterMarker, gutter, type ViewUpdate } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import type { Workspace } from '../editor/workspace';
import type { EditorDocument } from '../editor/document';
import { createTextExtensions, setPlayhead, tjaEditorTheme } from './extensions';
import { lineInfo, positionAtTime, stateAtTime, timeAtPosition, formatTime } from '../editor/query';
import { countCombo } from '../core/timing';
import { isDonLike, isKaLike, isComboNote } from '../core/notes';
import { encodingLabel } from '../core/encoding';

const refreshInfo = StateEffect.define<null>();

class TextMarker extends GutterMarker {
  constructor(
    readonly text: string,
    readonly cls: string,
  ) {
    super();
  }
  override eq(o: GutterMarker) {
    return o instanceof TextMarker && o.text === this.text && o.cls === this.cls;
  }
  override toDOM() {
    const s = document.createElement('span');
    s.className = this.cls;
    s.textContent = this.text;
    return s;
  }
}

export interface TextPanelHooks {
  togglePlay(): void;
  changeSpeed(delta: number): void;
  changeScrollRate(delta: number): void;
  focusPreview(): void;
}

export class TextPanel {
  readonly element: HTMLElement;
  readonly view: EditorView;
  private readonly status: HTMLElement;
  private doc: EditorDocument | null = null;
  private readonly sink = (trs: readonly Transaction[]) => this.view.update(trs);
  private scrollPos = new WeakMap<EditorDocument, number>();
  private statusQueued = false;
  private lastPlayhead = -1;
  private raf = 0;

  constructor(
    private readonly ws: Workspace,
    hooks: TextPanelHooks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'text-panel';
    const host = document.createElement('div');
    host.className = 'text-host';
    this.status = document.createElement('div');
    this.status.className = 'text-status';
    this.element.append(host, this.status);

    const infoFor = () => {
      const t = ws.timing();
      return t && ws.active ? lineInfo(t, ws.active.branch) : null;
    };
    const changed = (u: ViewUpdate) => u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshInfo)));
    const measureGutter = gutter({
      class: 'tja-gutter-measure',
      lineMarker: (view, block) => {
        const info = infoFor();
        if (!info) return null;
        const no = info.measureStart.get(view.state.doc.lineAt(block.from).number - 1);
        return no === undefined ? null : new TextMarker(`#${no}`, 'tja-g-measure');
      },
      lineMarkerChange: changed,
      initialSpacer: () => new TextMarker('#999', 'tja-g-measure'),
    });
    const comboGutter = gutter({
      class: 'tja-gutter-combo',
      lineMarker: (view, block) => {
        const info = infoFor();
        if (!info) return null;
        const c = info.comboAtLineEnd.get(view.state.doc.lineAt(block.from).number - 1);
        return c === undefined ? null : new TextMarker(String(c), 'tja-g-combo');
      },
      lineMarkerChange: changed,
      initialSpacer: () => new TextMarker('9999', 'tja-g-combo'),
    });

    ws.extensions = [
      createTextExtensions({
        commandContext: {
          valueAt: (state, pos) => {
            const t = ws.timing();
            const doc = ws.active;
            if (!t || !doc) return null;
            const line = state.doc.lineAt(pos);
            const time = timeAtPosition(t, doc.lines, line.number - 1, pos - line.from, doc.branch);
            if (time === null) return null;
            const st = stateAtTime(t, time, doc.branch);
            const r = (v: number) => String(Math.round(v * 10000) / 10000);
            const scroll = st.scrollIm ? `${r(st.scrollRe)}${st.scrollIm >= 0 ? '+' : ''}${r(st.scrollIm)}i` : r(st.scrollRe);
            return { bpm: Math.round(st.bpm * 10000) / 10000, scroll };
          },
        },
        globalKeys: [
          { key: 'Mod-Enter', run: () => (hooks.togglePlay(), true) },
          { key: 'Alt-z', run: () => (hooks.changeSpeed(-0.1), true) },
          { key: 'Alt-c', run: () => (hooks.changeSpeed(0.1), true) },
          { key: 'Alt-[', run: () => (hooks.changeScrollRate(-0.1), true) },
          { key: 'Alt-]', run: () => (hooks.changeScrollRate(0.1), true) },
        ],
        extra: [
          measureGutter,
          comboGutter,
          tjaEditorTheme,
          EditorView.updateListener.of((u) => {
            // カーソルを動かしたら、その場所へ再生位置を移す
            if (u.selectionSet && u.transactions.some((tr) => tr.isUserEvent('select'))) ws.seekToCursor();
          }),
          EditorView.domEventHandlers({
            keydown: (e) => {
              if (e.key === 'Escape' && !e.defaultPrevented) {
                // 候補や検索が出ていないときの Esc：プレビューへ移る（スペースで再生できる）
                setTimeout(() => {
                  if (!document.querySelector('.cm-tooltip-autocomplete')) hooks.focusPreview();
                });
              }
              return false;
            },
          }),
        ],
      }),
    ];

    this.view = new EditorView({
      parent: host,
      dispatchTransactions: (trs, view) => {
        if (this.doc) this.doc.dispatchTransactions(trs);
        else view.update(trs);
      },
    });

    ws.events.on('active', (doc) => this.setDoc(doc));
    ws.events.on('selection', (doc) => doc === this.doc && this.queueStatus());
    ws.events.on('course', (doc) => {
      if (doc !== this.doc) return;
      this.view.dispatch({ effects: refreshInfo.of(null) });
      this.queueStatus();
      this.updatePlayhead(true);
    });
    ws.events.on('settings', () => {
      this.view.dispatch({ effects: refreshInfo.of(null) });
      this.queueStatus();
    });
    ws.events.on('saved', (doc) => doc === this.doc && this.queueStatus());
    ws.playback.events.on('state', (playing) => {
      if (playing) this.loop();
      else this.updatePlayhead(true);
    });
    ws.playback.events.on('seek', () => this.updatePlayhead(true));
    this.setDoc(ws.active);
  }

  undo(): boolean {
    return undo(this.view);
  }

  redo(): boolean {
    return redo(this.view);
  }

  focus(): void {
    this.view.focus();
  }

  private setDoc(doc: EditorDocument | null) {
    if (this.doc === doc) return;
    if (this.doc) {
      this.scrollPos.set(this.doc, this.view.scrollDOM.scrollTop);
      this.doc.detachView(this.sink);
    }
    this.doc = doc;
    this.lastPlayhead = -1;
    if (doc) {
      this.view.setState(doc.state);
      doc.attachView(this.sink);
      const top = this.scrollPos.get(doc) ?? 0;
      requestAnimationFrame(() => (this.view.scrollDOM.scrollTop = top));
    } else {
      this.view.setState(this.view.state.update({ changes: { from: 0, to: this.view.state.doc.length } }).state);
    }
    this.element.classList.toggle('no-doc', !doc);
    this.queueStatus();
  }

  private loop() {
    cancelAnimationFrame(this.raf);
    const step = () => {
      if (!this.ws.playback.isPlaying) return;
      this.updatePlayhead(false);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  /** 再生位置の文字に印をつける（カーソルは動かさない） */
  private updatePlayhead(force: boolean) {
    const doc = this.doc;
    const t = this.ws.timing(doc);
    if (!doc || !t) return;
    const p = positionAtTime(t, doc.lines, this.ws.playback.time, doc.branch);
    if (!p) return;
    const lines = this.view.state.doc.lines;
    if (p.line + 1 > lines) return;
    const line = this.view.state.doc.line(p.line + 1);
    const pos = Math.min(line.from + p.col, line.to);
    if (!force && pos === this.lastPlayhead) return;
    this.lastPlayhead = pos;
    const effects: StateEffect<unknown>[] = [setPlayhead.of({ from: pos, to: Math.min(pos + 1, line.to) })];
    if (this.ws.playback.isPlaying && this.ws.settings.followPlayback && !this.view.hasFocus) {
      const visible = this.view.visibleRanges.some((r) => pos >= r.from && pos <= r.to);
      const vr = this.view.visibleRanges;
      const nearEnd = vr.length > 0 && pos > vr[vr.length - 1].to - 200;
      if (!visible || nearEnd) effects.push(EditorView.scrollIntoView(pos, { y: 'center' }));
    }
    this.view.dispatch({ effects });
    this.queueStatus();
  }

  private queueStatus() {
    if (this.statusQueued) return;
    this.statusQueued = true;
    requestAnimationFrame(() => {
      this.statusQueued = false;
      this.renderStatus();
    });
  }

  private renderStatus() {
    const doc = this.doc;
    if (!doc) {
      this.status.textContent = '譜面が開かれていません';
      return;
    }
    const t = this.ws.timing(doc);
    const state = this.view.state;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    const parts: string[] = [];
    parts.push(`${line.number}行 ${sel.head - line.from + 1}列`);
    if (t) {
      const time = timeAtPosition(t, doc.lines, line.number - 1, sel.head - line.from, doc.branch);
      if (time !== null) {
        const st = stateAtTime(t, time, doc.branch);
        const r = (v: number) => String(Math.round(v * 1000) / 1000);
        const sc = st.scrollIm ? `${r(st.scrollRe)}${st.scrollIm >= 0 ? '+' : ''}${r(st.scrollIm)}i` : r(st.scrollRe);
        parts.push(`小節 ${st.measure?.measureNo ?? '-'}`);
        parts.push(formatTime(time));
        parts.push(`BPM ${r(st.bpm)}`);
        if (st.measure) parts.push(`${r(st.measure.sigNum)}/${r(st.measure.sigDen)}`);
        parts.push(`SCROLL ${sc}`);
      }
      if (!sel.empty) {
        const a = state.doc.lineAt(sel.from);
        const b = state.doc.lineAt(sel.to);
        const l1 = a.number - 1;
        const l2 = b.number - 1;
        const c1 = sel.from - a.from;
        const c2 = sel.to - b.from;
        const mask = 1 << doc.branch;
        let combo = 0;
        let don = 0;
        let ka = 0;
        for (const n of t.notes) {
          if (!(n.branches & mask) || n.line < l1 || n.line > l2) continue;
          if (n.line === l1 && n.col < c1) continue;
          if (n.line === l2 && n.col >= c2) continue;
          if (!isComboNote(n.kind)) continue;
          combo++;
          if (isDonLike(n.kind)) don++;
          else if (isKaLike(n.kind)) ka++;
        }
        parts.push(`選択: ${combo}コンボ（ドン${don}・カッ${ka}）`);
      }
    }
    const right: string[] = [];
    if (t) {
      const c = countCombo(t.notes, 1 << doc.branch);
      right.push(`${this.ws.courseLabel(doc)} 合計 ${c.combo}コンボ（ドン${c.don}・カッ${c.ka}）`);
    }
    right.push(encodingLabel(doc.source.encoding, doc.source.bom) + ' ' + eolLabel(doc.source.dominantEol));
    if (doc.dirty) right.push('● 未保存');
    this.status.innerHTML = '';
    const l = document.createElement('span');
    l.textContent = parts.join('　');
    const rr = document.createElement('span');
    rr.className = 'right';
    rr.textContent = right.join('　');
    this.status.append(l, rr);
  }
}

function eolLabel(e: string): string {
  return e === '\r\n' ? 'CRLF' : e === '\n' ? 'LF' : e === '\r' ? 'CR' : '';
}
