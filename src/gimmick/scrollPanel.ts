/**
 * 「スクロール」のウィンドウ。ノーツごとの見た目の速さ（BPM × SCROLL など）のグラフ。
 * グラフをクリックすると、その時刻へ移る。
 */
import type { Workspace } from '../editor/workspace';
import { ScrollMode, type TimedChart } from '../core/timing';
import { formatTime } from '../editor/query';
import { scrollSeries, type ScrollPoint, type ScrollSeries } from './scrollGraph';
import { num, scrollText } from './scrollOps';
import { themeColor } from '../ui/themeColors';

type View = 'visual' | 'scroll' | 'bpm';

const MODE_NAMES: Record<ScrollMode, string> = {
  [ScrollMode.Normal]: 'ふつう',
  [ScrollMode.BM]: 'BMSCROLL',
  [ScrollMode.HB]: 'HBSCROLL',
};

export class ScrollPanel {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly summary: HTMLElement;
  private readonly hoverInfo: HTMLElement;
  private view: View = 'visual';
  private w = 0;
  private h = 0;
  private dpr = 1;
  private queued = false;
  private looping = false;
  private hoverX = -1;

  private readonly padL = 40;
  private readonly padB = 16;

  constructor(private readonly ws: Workspace) {
    this.element = document.createElement('div');
    this.element.className = 'density-panel';

    const bar = document.createElement('div');
    bar.className = 'density-bar';
    const viewSel = document.createElement('select');
    viewSel.title = 'グラフの種類';
    for (const [v, label] of [
      ['visual', '見た目の速さ'],
      ['scroll', 'SCROLL'],
      ['bpm', 'BPM'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      viewSel.append(o);
    }
    viewSel.value = this.view;
    viewSel.addEventListener('change', () => {
      this.view = viewSel.value as View;
      viewSel.blur();
      this.lastSummaryKey = '';
      this.invalidate();
    });
    this.hoverInfo = document.createElement('span');
    this.hoverInfo.className = 'density-hover';
    bar.append('グラフ ', viewSel, this.hoverInfo);
    bar.title = '見た目の速さ＝そのノーツが流れる速さを BPM に直した値（ふつうは BPM × SCROLL）。同じ値なら同じ速さで流れます';

    this.summary = document.createElement('div');
    this.summary.className = 'density-summary';

    const wrap = document.createElement('div');
    wrap.className = 'density-canvas';
    this.canvas = document.createElement('canvas');
    wrap.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;

    this.element.append(bar, this.summary, wrap);

    new ResizeObserver(() => this.resize()).observe(wrap);
    const redraw = () => this.invalidate();
    ws.events.on('active', redraw);
    ws.events.on('change', redraw);
    ws.events.on('course', redraw);
    ws.events.on('settings', redraw);
    ws.playback.events.on('seek', redraw);
    ws.playback.events.on('state', (p) => (p ? this.loop() : this.invalidate()));

    this.canvas.addEventListener('pointerdown', (e) => {
      const t = this.timeOfX(this.px(e));
      if (t !== null) ws.seek(t);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      this.hoverX = this.px(e);
      this.invalidate();
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverX = -1;
      this.invalidate();
    });
  }

  private px(e: PointerEvent) {
    return e.clientX - this.canvas.getBoundingClientRect().left;
  }

  private current(): { t: TimedChart; s: ScrollSeries; branch: number } | null {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return null;
    return { t, s: scrollSeries(t, doc.branch), branch: doc.branch };
  }

  private resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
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
    let last = 0;
    const step = (now: number) => {
      if (now - last > 66) {
        last = now;
        this.draw();
      }
      if (this.ws.playback.isPlaying) requestAnimationFrame(step);
      else {
        this.looping = false;
        this.draw();
      }
    };
    requestAnimationFrame(step);
  }

  private range(t: TimedChart, s: ScrollSeries): [number, number] {
    const first = s.points.length ? s.points[0].time : 0;
    const last = s.points.length ? s.points[s.points.length - 1].time : 0;
    return [Math.min(0, first), Math.max(t.endTime, last) + 500];
  }

  private timeOfX(x: number): number | null {
    const cur = this.current();
    if (!cur) return null;
    const [t0, t1] = this.range(cur.t, cur.s);
    const f = (x - this.padL) / Math.max(1, this.w - this.padL - 4);
    if (f < 0 || f > 1) return null;
    return t0 + f * (t1 - t0);
  }

  private value(p: ScrollPoint): number {
    if (this.view === 'scroll') return p.scrollIm === 0 ? p.scroll : Math.hypot(p.scroll, p.scrollIm) * (p.scroll < 0 ? -1 : 1);
    if (this.view === 'bpm') return p.bpm;
    return p.visual;
  }

  private draw() {
    if (this.w <= 1) return;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = themeColor('--canvas-bg', '#16171c');
    ctx.fillRect(0, 0, this.w, this.h);
    const cur = this.current();
    if (!cur) {
      this.summary.textContent = '';
      this.hoverInfo.textContent = '';
      return;
    }
    const { t, s } = cur;
    this.updateSummary(s);
    const pts = s.points;
    const gw = Math.max(1, this.w - this.padL - 4);
    const top = 8;
    const gh = Math.max(1, this.h - this.padB - top - 4);
    let lo = 0;
    let hi = 0;
    for (const p of pts) {
      const v = this.value(p);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi - lo < 1e-9) hi = lo + 1;
    const span = hi - lo;
    hi += span * 0.06;
    if (lo < 0) lo -= span * 0.06;
    const y = (v: number) => top + gh - ((v - lo) / (hi - lo)) * gh;
    const [t0, t1] = this.range(t, s);
    const xOf = (time: number) => this.padL + ((time - t0) / (t1 - t0)) * gw;

    // 目盛り
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    const step = niceStep((hi - lo) / 4);
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.fillStyle = Math.abs(v) < step * 1e-6 ? themeColor('--grid-strong', 'rgba(255,255,255,0.35)') : themeColor('--grid-line', 'rgba(255,255,255,0.08)');
      ctx.fillRect(this.padL, yy, gw, 1);
      ctx.fillStyle = themeColor('--canvas-text2', '#9a9aa8');
      ctx.fillText(num(Math.abs(v) < step * 1e-6 ? 0 : v, 2), this.padL - 4, yy);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tick = (t1 - t0) / 1000 > 240 ? 60000 : 30000;
    for (let tm = Math.ceil(t0 / tick) * tick; tm <= t1; tm += tick) {
      const xx = Math.round(xOf(tm)) + 0.5;
      ctx.fillStyle = themeColor('--grid-line', 'rgba(255,255,255,0.06)');
      ctx.fillRect(xx, top, 1, gh);
      ctx.fillStyle = themeColor('--canvas-text2', '#9a9aa8');
      ctx.fillText(formatTime(tm).replace(/\.\d+$/, ''), xx, top + gh + 3);
    }
    // 区間ループ
    const loop = this.ws.playback.loop;
    if (loop) {
      ctx.fillStyle = 'rgba(120,220,120,0.12)';
      ctx.fillRect(xOf(loop.start), top, xOf(loop.end) - xOf(loop.start), gh);
    }
    // 線（ノーツからノーツまで、値が変わるところで段になる）
    ctx.strokeStyle = 'rgba(67,185,212,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const xx = xOf(p.time);
      const yy = y(this.value(p));
      if (i === 0) ctx.moveTo(xx, yy);
      else {
        ctx.lineTo(xx, y(this.value(pts[i - 1])));
        ctx.lineTo(xx, yy);
      }
    });
    ctx.stroke();
    // 点：逆走は赤、縦（複素数）は紫、HB/BM は緑
    for (const p of pts) {
      const v = this.value(p);
      ctx.fillStyle = p.scrollIm !== 0 ? '#c38cff' : v < 0 || p.scroll < 0 ? '#ff6a5a' : p.mode !== ScrollMode.Normal ? '#7fd67f' : '#43b9d4';
      ctx.fillRect(Math.round(xOf(p.time)) - 1, Math.round(y(v)) - 1, 3, 3);
    }
    // 再生位置
    const px = Math.round(xOf(this.ws.playback.time)) + 0.5;
    ctx.fillStyle = themeColor('--playhead', '#ffe14a');
    ctx.fillRect(px, top, 1, gh);
    // マウスにいちばん近いノーツ
    let hover = '';
    if (this.hoverX >= this.padL && this.hoverX < this.padL + gw && pts.length) {
      const time = t0 + ((this.hoverX - this.padL) / gw) * (t1 - t0);
      let lo2 = 0;
      let hi2 = pts.length - 1;
      while (lo2 < hi2) {
        const mid = (lo2 + hi2) >> 1;
        if (pts[mid].time < time) lo2 = mid + 1;
        else hi2 = mid;
      }
      let best = lo2;
      if (lo2 > 0 && Math.abs(pts[lo2 - 1].time - time) < Math.abs(pts[lo2].time - time)) best = lo2 - 1;
      const p = pts[best];
      if (Math.abs(xOf(p.time) - this.hoverX) < 12) {
        const sc = scrollText({ re: p.scroll, im: p.scrollIm });
        const how = p.mode === ScrollMode.Normal ? `BPM ${num(p.bpm)} × SCROLL ${sc}` : `${MODE_NAMES[p.mode]}・BPM ${num(p.bpm)}・SCROLL ${sc}`;
        hover = `${formatTime(p.time)}・小節 ${p.measureNo}　見た目 ${num(p.visual, 2)}（${how}）`;
        ctx.strokeStyle = themeColor('--canvas-text', '#fff');
        ctx.strokeRect(Math.round(xOf(p.time)) - 3.5, Math.round(y(this.value(p))) - 3.5, 7, 7);
      }
    }
    if (this.hoverInfo.textContent !== hover) this.hoverInfo.textContent = hover;
  }

  private lastSummaryKey = '';
  private updateSummary(s: ScrollSeries) {
    const doc = this.ws.active;
    const key = `${doc?.version}/${doc?.branch}/${doc?.sectionIndex}/${doc?.chartIndex}`;
    if (key === this.lastSummaryKey) return;
    this.lastSummaryKey = key;
    this.summary.replaceChildren();
    const add = (label: string, value: string) => {
      const sp = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = label;
      sp.append(b, ' ', value);
      this.summary.append(sp);
    };
    if (!s.points.length) {
      add('ノーツ', 'なし');
      return;
    }
    add('見た目の速さ', `${num(s.min, 2)} 〜 ${num(s.max, 2)}`);
    const rev = s.points.filter((p) => p.visual < 0 || p.scroll < 0).length;
    const vert = s.points.filter((p) => p.scrollIm !== 0).length;
    const hb = s.points.filter((p) => p.mode !== ScrollMode.Normal).length;
    if (rev) add('逆走', `${rev}個（赤）`);
    if (vert) add('縦の動き', `${vert}個（紫）`);
    if (hb) add('HB/BM', `${hb}個（緑）`);
  }
}

function niceStep(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, x))));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
