/**
 * 動画プレビューのウィンドウ（canvas）。
 * 再生中は毎フレーム描き直し、止まっているときは変化があったときだけ描く。
 */
import type { Workspace } from '../editor/workspace';
import { PreviewRenderer } from './renderer';
import type { TrialView } from '../play/trialMode';

export class PreviewPanel {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly renderer = new PreviewRenderer();
  private w = 0;
  private h = 0;
  private dpr = 1;
  private queued = false;
  private looping = false;
  /** 試し打ちの表示（main.ts がつなぐ） */
  trialView: () => TrialView | null = () => null;

  constructor(private readonly ws: Workspace) {
    this.element = document.createElement('div');
    this.element.className = 'preview-panel';
    this.element.tabIndex = 0;
    this.element.setAttribute('aria-label', 'プレビュー（スペースで再生）');
    this.canvas = document.createElement('canvas');
    this.element.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;

    new ResizeObserver(() => this.resize()).observe(this.element);
    const redraw = () => this.invalidate();
    ws.events.on('active', redraw);
    ws.events.on('change', redraw);
    ws.events.on('course', redraw);
    ws.events.on('settings', redraw);
    ws.playback.events.on('seek', redraw);
    ws.playback.events.on('speed', redraw);
    ws.playback.events.on('state', (p) => (p ? this.loop() : this.invalidate()));
    // クリックでフォーカス（スペースで再生できるように）
    this.element.addEventListener('pointerdown', () => this.element.focus());
    // ホイールで再生位置を動かす（止まっているとき）
    this.element.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const t = ws.timing();
        const bpm = t?.initialBpm ?? 120;
        const beatMs = 60000 / bpm;
        const step = (e.deltaY !== 0 ? Math.sign(e.deltaY) : Math.sign(e.deltaX)) * beatMs * (e.shiftKey ? 4 : 1);
        ws.seek(ws.playback.time + step);
      },
      { passive: false },
    );
  }

  focus(): void {
    this.element.focus();
  }

  private resize() {
    const r = this.element.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, Math.floor(r.width));
    this.h = Math.max(1, Math.floor(r.height));
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.draw();
  }

  invalidate(): void {
    if (this.queued || this.looping) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  private loop() {
    if (this.looping) return;
    this.looping = true;
    const step = () => {
      this.draw();
      if (this.ws.playback.isPlaying) requestAnimationFrame(step);
      else this.looping = false;
    };
    requestAnimationFrame(step);
  }

  private draw() {
    if (this.w === 0) return;
    const ws = this.ws;
    const doc = ws.active;
    const t = ws.timing(doc);
    this.renderer.draw(this.ctx, this.w, this.h, this.dpr, t, {
      time: ws.playback.time,
      branch: doc?.branch ?? 0,
      compat: t?.compat ?? 'oos',
      scrollRate: ws.settings.previewScrollRate,
      showPassedNotes: ws.settings.showPassedNotes,
      playbackSpeed: ws.playback.speed,
      playing: ws.playback.isPlaying,
      courseLabel: ws.courseLabel(doc),
      dark: true,
      trial: this.trialView(),
    });
  }
}
