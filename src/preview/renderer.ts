/**
 * 動画プレビューの描画（ゲーム画面のように流れる）。
 *
 * ノーツの位置は OpenTaiko 0.7 の NotesManager.GetNoteXY / CTja.UpdateScrolledChipPosition
 * （MIT License, Copyright (c) 2021 0auBSQ）と同じ式で計算する:
 * - 通常(#NMSCROLL): 4拍の数 = (ノーツの時刻 − 今) × BPM / 240000 × SCROLL
 * - #HBSCROLL     : 4拍の数 = (ノーツの拍 − 今の拍) / 16 × SCROLL
 * - #BMSCROLL     : 4拍の数 = (ノーツの拍 − 今の拍) / 16
 * - 4拍 = 960px（1280×720 の画面のとき）。判定枠は x=414。
 * - 連打の終わりは、OpenTaiko/TJAP3 互換では連打の頭の BPM・SCROLL で動く。
 */
import { NoteKind, isBalloonLike, isBigNote, isDrumroll } from '../core/notes';
import { ScrollMode, beatAt, type CompatMode, type TimedChart, type TimedNote } from '../core/timing';
import { stateAtTime, formatTime } from '../editor/query';
import { PX_PER_4BEATS, scrollOffset } from './position';
import { isMissable } from '../play/trial';
import type { TrialView } from '../play/trialMode';
import { darken, themeColor, themeStamp } from '../ui/themeColors';

export interface PreviewOptions {
  time: number;
  branch: number;
  compat: CompatMode;
  /** 見た目だけのスクロール倍率（[ ] キー） */
  scrollRate: number;
  showPassedNotes: boolean;
  playbackSpeed: number;
  playing: boolean;
  courseLabel: string;
  /** 試し打ち中なら、その判定（叩いたノーツを消し、判定を出す） */
  trial?: TrialView | null;
}

const BASE_W = 1280;
const JUDGE_X = 414;
const LANE_H = 196;
const R_SMALL = 41;
const R_BIG = 62;

/** 色。ドン・カッ・連打・風船はテーマ（styles.css の変数）で変わる */
const COLORS = {
  get don() {
    return themeColor('--note-don', '#f2492e');
  },
  get ka() {
    return themeColor('--note-ka', '#43b9d4');
  },
  get roll() {
    return themeColor('--note-roll', '#f6c018');
  },
  get balloon() {
    return themeColor('--note-balloon', '#f57f17');
  },
  kusudama: '#e8a020',
  kadon: '#a35be0',
  bomb: '#3a3a3a',
  fuse: '#6a3fa0',
  adlib: 'rgba(200,200,200,0.35)',
  unknown: '#888',
};

type SpriteKey = string;

export class PreviewRenderer {
  private sprites = new Map<SpriteKey, HTMLCanvasElement>();
  private spriteScale = -1;
  private spriteStamp = -1;

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, t: TimedChart | null, o: PreviewOptions): void {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = themeColor('--pv-bg', '#15161b');
    ctx.fillRect(0, 0, w, h);
    // 画面の大きさ: 横幅を 1280 とみなす。縦が足りなければ縦に合わせる
    const s = Math.max(0.15, Math.min(w / BASE_W, (h * 0.62) / LANE_H));
    if (s !== this.spriteScale || themeStamp() !== this.spriteStamp) {
      this.sprites.clear();
      this.spriteScale = s;
      this.spriteStamp = themeStamp();
    }
    const cy = Math.round(h * 0.5);
    const laneH = LANE_H * s;
    // 判定枠は左寄せ（ゲームの位置 414/1280 より右には置かず、横に広い画面でも左の端の近くに置く）
    const judgeX = Math.max(R_BIG * s + 16, Math.min(JUDGE_X * s, w * 0.1));
    const laneTop = cy - laneH / 2;
    const branch = o.branch;
    const st = t ? stateAtTime(t, o.time, branch) : null;

    // レーン
    ctx.fillStyle = st?.gogo ? themeColor('--pv-lane-gogo', '#4a1e22') : themeColor('--pv-lane', '#2a2b31');
    ctx.fillRect(0, laneTop, w, laneH);
    ctx.fillStyle = themeColor('--pv-lane-edge', '#3a3b42');
    ctx.fillRect(0, laneTop - 3 * s, w, 3 * s);
    ctx.fillRect(0, laneTop + laneH, w, 3 * s);

    // 判定枠
    ctx.lineWidth = Math.max(1, 3 * s);
    ctx.strokeStyle = themeColor('--pv-judge', 'rgba(255,255,255,0.55)');
    ctx.beginPath();
    ctx.arc(judgeX, cy, R_BIG * s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath();
    ctx.arc(judgeX, cy, R_SMALL * s, 0, Math.PI * 2);
    ctx.stroke();

    if (!t) {
      this.drawHud(ctx, w, h, s, null, o, null);
      return;
    }

    const now = o.time;
    const nb = beatAt(t.bpmPoints[branch], now, o.compat);
    const mask = 1 << branch;
    const unit = PX_PER_4BEATS * s;
    const rate = o.scrollRate;

    // 小節線
    ctx.lineWidth = Math.max(1, 2 * s);
    for (let i = t.barlines.length - 1; i >= 0; i--) {
      const b = t.barlines[i];
      if (!(b.branches & mask) || !b.visible) continue;
      if (b.time < now && !o.showPassedNotes) continue;
      const [dx, dy] = this.offset(b.time, b.beatRe, b.beatIm, b.bpm, b.scrollRe, b.scrollIm, b.mode, b.direction, false, now, nb, unit, rate, o.compat);
      const x = judgeX + dx;
      if (x < -10 || x > w + 10) continue;
      ctx.strokeStyle = b.branchStart ? '#ffe14a' : 'rgba(255,255,255,0.8)';
      ctx.beginPath();
      ctx.moveTo(x, laneTop + dy);
      ctx.lineTo(x, laneTop + laneH + dy);
      ctx.stroke();
    }

    // ノーツ（後ろのノーツから描き、手前のノーツを上に重ねる）
    const notes = t.notes;
    let passedCombo = 0;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      if (!(n.branches & mask)) continue;
      if (n.kind === NoteKind.RollEnd) continue;
      const roll = isDrumroll(n.kind) || isBalloonLike(n.kind);
      const end = roll ? this.rollEnd(notes, n, mask) : null;
      const endTime = end ? end.time : n.time;
      const trialNote = !!o.trial && !roll && isMissable(n.kind) && n.time >= o.trial.range.start && n.time < o.trial.range.end;
      if (trialNote && o.trial!.judge.isHit(i)) continue;
      if (!o.showPassedNotes && !trialNote && endTime < now) continue;
      if (!o.showPassedNotes && !trialNote && !roll && n.time < now) continue;
      if (n.suddenShow !== Infinity && now < n.time - n.suddenShow) continue;
      const [dx, dy] = this.noteOffset(n, now, nb, unit, rate, o.compat);
      let x = judgeX + dx;
      let y = cy + dy;
      const big = isBigNote(n.kind);
      const r = (big ? R_BIG : R_SMALL) * s;
      if (roll && end) {
        if (isBalloonLike(n.kind)) {
          // 風船は叩いている間、判定枠で止まる
          if (n.time <= now && now < end.time) {
            x = judgeX;
            y = cy;
          }
          if (x + r < 0 || x - r > w) continue;
          this.drawBalloon(ctx, n, x, y, r, s);
        } else {
          const [ex, ey] = this.noteOffset(end, now, nb, unit, rate, o.compat, n);
          const xe = judgeX + ex;
          const ye = cy + ey;
          if (Math.max(x, xe) + r < 0 || Math.min(x, xe) - r > w) continue;
          this.drawRoll(ctx, n, x, y, xe, ye, r);
        }
        continue;
      }
      if (x + r < 0 || x - r > w || y + r < 0 || y - r > h) continue;
      this.drawNote(ctx, n.kind, x, y, r, big, s);
    }
    for (const n of notes) {
      if (n.time > now) break;
      if (n.branches & mask && (n.kind === NoteKind.Don || n.kind === NoteKind.Ka || n.kind === NoteKind.DonBig || n.kind === NoteKind.KaBig || n.kind === NoteKind.DonHand || n.kind === NoteKind.KaHand || n.kind === NoteKind.Kadon))
        passedCombo++;
    }
    if (o.trial) this.drawTrial(ctx, w, h, s, judgeX, cy, o);
    this.drawHud(ctx, w, h, s, t, o, { st: st!, combo: o.trial ? o.trial.counts.combo : passedCombo });
  }

  /** 試し打ち：判定の文字と、ここまでの数 */
  private drawTrial(ctx: CanvasRenderingContext2D, w: number, h: number, s: number, judgeX: number, cy: number, o: PreviewOptions) {
    const tr = o.trial!;
    const f = tr.flash;
    const age = f ? performance.now() - f.at : Infinity;
    if (f && age < 450 && (f.kind === 'perfect' || f.kind === 'good' || f.kind === 'poor' || f.kind === 'miss')) {
      const label = f.kind === 'perfect' ? '良' : f.kind === 'good' ? '可' : '不可';
      const color = f.kind === 'perfect' ? '#ffcf3f' : f.kind === 'good' ? '#f4f4f4' : '#7aa7ff';
      const fs = Math.max(14, Math.round(44 * s));
      const lift = Math.min(1, age / 120) * 10 * s;
      ctx.globalAlpha = age < 300 ? 1 : 1 - (age - 300) / 150;
      ctx.font = `bold ${fs}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = Math.max(2, 5 * s);
      ctx.strokeStyle = '#000';
      const ty = cy - R_BIG * s - 8 * s - lift;
      ctx.strokeText(label, judgeX, ty);
      ctx.fillStyle = color;
      ctx.fillText(label, judgeX, ty);
      if (f.delta !== null && f.delta !== 0 && f.kind !== 'miss') {
        const sfs = Math.max(11, Math.round(18 * s));
        ctx.font = `${sfs}px system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#d8d8e0';
        ctx.fillText(`${f.delta < 0 ? '早' : '遅'} ${Math.abs(Math.round(f.delta))}ms`, judgeX, cy + R_BIG * s + 8 * s);
      }
      ctx.globalAlpha = 1;
    }
    const c = tr.counts;
    const fs = Math.max(11, Math.min(16, Math.round(15 * Math.max(s, 0.75))));
    ctx.font = `${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = themeColor('--pv-text', '#d8d8e0');
    const z = tr.zones;
    ctx.fillText(
      `試し打ち  良 ${c.perfect}  可 ${c.good}  不可 ${c.poor + c.miss}${c.miss ? `（見逃し ${c.miss}）` : ''}  連打 ${c.roll}  （${c.judged}/${c.total}）   幅 良${z.good}・可${z.ok}・不可${z.bad}ms`,
      10,
      h - 8,
    );
    const r = tr.result;
    if (r) {
      ctx.textAlign = 'right';
      const drift = r.meanDelta === null ? '' : `  平均 ${r.meanDelta > 0 ? '遅' : r.meanDelta < 0 ? '早' : '±'}${Math.abs(r.meanDelta)}ms`;
      ctx.fillText(`前回  良 ${r.perfect}  可 ${r.good}  不可 ${r.poor + r.miss}  最大コンボ ${r.maxCombo}${drift}`, w - 10, h - 8);
    }
  }

  /** 連打の終端（分岐でまとめられたノーツでも、その分岐の終端を探す） */
  private rollEnd(notes: readonly TimedNote[], head: TimedNote, mask: number): TimedNote | null {
    if (head.endIdx >= 0) {
      const e = notes[head.endIdx];
      if (e.branches & mask) return e;
    }
    for (let j = (head.endIdx >= 0 ? head.endIdx : notes.indexOf(head)) + 1; j < notes.length; j++) {
      const e = notes[j];
      if (e.branches & mask && e.kind === NoteKind.RollEnd) return e;
    }
    return head.endIdx >= 0 ? notes[head.endIdx] : null;
  }

  private noteOffset(n: TimedNote, now: number, nb: { re: number; im: number; point: { time: number; delayStop: boolean } }, unit: number, rate: number, compat: CompatMode, ref: TimedNote = n): [number, number] {
    // OpenTaiko/TJAP3 互換: 連打の終わりは頭の速さで動く。次郎互換は終端自身の速さ
    const v = compat === 'jiro1' ? n : ref;
    let time = n.time;
    let beatRe = n.beatRe;
    let beatIm = n.beatIm;
    // #SUDDEN: 動き出す前は、決まった位置で止まって見える
    if (v.suddenMove !== Infinity && now < v.time - v.suddenMove && n.kind !== NoteKind.RollEnd) {
      const dtMove = v.suddenMove + (n.time - v.time);
      time = now + dtMove;
      const dBeat = (dtMove * v.bpm) / 15000;
      beatRe = nb.re + dBeat;
      beatIm = nb.im;
    }
    return this.offset(time, beatRe, beatIm, v.bpm, v.scrollRe, v.scrollIm, v.mode, n.direction, isDrumroll(n.kind) || n.kind === NoteKind.RollEnd, now, nb, unit, rate, compat);
  }

  private offset(
    time: number,
    beatRe: number,
    beatIm: number,
    bpm: number,
    scrollRe: number,
    scrollIm: number,
    mode: ScrollMode,
    direction: number,
    isRoll: boolean,
    now: number,
    nb: { re: number; im: number },
    unit: number,
    rate: number,
    compat: CompatMode,
  ): [number, number] {
    return scrollOffset({ time, beatRe, beatIm, bpm, scrollRe, scrollIm, mode, direction }, now, nb, unit, rate, compat, isRoll);
  }

  private sprite(kind: NoteKind, r: number, big: boolean, s: number): HTMLCanvasElement {
    const key = `${kind}:${big ? 1 : 0}`;
    let c = this.sprites.get(key);
    if (c) return c;
    const size = Math.ceil(r * 2 + 6);
    c = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.ceil(size * dpr);
    c.height = Math.ceil(size * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    const m = size / 2;
    const fill = noteColor(kind);
    // 黒い外枠・白い縁・色
    g.fillStyle = '#111';
    g.beginPath();
    g.arc(m, m, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = kind === NoteKind.Bomb ? '#aaa' : '#fff';
    g.beginPath();
    g.arc(m, m, r * 0.9, 0, Math.PI * 2);
    g.fill();
    if (themeColor('--note-shade', '0') === '1') {
      // プロセカ風：面の外側だけ少し暗くする
      const grad = g.createRadialGradient(m, m, r * 0.3, m, m, r * 0.76);
      grad.addColorStop(0, fill);
      grad.addColorStop(1, darken(fill, 0.2));
      g.fillStyle = grad;
    } else {
      g.fillStyle = fill;
    }
    g.beginPath();
    g.arc(m, m, r * 0.76, 0, Math.PI * 2);
    g.fill();
    // 手つなぎ（A,B）は印をつける
    if (kind === NoteKind.DonHand || kind === NoteKind.KaHand) {
      g.fillStyle = '#fff';
      g.font = `bold ${Math.round(r * 0.8)}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('手', m, m + 1);
    }
    if (kind === NoteKind.Bomb) {
      g.strokeStyle = '#e33';
      g.lineWidth = Math.max(2, r * 0.18);
      g.beginPath();
      g.moveTo(m - r * 0.4, m - r * 0.4);
      g.lineTo(m + r * 0.4, m + r * 0.4);
      g.moveTo(m + r * 0.4, m - r * 0.4);
      g.lineTo(m - r * 0.4, m + r * 0.4);
      g.stroke();
    }
    void s;
    this.sprites.set(key, c);
    return c;
  }

  private drawNote(ctx: CanvasRenderingContext2D, kind: NoteKind, x: number, y: number, r: number, big: boolean, s: number) {
    const sp = this.sprite(kind, r, big, s);
    const size = Math.ceil(r * 2 + 6);
    ctx.drawImage(sp, x - size / 2, y - size / 2, size, size);
  }

  private drawRoll(ctx: CanvasRenderingContext2D, head: TimedNote, x: number, y: number, xe: number, ye: number, r: number) {
    ctx.save();
    const rr = r * 0.9;
    // 胴体（終わりは丸く）
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = r * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(xe, ye);
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = rr * 2;
    ctx.stroke();
    ctx.strokeStyle = COLORS.roll;
    ctx.lineWidth = r * 0.76 * 2;
    ctx.stroke();
    ctx.restore();
    this.drawNote(ctx, head.kind, x, y, r, isBigNote(head.kind), 1);
  }

  private drawBalloon(ctx: CanvasRenderingContext2D, n: TimedNote, x: number, y: number, r: number, s: number) {
    this.drawNote(ctx, n.kind, x, y, r, false, s);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = Math.max(2, 4 * s);
    ctx.font = `bold ${Math.max(10, Math.round(26 * s))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = String(n.balloon);
    ctx.strokeText(label, x, y);
    ctx.fillText(label, x, y);
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    s: number,
    t: TimedChart | null,
    o: PreviewOptions,
    info: { st: ReturnType<typeof stateAtTime>; combo: number } | null,
  ) {
    const fs = Math.max(11, Math.min(16, Math.round(15 * Math.max(s, 0.75))));
    ctx.font = `${fs}px system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = themeColor('--pv-text', '#d8d8e0');
    const lh = fs + 4;
    let y = 8;
    ctx.fillText(`${o.courseLabel}   ${formatTime(o.time)}`, 10, y);
    y += lh;
    if (t && info) {
      const st = info.st;
      const m = st.measure;
      const sc = st.scrollIm ? `${trim(st.scrollRe)}${st.scrollIm >= 0 ? '+' : ''}${trim(st.scrollIm)}i` : trim(st.scrollRe);
      ctx.fillText(`小節 ${m ? m.measureNo : '-'}   拍子 ${m ? `${trim(m.sigNum)}/${trim(m.sigDen)}` : '-'}`, 10, y);
      y += lh;
      ctx.fillText(`BPM ${trim(st.bpm)}   SCROLL ${sc}${st.gogo ? '   ゴーゴー' : ''}`, 10, y);
      y += lh;
      ctx.fillText(`コンボ ${info.combo}`, 10, y);
    }
    ctx.textAlign = 'right';
    ctx.fillText(`再生速度 ×${o.playbackSpeed.toFixed(2)}   見た目の速さ ×${o.scrollRate.toFixed(2)}`, w - 10, 8);
    if (!o.playing) {
      ctx.fillText('スペースで再生', w - 10, 8 + lh);
    }
    void h;
  }
}

function noteColor(kind: NoteKind): string {
  switch (kind) {
    case NoteKind.Don:
    case NoteKind.DonBig:
    case NoteKind.DonHand:
      return COLORS.don;
    case NoteKind.Ka:
    case NoteKind.KaBig:
    case NoteKind.KaHand:
      return COLORS.ka;
    case NoteKind.Roll:
    case NoteKind.RollBig:
    case NoteKind.RollH:
    case NoteKind.RollI:
      return COLORS.roll;
    case NoteKind.Balloon:
      return COLORS.balloon;
    case NoteKind.Kusudama:
      return COLORS.kusudama;
    case NoteKind.Kadon:
      return COLORS.kadon;
    case NoteKind.Bomb:
      return COLORS.bomb;
    case NoteKind.Fuse:
      return COLORS.fuse;
    case NoteKind.Adlib:
      return COLORS.adlib;
    default:
      return COLORS.unknown;
  }
}

function trim(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  return String(Math.round(v * 1000) / 1000);
}
