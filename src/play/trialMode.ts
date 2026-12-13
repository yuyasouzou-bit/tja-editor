/**
^ * 試し打ちモード：区間を再生して、ドン・カッのキーで叩くと判定（良・可・不可）を出す。
 *
 * - 区間は、レーンで選んだ範囲 → 区間ループ → 今の小節から最後まで、の順に決める。
 * - 区間の少し前（2秒）から再生し、区間が終わったら止めて結果を出す。区間ループ中はくり返すたびに結果を出す。
 * - 叩いている間は譜面の自動のドン・カッ音を止め、叩いた音だけ鳴らす。
 * - 入力の遅れの補正は、録音と同じ設定（入力の遅れの補正）を使う。
 */
import { Emitter } from '../editor/emitter';
import type { Workspace } from '../editor/workspace';
import type { TimedChart } from '../core/timing';
import { courseHeaderValue } from '../core/parser';
import { measureAtTime } from '../editor/query';
import { TrialJudge, zonesFor, type Judge, type Pad, type TrialCounts, type Zones } from './trial';

/** 区間の前に再生する長さ（譜面の ms） */
const LEAD_MS = 2000;

export interface TrialFlash {
  kind: Judge | 'roll' | 'wait';
  delta: number | null;
  /** performance.now() */
  at: number;
}

export interface TrialView {
  judge: TrialJudge;
  /** 今の結果 */
  counts: TrialCounts;
  /** 最後の判定（表示用） */
  flash: TrialFlash | null;
  /** 区間が終わったときの結果 */
  result: TrialCounts | null;
  zones: Zones;
  range: { start: number; end: number };
}

export class TrialMode {
  readonly events = new Emitter<{ state: boolean }>();
  active = false;
  private judge: TrialJudge | null = null;
  private chart: TimedChart | null = null;
  private range: { start: number; end: number } | null = null;
  private zones: Zones | null = null;
  private flash: TrialFlash | null = null;
  private result: TrialCounts | null = null;
  private timer: number | null = null;
  private ignoreSeek = false;
  private savedHitSounds = true;
  private rangeToEnd = false;
  private lastTime = 0;
  /** 範囲（レーンで選んだ範囲）を返す。main.ts がつなぐ */
  getSelection: () => { start: number; end: number } | null = () => null;
  /** 始めるときに呼ぶ（録音を止める・プレビューへフォーカス） */
  onStart: () => void = () => {};

  constructor(private readonly ws: Workspace) {
    const pb = ws.playback;
    pb.events.on('seek', (time) => {
      if (!this.active || this.ignoreSeek) return;
      // 区間ループで頭に戻った → 1周ぶんの結果を出す。自分で動かした → 叩いた分だけ結果を出す。どちらも数え直す
      const loop = pb.loop;
      const wrapped = !!loop && Math.abs(time - loop.start) < 1 && this.lastTime > loop.end - 300;
      this.finishPass(false, wrapped);
      this.rebuild(time);
    });
    pb.events.on('speed', () => {
      if (this.active) this.rebuild(pb.time);
    });
    pb.events.on('state', (playing) => {
      if (!this.active) return;
      if (playing) this.startTimer();
      else this.stopTimer();
    });
    ws.events.on('change', () => {
      if (!this.active) return;
      // 「今の小節から最後まで」のときは、書き足した分も区間に入れる
      const t = ws.timing();
      if (this.rangeToEnd && this.range && t) this.range = { start: this.range.start, end: t.endTime + 1 };
      this.rebuild(pb.time);
    });
    ws.events.on('course', () => {
      if (this.active) this.rebuild(pb.time);
    });
    ws.events.on('active', () => {
      if (this.active) this.stop();
    });
  }

  toggle(): void {
    if (this.active) this.stop();
    else this.start();
  }

  start(): void {
    const ws = this.ws;
    const doc = ws.active;
    const t = ws.timing(doc);
    if (!doc || !t) return;
    const pb = ws.playback;
    let range = this.getSelection() ?? pb.loop;
    this.rangeToEnd = !range;
    if (!range) {
      const m = measureAtTime(t, pb.time, doc.branch);
      range = { start: m ? m.startTime : Math.min(0, t.offsetMs), end: t.endTime + 1 };
    }
    this.range = { ...range };
    this.active = true;
    this.result = null;
    this.flash = null;
    this.savedHitSounds = pb.hitSoundsEnabled;
    pb.hitSoundsEnabled = false;
    this.onStart();
    const from = range.start - LEAD_MS;
    this.lastTime = from;
    this.rebuild(from);
    this.ignoreSeek = true;
    pb.seek(pb.loop ? Math.max(from, pb.loop.start) : from);
    this.ignoreSeek = false;
    pb.play();
    this.startTimer();
    this.events.emit('state', true);
    const z = this.zones!;
    ws.toast(`試し打ち：ドン・カッのキーで叩いてください（判定の幅 良${z.good}・可${z.ok}・不可${z.bad}ms）。もう一度で終わり`);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.stopTimer();
    this.ws.playback.hitSoundsEnabled = this.savedHitSounds;
    this.ws.playback.pause();
    this.judge = null;
    this.events.emit('state', false);
    this.ws.toast('試し打ちを終わりました');
  }

  /** 判定をはじめから作り直す（time より前のノーツは数えない） */
  private rebuild(time: number) {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t || !this.range) return;
    const sec = doc.parsed.sections[doc.sectionIndex];
    const difficulty = sec?.difficulty ?? 3;
    const side = sec ? courseHeaderValue(doc.parsed, sec, 'SIDE') : undefined;
    const sideNormal = !!side && (side.trim().toLowerCase() === 'normal' || side.trim() === '0');
    const speed = this.ws.playback.speed;
    this.zones = zonesFor(difficulty, speed, sideNormal);
    this.chart = t;
    const mask = t.hasBranches ? 1 << doc.branch : -1;
    this.judge = new TrialJudge(t.notes, mask, this.range, this.zones, speed);
    this.judge.skipBefore(time);
  }

  private startTimer() {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => this.tick(), 16);
  }

  private stopTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    const pb = this.ws.playback;
    if (!this.active || !this.judge || !this.range || !this.zones) return;
    const now = pb.time;
    this.lastTime = now;
    const missed = this.judge.update(now);
    if (missed.length) this.flash = { kind: 'miss', delta: null, at: performance.now() };
    // 区間ループがないときは、区間の終わり（＋不可の幅）で止める
    if (!pb.loop && now > this.range.end + this.zones.bad) {
      this.finishPass(true);
    }
  }

  /** 1回ぶんの結果を出す */
  private finishPass(stopPlayback: boolean, complete = stopPlayback) {
    const j = this.judge;
    if (!j || !this.range || !this.zones) return;
    // 最後まで行った回は、叩かなかったノーツを見逃しにする。途中で動かした回は、そこまでで数える
    if (complete) j.update(this.range.end + this.zones.bad + 1);
    const c = j.counts();
    const hits = c.perfect + c.good + c.poor + c.roll;
    this.flash = null;
    if (c.total > 0 && (complete || hits > 0)) {
      this.result = c;
      const bad = c.poor + c.miss;
      const drift = c.meanDelta === null ? '' : c.meanDelta > 0 ? `・平均 ${c.meanDelta}ms 遅い` : c.meanDelta < 0 ? `・平均 ${-c.meanDelta}ms 早い` : '・平均ぴったり';
      this.ws.toast(`試し打ちの結果：良 ${c.perfect}・可 ${c.good}・不可 ${bad}（${c.total}個中）・最大コンボ ${c.maxCombo}${c.roll ? `・連打 ${c.roll}` : ''}${drift}`);
    }
    if (stopPlayback) {
      this.ignoreSeek = true;
      this.ws.playback.pause();
      this.ignoreSeek = false;
      // 止めたあと、もう一度スペースで同じ区間をやり直せるように頭へ戻す
      this.ignoreSeek = true;
      this.ws.playback.seek(this.range.start - LEAD_MS);
      this.ignoreSeek = false;
      this.rebuild(this.range.start - LEAD_MS);
    }
  }

  /** ドン・カッのキーで叩いた。試し打ち中で再生中なら true（ほかの処理をしない） */
  hit(pad: Pad): boolean {
    const pb = this.ws.playback;
    if (!this.active || !pb.isPlaying) return false;
    if (!this.judge || this.chart !== this.ws.timing()) this.rebuild(pb.time);
    if (!this.judge) return false;
    pb.playHit(pad);
    const time = pb.time - this.ws.settings.recordLatencyMs * pb.speed;
    const r = this.judge.hit(pad, time);
    if (r.type === 'judge') this.flash = { kind: r.judge!, delta: r.delta ?? null, at: performance.now() };
    else if (r.type === 'roll' || r.type === 'wait') this.flash = { kind: r.type, delta: null, at: performance.now() };
    return true;
  }

  /** プレビューに出すもの（試し打ち中でなければ null） */
  view(): TrialView | null {
    if (!this.active || !this.judge || !this.range || !this.zones) return null;
    return { judge: this.judge, counts: this.judge.counts(), flash: this.flash, result: this.result, zones: this.zones, range: this.range };
  }
}
