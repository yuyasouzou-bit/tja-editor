/**
 * 「運手」のウィンドウ。色の切り替わり（ドカ・カド）の数と、小節ごとの色の割合マップ。
 * マップや表をクリックすると、その小節へ移る。
 */
import type { Workspace } from '../editor/workspace';
import type { TimedChart } from '../core/timing';
import { DIFFICULTY_LABELS_JA } from '../core/parser';
import { formatTime } from '../editor/query';
import { STREAM_GAP_LABELS, donRatio, handStats, topChangeMeasures, type HandStats, type MeasureColor, type StreamGap } from './hands';
import { themeColor } from '../ui/themeColors';

const pct = (v: number) => `${Math.round(v * 100)}%`;

export class HandsPanel {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly summary: HTMLElement;
  private readonly hoverInfo: HTMLElement;
  private readonly tables: HTMLElement;
  private readonly gapSel: HTMLSelectElement;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private queued = false;
  private looping = false;
  private hoverX = -1;
  private tableQueued = 0;

  constructor(private readonly ws: Workspace) {
    this.element = document.createElement('div');
    this.element.className = 'density-panel hands-panel';

    const bar = document.createElement('div');
    bar.className = 'density-bar';
    this.gapSel = document.createElement('select');
    this.gapSel.title = 'となりのノーツとの間がこの長さ以下なら、つながっているとみなす';
    for (const [v, label] of STREAM_GAP_LABELS) {
      const o = document.createElement('option');
      o.value = String(v);
      o.textContent = label;
      this.gapSel.append(o);
    }
    this.gapSel.value = String(ws.settings.handGap);
    this.gapSel.addEventListener('change', () => {
      ws.updateSettings({ handGap: Number(this.gapSel.value) as StreamGap });
      this.gapSel.blur();
    });
    this.hoverInfo = document.createElement('span');
    this.hoverInfo.className = 'density-hover';
    bar.append('つながり ', this.gapSel, this.hoverInfo);

    this.summary = document.createElement('div');
    this.summary.className = 'density-summary';

    const wrap = document.createElement('div');
    wrap.className = 'density-canvas';
    this.canvas = document.createElement('canvas');
    wrap.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;

    this.tables = document.createElement('div');
    this.tables.className = 'density-table hands-tables';

    this.element.append(bar, this.summary, wrap, this.tables);

    new ResizeObserver(() => this.resize()).observe(wrap);
    const redraw = () => this.invalidate(true);
    ws.events.on('active', redraw);
    ws.events.on('change', redraw);
    ws.events.on('course', redraw);
    ws.events.on('settings', (s) => {
      this.gapSel.value = String(s.handGap);
      redraw();
    });
    ws.playback.events.on('seek', () => this.invalidate());
    ws.playback.events.on('state', (p) => (p ? this.loop() : this.invalidate()));

    this.canvas.addEventListener('pointerdown', (e) => {
      const m = this.measureAtX(this.px(e));
      if (m) ws.seek(m.start);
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

  private current(): { t: TimedChart; st: HandStats; branch: number } | null {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return null;
    return { t, st: handStats(t, doc.branch, this.ws.settings.handGap), branch: doc.branch };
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
    if (full) this.queueTables();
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

  // ---------------------------------------------------------------- マップ

  private readonly padL = 34;

  private range(t: TimedChart, st: HandStats): [number, number] {
    const last = st.measures.length ? st.measures[st.measures.length - 1].end : 0;
    return [Math.min(0, st.measures[0]?.start ?? 0), Math.max(t.endTime, last) + 500];
  }

  private measureAtX(x: number): MeasureColor | null {
    const cur = this.current();
    if (!cur) return null;
    const [t0, t1] = this.range(cur.t, cur.st);
    const gw = Math.max(1, this.w - this.padL - 4);
    const f = (x - this.padL) / gw;
    if (f < 0 || f > 1) return null;
    const time = t0 + f * (t1 - t0);
    return cur.st.measures.find((m) => time >= m.start && time < m.end) ?? null;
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
    const { t, st } = cur;
    this.updateSummary(st);
    const gw = Math.max(1, this.w - this.padL - 4);
    const [t0, t1] = this.range(t, st);
    const xOf = (time: number) => this.padL + ((time - t0) / (t1 - t0)) * gw;
    const top = 6;
    const bottom = this.h - 4;
    const total = bottom - top;
    const colorH = Math.max(10, Math.round(total * 0.6));
    const chTop = top + colorH + 8;
    const chH = Math.max(6, bottom - chTop);
    const fg2 = themeColor('--fg2', '#9a9aa8');
    const don = themeColor('--note-don', '#f2492e');
    const ka = themeColor('--note-ka', '#43b9d4');

    // 左の見出し
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fg2;
    ctx.fillText('色', this.padL - 6, top + colorH / 2);
    ctx.fillText('切替', this.padL - 6, chTop + chH / 2);
    ctx.fillStyle = themeColor('--grid-line', 'rgba(255,255,255,0.08)');
    ctx.fillRect(this.padL, top + colorH / 2, gw, 1);

    let maxCount = 1;
    let maxCh = 1;
    for (const m of st.measures) {
      maxCount = Math.max(maxCount, m.don + m.ka);
      maxCh = Math.max(maxCh, m.pairs.dk + m.pairs.kd);
    }
    let hoverM: MeasureColor | null = null;
    const hoverTime = this.hoverX >= this.padL && this.hoverX < this.padL + gw ? t0 + ((this.hoverX - this.padL) / gw) * (t1 - t0) : null;
    for (const m of st.measures) {
      const xa = xOf(m.start);
      const xb = xOf(m.end);
      const w = Math.max(1, xb - xa - (xb - xa > 3 ? 1 : 0));
      if (hoverTime !== null && hoverTime >= m.start && hoverTime < m.end) hoverM = m;
      const r = donRatio(m);
      if (r !== null) {
        // ノーツが少ない小節は薄く
        ctx.globalAlpha = 0.35 + 0.65 * ((m.don + m.ka) / maxCount);
        const dh = colorH * r;
        ctx.fillStyle = don;
        ctx.fillRect(xa, top + colorH - dh, w, dh);
        ctx.fillStyle = ka;
        ctx.fillRect(xa, top, w, colorH - dh);
        ctx.globalAlpha = 1;
      }
      const ch = m.pairs.dk + m.pairs.kd;
      if (ch > 0) {
        const hh = (ch / maxCh) * chH;
        ctx.fillStyle = 'rgba(240,190,60,0.9)';
        ctx.fillRect(xa, chTop + chH - hh, w, hh);
      }
    }
    // 区間ループ
    const loop = this.ws.playback.loop;
    if (loop) {
      ctx.fillStyle = 'rgba(120,220,120,0.15)';
      ctx.fillRect(xOf(loop.start), top, xOf(loop.end) - xOf(loop.start), bottom - top);
    }
    // 再生位置
    const px = Math.round(xOf(this.ws.playback.time)) + 0.5;
    ctx.fillStyle = themeColor('--playhead', '#ffe14a');
    ctx.fillRect(px, top, 1, bottom - top);
    // マウスの位置の小節
    let hover = '';
    if (hoverM) {
      const m = hoverM;
      ctx.strokeStyle = themeColor('--grid-strong', 'rgba(255,255,255,0.7)');
      ctx.strokeRect(Math.round(xOf(m.start)) + 0.5, top + 0.5, Math.max(1, xOf(m.end) - xOf(m.start) - 1), bottom - top - 1);
      const r = donRatio(m);
      hover =
        `小節 ${m.measureNo}（${formatTime(m.start)}）　ドン ${m.don}・カッ ${m.ka}` +
        (r !== null ? `（ドン ${pct(r)}）` : '') +
        `　ドカ ${m.pairs.dk}・カド ${m.pairs.kd}`;
    }
    if (this.hoverInfo.textContent !== hover) this.hoverInfo.textContent = hover;
  }

  private lastSummaryKey = '';
  private updateSummary(st: HandStats) {
    const doc = this.ws.active;
    const key = `${doc?.version}/${doc?.branch}/${doc?.sectionIndex}/${doc?.chartIndex}/${this.ws.settings.handGap}`;
    if (key === this.lastSummaryKey) return;
    this.lastSummaryKey = key;
    this.summary.replaceChildren();
    const add = (label: string, value: string | HTMLElement) => {
      const s = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = label;
      s.append(b, ' ', value);
      this.summary.append(s);
    };
    const n = st.don + st.ka;
    add('色', n ? `ドン ${st.don}（${pct(st.don / n)}）・カッ ${st.ka}（${pct(st.ka / n)}）${st.purple ? `・紫 ${st.purple}` : ''}` : 'ノーツなし');
    const p = st.pairs;
    add('つながりの中', `ドカ ${p.dk}・カド ${p.kd}・ドド ${p.dd}・カカ ${p.kk}`);
    add('切り替わり', `${p.dk + p.kd} 回（${pct(st.changeRate)}）`);
    if (st.longest) {
      const b = document.createElement('button');
      b.className = 'linkish';
      b.title = 'その位置へ移る';
      const s = st.longest;
      b.textContent = `${s.count} 個・切り替わり ${s.changes} 回（小節 ${s.measureNo}）`;
      b.addEventListener('click', () => this.ws.seek(s.start));
      add('いちばん長いつながり', b);
    }
    if (st.longestSameColor) {
      const s = st.longestSameColor;
      const b = document.createElement('button');
      b.className = 'linkish';
      b.title = 'その位置へ移る';
      b.textContent = `${s.color === 'don' ? 'ドン' : 'カッ'} ${s.count} 個（小節 ${s.measureNo}）`;
      b.addEventListener('click', () => this.ws.seek(s.start));
      add('同じ色の連続', b);
    }
  }

  // ---------------------------------------------------------------- 表

  private queueTables() {
    clearTimeout(this.tableQueued);
    this.tableQueued = window.setTimeout(() => this.renderTables(), 300);
  }

  private renderTables() {
    const doc = this.ws.active;
    this.tables.replaceChildren();
    if (!doc) return;
    const t = this.ws.timing(doc);
    const gap = this.ws.settings.handGap;
    if (t) {
      const st = handStats(t, doc.branch, gap);
      const top = topChangeMeasures(st, 10);
      const tbl = document.createElement('table');
      tbl.innerHTML = '<thead><tr><th>切り替わりの多い小節</th><th>ドカ</th><th>カド</th><th>ドン</th><th>カッ</th></tr></thead>';
      const body = document.createElement('tbody');
      for (const m of top) {
        const tr = document.createElement('tr');
        for (const v of [`小節 ${m.measureNo}（${formatTime(m.start)}）`, m.pairs.dk, m.pairs.kd, m.don, m.ka]) {
          const td = document.createElement('td');
          td.textContent = String(v);
          tr.append(td);
        }
        tr.title = 'この小節へ移る';
        tr.addEventListener('click', () => this.ws.seek(m.start));
        body.append(tr);
      }
      if (!top.length) {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td colspan="5">色の切り替わりはありません</td>';
        body.append(tr);
      }
      tbl.append(body);
      this.tables.append(tbl);
    }

    // コースごとの比較
    const p = doc.parsed;
    const tbl = document.createElement('table');
    tbl.innerHTML = '<thead><tr><th>コース</th><th>ドン</th><th>カッ</th><th>ドカ</th><th>カド</th><th>切り替わり</th><th>最長</th></tr></thead>';
    const body = document.createElement('tbody');
    p.sections.forEach((sec, si) => {
      sec.charts.forEach((_, ci) => {
        const tc = doc.timingFor(si, ci, this.ws.settings.compat);
        if (!tc) return;
        const br = tc.hasBranches ? 2 : 0;
        const st = handStats(tc, br, gap);
        const n = st.don + st.ka;
        const tr = document.createElement('tr');
        if (si === doc.sectionIndex && ci === doc.chartIndex) tr.className = 'on';
        const name = (DIFFICULTY_LABELS_JA[sec.difficulty] ?? sec.courseValue) + (sec.charts.length > 1 ? ` ${ci + 1}P` : '') + (tc.hasBranches ? '（達人）' : '');
        for (const v of [name, n ? pct(st.don / n) : '-', n ? pct(st.ka / n) : '-', st.pairs.dk, st.pairs.kd, pct(st.changeRate), st.longest?.count ?? 0]) {
          const td = document.createElement('td');
          td.textContent = String(v);
          tr.append(td);
        }
        tr.title = 'このコースを表示する';
        tr.addEventListener('click', () => doc.setCourse(si, ci));
        body.append(tr);
      });
    });
    tbl.append(body);
    this.tables.append(tbl);
  }
}
