/**
 * 作業場（開いている譜面・設定・再生をまとめる）。
 * 3つのウィンドウ（レーン・テキスト・プレビュー）は、すべてここを通して同じ譜面・同じ再生位置を見る。
 */
import type { Extension, Transaction } from '@codemirror/state';
import { EditorDocument } from './document';
import { Emitter } from './emitter';
import { Playback, type PlaybackSource } from './playback';
import { loadSettings, saveSettings, type Settings } from './settings';
import { applyTheme } from '../ui/themeColors';
import { SourceFile } from '../core/sourcefile';
import { DIFFICULTY_LABELS_JA } from '../core/parser';
import { BRANCH_NAMES, type TimedChart } from '../core/timing';
import { timeAtPosition } from './query';
import { laneModel } from '../lanes/model';

export interface Toast {
  text: string;
  kind: 'info' | 'warn' | 'error';
}

export interface WorkspaceEvents extends Record<string, unknown> {
  docs: void;
  active: EditorDocument | null;
  settings: Settings;
  change: { doc: EditorDocument; trs: readonly Transaction[] };
  selection: EditorDocument;
  course: EditorDocument;
  saved: EditorDocument;
  toast: Toast;
}

export class Workspace {
  readonly settings: Settings = loadSettings();
  readonly docs: EditorDocument[] = [];
  active: EditorDocument | null = null;
  readonly playback: Playback;
  readonly events = new Emitter<WorkspaceEvents>();
  /** CodeMirror の基本の拡張（テキスト欄のモジュールが設定する） */
  extensions: Extension = [];
  private unsub = new Map<EditorDocument, (() => void)[]>();
  /** 最後に再生に渡した OFFSET */
  private lastOffset: number | undefined;

  constructor() {
    this.playback = new Playback(() => this.playbackSource());
    this.playback.setVolumes(this.settings.musicVolume, this.settings.hitVolume);
    this.playback.setSpeed(this.settings.playbackSpeed);
  }

  /** 表示中のコースの時刻計算 */
  timing(doc: EditorDocument | null = this.active): TimedChart | null {
    return doc ? doc.timing(this.settings.compat) : null;
  }

  createDocument(name: string, source: SourceFile): EditorDocument {
    const doc = new EditorDocument(name, source, this.extensions);
    this.addDocument(doc);
    return doc;
  }

  addDocument(doc: EditorDocument): void {
    this.docs.push(doc);
    this.unsub.set(doc, [
      doc.events.on('change', (trs) => {
        // OFFSET が変わったら、再生中の曲の位置を合わせ直す
        if (doc === this.active && this.playback.isPlaying) {
          const off = this.timing(doc)?.offsetMs;
          if (off !== this.lastOffset) this.playback.resync();
        }
        this.events.emit('change', { doc, trs });
      }),
      doc.events.on('selection', () => this.events.emit('selection', doc)),
      doc.events.on('course', () => this.events.emit('course', doc)),
      doc.events.on('saved', () => this.events.emit('saved', doc)),
    ]);
    this.events.emit('docs', undefined);
    this.setActive(doc);
  }

  closeDocument(doc: EditorDocument): void {
    const i = this.docs.indexOf(doc);
    if (i < 0) return;
    this.docs.splice(i, 1);
    for (const u of this.unsub.get(doc) ?? []) u();
    this.unsub.delete(doc);
    if (this.active === doc) this.setActive(this.docs[Math.min(i, this.docs.length - 1)] ?? null);
    this.events.emit('docs', undefined);
  }

  setActive(doc: EditorDocument | null): void {
    if (this.active === doc) return;
    this.playback.pause();
    if (this.active) this.active.lastTime = this.playback.time;
    this.active = doc;
    this.events.emit('active', doc);
    if (doc && doc.lastTime !== null) this.seek(doc.lastTime);
  }

  updateSettings(patch: Partial<Settings>): void {
    Object.assign(this.settings, patch);
    saveSettings(this.settings);
    if ('musicVolume' in patch || 'hitVolume' in patch) this.playback.setVolumes(this.settings.musicVolume, this.settings.hitVolume);
    if ('playbackSpeed' in patch) this.playback.setSpeed(this.settings.playbackSpeed);
    // 色を先に切り替えてから、各画面に描き直してもらう
    if ('theme' in patch) applyTheme(this.settings.theme);
    this.events.emit('settings', this.settings);
  }

  /** 隣のタブ（開いている譜面）に切り替える */
  switchDoc(dir: -1 | 1): void {
    if (this.docs.length < 2) return;
    const i = this.active ? this.docs.indexOf(this.active) : -1;
    this.setActive(this.docs[(i + dir + this.docs.length) % this.docs.length]);
  }

  toast(text: string, kind: Toast['kind'] = 'info'): void {
    this.events.emit('toast', { text, kind });
  }

  seek(time: number): void {
    this.playback.seek(time);
  }

  /** テキストのカーソル位置へ再生位置を移す */
  seekToCursor(doc: EditorDocument | null = this.active): void {
    if (!doc) return;
    const t = this.timing(doc);
    if (!t) return;
    const head = doc.state.selection.main.head;
    const line = doc.state.doc.lineAt(head);
    const time = timeAtPosition(t, doc.lines, line.number - 1, head - line.from, doc.branch);
    if (time !== null) this.seek(time);
  }

  changeSpeed(delta: number): void {
    const v = Math.round((this.settings.playbackSpeed + delta) * 100) / 100;
    this.updateSettings({ playbackSpeed: Math.max(0.1, Math.min(4, v)) });
  }

  changeScrollRate(delta: number): void {
    const v = Math.round((this.settings.previewScrollRate + delta) * 100) / 100;
    this.updateSettings({ previewScrollRate: Math.max(0.1, Math.min(8, v)) });
  }

  courseLabel(doc: EditorDocument | null = this.active): string {
    if (!doc) return '';
    const sec = doc.parsed.sections[doc.sectionIndex];
    if (!sec) return '';
    let s = DIFFICULTY_LABELS_JA[sec.difficulty] ?? sec.courseValue;
    if (sec.charts.length > 1) s += ` (${doc.chartIndex + 1}P)`;
    const t = this.timing(doc);
    if (t?.hasBranches) s += ` ${BRANCH_NAMES[doc.branch]}`;
    return s;
  }

  private playbackSource(): PlaybackSource | null {
    const doc = this.active;
    const t = this.timing(doc);
    if (!doc || !t) return null;
    this.lastOffset = t.offsetMs;
    const playback = this.playback;
    return {
      notes: t.notes,
      branchMask: 1 << doc.branch,
      offsetMs: t.offsetMs,
      music: doc.audioBuffer,
      endTime: t.endTime,
      get beats() {
        return playback.metronome ? laneModel(t, doc.branch).beats : undefined;
      },
    };
  }
}
