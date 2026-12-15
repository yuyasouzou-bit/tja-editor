/**
 * 「密度」のウィンドウ。1秒あたりのノーツ数のグラフと、ノーツ数などの統計、コースごとの一覧。
 * グラフをクリックすると、その時刻へ移る。
 */
import type { Workspace } from '../editor/workspace';
import type { TimedChart } from '../core/timing';
import { DIFFICULTY_LABELS_JA } from '../core/parser';
import { formatTime, measureAtTime } from '../editor/query';
import { densityStats, instantSeries, measureSeries, npsAt, type DensityStats } from './density';
import { themeColor } from '../ui/themeColors';

type View = 'instant' | 'second' | 'measure';

const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export class DensityPanel {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly summary: HTMLElement;
  private readonly hoverInfo: HTMLElement;
  private readonly table: HTMLElement;
  private readonly secondSel: HTMLSelectElement;
  private view: View = 'second';
  private w = 0;
  private h = 0;
  private dpr = 1;
  private queued = false;
  private looping = false;
  private hoverX = -1;
  private tableQueued = 0;

  constructor(private readonly ws: Workspace) {
    this.element = document.createElement('div');
    this.element.className = 'density-panel';

    const bar = document.createElement('div');
    bar.className = 'density-bar';
    const viewSel = document.createElement('select');
    viewSel.title = 'グラフの種類';
    for (const [v, label] of [
      ['instant', '瞬間'],
      ['second', '1秒ごと'],
      ['measure', '小節ごと'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      viewSel.append(o);
    }
    viewSel.value = this.view;
    viewSel.addEventListener('change', () => {
      this.view = viewSel.value as View;
      this.secondSel.style.display = this.view === 'second' ? '' : 'none';
      viewSel.blur();
      this.invalidate();
    });
    this.secondSel = document.createElement('select');
    this.secondSel.title = '「1秒ごと」の数え方';
    for (const [v, label] of [
      ['sliding', 'なめらか（前後0.5秒）'],
      ['bucket', '区切り（0秒から1秒ずつ）'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      this.secondSel.append(o);
    }
    this.secondSel.value = ws.settings.densitySecond;
    this.secondSel.addEventListener('change', () => {
      ws.updateSettings({ densitySecond: this.secondSel.value as 'sliding' | 'bucket' });
      this.secondSel.blur();
    });
    this.hoverInfo = document.createElement('span');
    this.hoverInfo.className = 'density-hover';
    bar.append('グラフ ', viewSel, this.secondSel, this.hoverInfo);

    this.summary = document.createElement('div');
    this.summary.className = 'density-summary';

    const wrap = document.createElement('div');
    wrap.className = 'density-canvas';
    this.canvas = document.createElement('canvas');
    wrap.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;

    this.table = document.createElement('div');
    this.table.className = 'density-table';

    this.element.append(bar, this.summary, wrap, this.table);

    new ResizeObserver(() => this.resize()).observe(wrap);
    const redraw = () => this.invalidate(true);
    ws.events.on('active', redraw);
    ws.events.on('change', redraw);
    ws.events.on('course', redraw);
    ws.events.on('settings', (s) => {
      this.secondSel.value = s.densitySecond;
      redraw();
    });
    ws.playback.events.on('seek', () => this.invalidate());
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

  private current(): { t: TimedChart; st: DensityStats; branch: number } | null {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return null;
    return { t, st: densityStats(t, doc.branch), branch: doc.branch };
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

  invalidate(full = false): void {
    if (full) this.queueTable();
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
      // グラフは細かく動かなくてよいので、1秒に15回くらい描く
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

  // ---------------------------------------------------------------- グラフ

  private range(t: TimedChart, st: DensityStats): [number, number] {
    const t0 = Math.min(0, st.firstTime);
    const t1 = Math.max(t.endTime, st.lastTime) + 500;
    return [t0, t1];
  }

  private readonly padL = 34;
  private readonly padB = 16;

  private timeOfX(x: number): number | null {
    const cur = this.current();
    if (!cur) return null;
    const [t0, t1] = this.range(cur.t, cur.st);
    const f = (x - this.padL) / Math.max(1, this.w - this.padL - 4);
    if (f < 0 || f > 1) return null;
    return t0 + f * (t1 - t0);
  }

  /** グラフの列ごとの値 */
  private columns(t: TimedChart, st: DensityStats, branch: number): Float64Array {
    const n = Math.max(1, this.w - this.padL - 4);
    const [t0, t1] = this.range(t, st);
    const dt = (t1 - t0) / n;
    const out = new Float64Array(n);
    if (this.view === 'instant') {
      const s = instantSeries(st);
      for (let i = 0; i < s.length; i += 2) {
        const c = Math.floor((s[i] - t0) / dt);
        if (c >= 0 && c < n && s[i + 1] > out[c]) out[c] = s[i + 1];
      }
    } else if (this.view === 'second') {
      const mode = this.ws.settings.densitySecond;
      for (let c = 0; c < n; c++) out[c] = npsAt(st, t0 + (c + 0.5) * dt, mode);
    } else {
      const ms = measureSeries(t, st, branch);
      let k = 0;
      for (let c = 0; c < n; c++) {
        const time = t0 + (c + 0.5) * dt;
        while (k + 1 < ms.length && ms[k + 1].start <= time) k++;
        const m = ms[k];
        out[c] = m && time >= m.start && time < m.end ? m.nps : 0;
      }
    }
    return out;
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
    const { t, st, branch } = cur;
    this.updateSummary(t, st, branch);
    const cols = this.columns(t, st, branch);
    const gw = cols.length;
    const gh = this.h - this.padB - 6;
    const top = 6;
    // 縦軸の最大（瞬間は飛び抜けた値で潰れないよう、上位0.5%は切る）
    let yMax = Math.max(1, st.max1s.count);
    if (this.view === 'instant') {
      const sorted = Array.from(cols).filter((v) => v > 0).sort((a, b) => a - b);
      if (sorted.length) yMax = Math.max(yMax, sorted[Math.floor((sorted.length - 1) * 0.995)]);
    } else for (const v of cols) if (v > yMax) yMax = v;
    yMax = niceCeil(yMax * 1.05);
    const y = (v: number) => top + gh - (Math.min(v, yMax) / yMax) * gh;

    // 目盛り
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    const step = niceStep(yMax / 4);
    for (let v = 0; v <= yMax + 1e-9; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.fillStyle = themeColor('--grid-line', 'rgba(255,255,255,0.08)');
      ctx.fillRect(this.padL, yy, gw, 1);
      ctx.fillStyle = themeColor('--canvas-text2', '#9a9aa8');
      ctx.fillText(String(Math.round(v * 10) / 10), this.padL - 4, yy);
    }
    const [t0, t1] = this.range(t, st);
    const xOf = (time: number) => this.padL + ((time - t0) / (t1 - t0)) * gw;
    // 時間の目盛り（30秒ごと）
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
    // 最大の1秒
    if (st.max1s.count > 0) {
      const xa = xOf(st.max1s.start);
      const xb = xOf(st.max1s.start + 1000);
      ctx.fillStyle = 'rgba(242,73,46,0.18)';
      ctx.fillRect(xa, top, Math.max(2, xb - xa), gh);
    }
    // 値
    ctx.fillStyle = this.view === 'instant' ? 'rgba(242,120,46,0.85)' : 'rgba(67,185,212,0.85)';
    for (let c = 0; c < gw; c++) {
      const v = cols[c];
      if (v <= 0) continue;
      const yy = y(v);
      ctx.fillRect(this.padL + c, yy, 1, top + gh - yy);
    }
    // 区間ループ
    const loop = this.ws.playback.loop;
    if (loop) {
      ctx.fillStyle = 'rgba(120,220,120,0.12)';
      ctx.fillRect(xOf(loop.start), top, xOf(loop.end) - xOf(loop.start), gh);
    }
    // 再生位置
    const px = Math.round(xOf(this.ws.playback.time)) + 0.5;
    ctx.fillStyle = themeColor('--playhead', '#ffe14a');
    ctx.fillRect(px, top, 1, gh);
    // マウスの位置の値
    let hover = '';
    if (this.hoverX >= this.padL && this.hoverX < this.padL + gw) {
      const c = Math.floor(this.hoverX - this.padL);
      const time = t0 + ((c + 0.5) / gw) * (t1 - t0);
      const m = measureAtTime(t, time, branch);
      hover = `${formatTime(time)}${m ? `・小節 ${m.measureNo}` : ''}　${fmt1(cols[c])} 個/秒`;
      ctx.fillStyle = themeColor('--grid-strong', 'rgba(255,255,255,0.4)');
      ctx.fillRect(this.padL + c, top, 1, gh);
    }
    if (this.hoverInfo.textContent !== hover) this.hoverInfo.textContent = hover;
  }

  private lastSummaryKey = '';
  private updateSummary(t: TimedChart, st: DensityStats, branch: number) {
    const key = `${this.ws.active?.version}/${branch}/${this.ws.active?.sectionIndex}/${this.ws.active?.chartIndex}`;
    if (key === this.lastSummaryKey) return;
    this.lastSummaryKey = key;
    const m = st.max1s.count ? measureAtTime(t, st.max1s.start, branch) : null;
    this.summary.replaceChildren();
    const add = (label: string, value: string) => {
      const s = document.createElement('span');
      s.innerHTML = `<b></b> `;
      s.firstChild!.textContent = label;
      s.append(value);
      this.summary.append(s);
    };
    add('コンボ', `${st.combo}（ドン ${st.don}・カッ ${st.ka}・大ドン ${st.donBig}・大カッ ${st.kaBig}${st.otherCombo ? `・その他 ${st.otherCombo}` : ''}）`);
    add('連打', `${st.rolls}本・合計 ${st.rollSeconds.toFixed(2)}秒`);
    add('風船', `${st.balloons}個・${st.balloonHits}打`);
    add('平均', `${fmt1(st.avgNps)} 個/秒`);
    if (st.max1s.count) {
      const b = document.createElement('button');
      b.className = 'linkish';
      b.title = 'その位置へ移る';
      b.textContent = `${st.max1s.count} 個/秒（${formatTime(st.max1s.start)}〜${m ? `・小節 ${m.measureNo}` : ''}）`;
      b.addEventListener('click', () => this.ws.seek(st.max1s.start));
      const s = document.createElement('span');
      const lb = document.createElement('b');
      lb.textContent = '最大';
      s.append(lb, ' ', b);
      this.summary.append(s);
    }
  }

  // ---------------------------------------------------------------- コースの一覧

  private queueTable() {
    clearTimeout(this.tableQueued);
    this.tableQueued = window.setTimeout(() => this.renderTable(), 300);
  }

  private renderTable() {
    const doc = this.ws.active;
    this.table.replaceChildren();
    if (!doc) return;
    const p = doc.parsed;
    const tbl = document.createElement('table');
    tbl.innerHTML = '<thead><tr><th>コース</th><th>★</th><th>コンボ</th><th>最大(1秒)</th><th>平均</th><th>連打(秒)</th><th>風船</th></tr></thead>';
    const body = document.createElement('tbody');
    p.sections.forEach((sec, si) => {
      sec.charts.forEach((_, ci) => {
        const t = doc.timingFor(si, ci, this.ws.settings.compat);
        if (!t) return;
        const br = t.hasBranches ? 2 : 0;
        const st = densityStats(t, br);
        const tr = document.createElement('tr');
        if (si === doc.sectionIndex && ci === doc.chartIndex) tr.className = 'on';
        const level = sec.headers.find((h) => h.key.toUpperCase() === 'LEVEL')?.value ?? '';
        const name = (DIFFICULTY_LABELS_JA[sec.difficulty] ?? sec.courseValue) + (sec.charts.length > 1 ? ` ${ci + 1}P` : '') + (t.hasBranches ? '（達人）' : '');
        for (const v of [name, level, String(st.combo), String(st.max1s.count), fmt1(st.avgNps), st.rollSeconds.toFixed(2), String(st.balloons)]) {
          const td = document.createElement('td');
          td.textContent = v;
          tr.append(td);
        }
        tr.title = 'このコースを表示する';
        tr.addEventListener('click', () => doc.setCourse(si, ci));
        body.append(tr);
      });
    });
    tbl.append(body);
    this.table.append(tbl);
  }
}

function niceStep(x: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, x))));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

function niceCeil(x: number): number {
  const s = niceStep(x / 4);
  return Math.ceil(x / s) * s;
}
