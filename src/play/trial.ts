/**
 * 試し打ちの判定（OpenTaiko 0.7.0.21 と同じ決まり）。
 *
 * もとにしたもの（OpenTaiko, MIT License, Copyright (c) 2021 0auBSQ）:
 * - JudgeWindows.cs: 差(ms)を整数に切り捨て、境界は含む。良 ≤ 良の幅、可 ≤ 可の幅、不可 ≤ 不可の幅、それより外は判定なし
 * - CConfigIni.tzLevels と GetTimingZones（既定 nTimingZones=2）:
 *   かんたん・ふつう → 良42・可108・不可125ms、むずかしい以上 → 良25・可75・不可108ms
 * - CTja.GameDurationToTjaDuration: 幅 × 再生速度（整数に切り捨て）
 * - GetChipToJudgeIgnoringRollBody: どのノーツを叩いたことにするか（先のノーツ・過ぎたノーツの選び方）
 * - JudgePadInput（Taiko）: 色が違うノーツは叩けない（次のノーツを探す）。大音符は片手で判定（bJudgeBigNotes 既定 off）。
 *   紫（カドン）は ドンとカッを 50ms 以内に両方。1打目が不可ならその場で不可
 * - 不可の幅を過ぎたノーツは見逃し（不可）
 * - 連打はドン・カッどちらでも、風船・くすだまはドンだけ。風船は頭の 17ms 前から
 */
import { NoteKind, isBalloonLike, isDrumroll } from '../core/notes';
import type { TimedNote } from '../core/timing';

export type Judge = 'perfect' | 'good' | 'poor' | 'miss';
export type Pad = 'don' | 'ka';

export interface Zones {
  good: number;
  ok: number;
  bad: number;
}

/** OpenTaiko の tzLevels（[良, 可, 不可] ms） */
export const TZ_LEVELS: readonly Zones[] = [
  { good: 75, ok: 108, bad: 125 },
  { good: 58, ok: 108, bad: 125 },
  { good: 42, ok: 108, bad: 125 },
  { good: 33, ok: 75, bad: 108 },
  { good: 25, ok: 75, bad: 108 },
  { good: 21, ok: 58, bad: 108 },
  { good: 17, ok: 42, bad: 108 },
];
/** OpenTaiko の nTimingZones の既定値 */
export const DEFAULT_TIMING_SHIFT = 2;
/** 紫ノーツのもう片方を待つ時間（nBigNoteWaitTimems の既定値、ゲームの ms） */
export const BIG_NOTE_WAIT_MS = 50;
/** 風船を頭の前から叩ける時間（ゲームの ms） */
export const BALLOON_HEAD_WINDOW_MS = 17;

/**
 * 判定の幅（譜面の ms）。
 * difficulty: 0かんたん 1ふつう 2むずかしい 3おに 4裏 5タワー 6段位。sideNormal: タワーで SIDE:Normal のとき
 */
export function zonesFor(difficulty: number, speed: number, sideNormal = false): Zones {
  const easy = difficulty <= 1 || (difficulty === 5 && sideNormal);
  const z = TZ_LEVELS[easy ? DEFAULT_TIMING_SHIFT : 2 + DEFAULT_TIMING_SHIFT];
  return { good: Math.trunc(z.good * speed), ok: Math.trunc(z.ok * speed), bad: Math.trunc(z.bad * speed) };
}

/** 差(整数ms)から判定（境界は含む） */
export function zoneOf(absDelta: number, z: Zones): Judge {
  if (absDelta > z.bad) return 'miss';
  if (absDelta <= z.good) return 'perfect';
  if (absDelta <= z.ok) return 'good';
  return 'poor';
}

/** 見逃すと不可になるノーツ（OpenTaiko の IsMissableNote） */
export function isMissable(k: NoteKind): boolean {
  return k === NoteKind.Don || k === NoteKind.Ka || k === NoteKind.DonBig || k === NoteKind.KaBig || k === NoteKind.DonHand || k === NoteKind.KaHand || k === NoteKind.Kadon;
}

function accepts(k: NoteKind, pad: Pad): boolean {
  if (k === NoteKind.Kadon) return true;
  if (pad === 'don') return k === NoteKind.Don || k === NoteKind.DonBig || k === NoteKind.DonHand;
  return k === NoteKind.Ka || k === NoteKind.KaBig || k === NoteKind.KaHand;
}

interface Item {
  /** t.notes の何番目か */
  idx: number;
  kind: NoteKind;
  time: number;
  /** 連打・風船の終わり */
  end: number;
  balloon: number;
  /** 判定がついたら入る（miss = 見逃し） */
  judge: Judge | null;
  /** 叩いたときの差（遅いと＋） */
  delta: number;
  /** 紫ノーツの1打目 */
  waitFirst: number | null;
  waitPad: Pad | null;
  /** 連打の打数 */
  hits: number;
}

export interface HitResult {
  /** 'wait' = 紫ノーツの1打目（もう片方を待っている）、'roll' = 連打・風船、'none' = 叩けるノーツがない */
  type: 'judge' | 'wait' | 'roll' | 'none';
  judge?: Judge;
  /** 叩いたノーツ（t.notes の何番目か） */
  noteIdx?: number;
  /** 差（ms、遅いと＋） */
  delta?: number;
}

export interface TrialCounts {
  perfect: number;
  good: number;
  poor: number;
  miss: number;
  roll: number;
  combo: number;
  maxCombo: number;
  /** 判定されたノーツ（全部で何個のうち） */
  judged: number;
  total: number;
  /** 良・可の平均の差（ms、遅いと＋）。なければ null */
  meanDelta: number | null;
}

/** 試し打ち1回ぶんの判定 */
export class TrialJudge {
  private readonly items: Item[] = [];
  private readonly rolls: Item[] = [];
  /** t.notes の番号 → 叩いて消えたか */
  private readonly hitIdx = new Set<number>();
  combo = 0;
  maxCombo = 0;
  private readonly waitMs: number;
  private readonly balloonHeadMs: number;

  /**
   * notes: 時刻つきのノーツ。branchMask の分岐の、range（start ≤ 時刻 < end）の中だけ判定する
   */
  constructor(
    notes: readonly TimedNote[],
    branchMask: number,
    readonly range: { start: number; end: number },
    readonly zones: Zones,
    readonly speed: number,
  ) {
    this.waitMs = BIG_NOTE_WAIT_MS * speed;
    this.balloonHeadMs = Math.trunc(BALLOON_HEAD_WINDOW_MS * speed);
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (!(n.branches & branchMask)) continue;
      if (n.time < range.start || n.time >= range.end) continue;
      const base = { idx: i, kind: n.kind, time: n.time, end: n.time, balloon: n.balloon, judge: null, delta: 0, waitFirst: null, waitPad: null, hits: 0 };
      if (isMissable(n.kind)) this.items.push(base);
      else if (isDrumroll(n.kind) || isBalloonLike(n.kind)) {
        const e = n.endIdx >= 0 ? notes[n.endIdx].time : n.time;
        this.rolls.push({ ...base, end: e });
      }
    }
    this.items.sort((a, b) => a.time - b.time || a.idx - b.idx);
    this.rolls.sort((a, b) => a.time - b.time || a.idx - b.idx);
  }

  /** 叩いて消えたノーツか（プレビューで消すため） */
  isHit(noteIdx: number): boolean {
    return this.hitIdx.has(noteIdx);
  }

  get total(): number {
    return this.items.length;
  }

  private rawJudge(time: number, it: Item): Judge {
    const d = Math.trunc(Math.abs(time - it.time));
    if (d === 0) return 'perfect';
    return zoneOf(d, this.zones);
  }

  /** そのノーツでこの打撃を受けられるか（OpenTaiko の IsInputPadConsumedByChip / JudgePadInput(skipHit)） */
  private consumes(it: Item, pad: Pad, time: number, raw: Judge): boolean {
    if (raw === 'miss' || !accepts(it.kind, pad)) return false;
    if (it.kind === NoteKind.Kadon && it.waitFirst !== null) {
      return it.waitPad !== pad && time - it.waitFirst < this.waitMs;
    }
    return true;
  }

  /** 時刻 time（譜面の ms）に pad を叩いた */
  hit(pad: Pad, hitTime: number): HitResult {
    const time = Math.trunc(hitTime);
    this.expireWaits(time);
    const bad = this.zones.bad;
    // 先のノーツ（time より後、time+不可の幅まで）
    let future: { it: Item; j: Judge } | null = null;
    for (const it of this.items) {
      if (it.time <= time) continue;
      if (it.time > time + bad) break;
      const j = this.rawJudge(time, it);
      if (j === 'miss') break;
      if (it.judge === null && this.consumes(it, pad, time, j)) {
        future = { it, j };
        break;
      }
    }
    // 過ぎたノーツ（time 以前、time−不可の幅まで。もう片方を待っている紫ノーツはその1打目まで）
    let firstWaiting = time;
    for (const it of this.items) {
      if (it.waitFirst !== null && time - it.waitFirst < this.waitMs) {
        firstWaiting = Math.min(firstWaiting, it.time);
        break;
      }
    }
    const lowest = Math.min(firstWaiting, time - bad);
    let past: { it: Item; j: Judge } | null = null;
    let pastNotBad: { it: Item; j: Judge } | null = null;
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k];
      if (it.time > time) continue;
      if (it.time < lowest) break;
      const j = it.waitFirst !== null && time - it.waitFirst < this.waitMs ? 'perfect' : this.rawJudge(time, it);
      if (j === 'miss' && it.time < firstWaiting) break;
      if (it.judge === null && this.consumes(it, pad, time, j)) {
        past = { it, j };
        if (j !== 'poor') pastNotBad = { it, j };
      }
    }
    if (pastNotBad) past = pastNotBad;
    let chosen: { it: Item; j: Judge } | null;
    if (!past || !future) chosen = future ?? past;
    else if (past.j === 'poor' || future.j === 'poor') chosen = future.j !== 'poor' ? future : past;
    else chosen = past;

    // ノーツがない／不可で、連打の中なら連打を叩いたことにする
    const pastPoor = chosen && chosen.j === 'poor' && chosen.it.time < time;
    if (!chosen || pastPoor) {
      const r = this.rollAt(pad, time);
      if (r && (!chosen || r.time < chosen.it.time)) {
        r.hits++;
        return { type: 'roll', noteIdx: r.idx };
      }
    }
    if (!chosen) return { type: 'none' };
    return this.apply(chosen.it, chosen.j, pad, time);
  }

  private rollAt(pad: Pad, time: number): Item | null {
    for (const r of this.rolls) {
      if (r.time > time + this.balloonHeadMs) break;
      if (isBalloonLike(r.kind)) {
        if (pad !== 'don') continue;
        if (time >= r.time - this.balloonHeadMs && time < r.end && (r.balloon <= 0 || r.hits < r.balloon)) return r;
      } else if (time >= r.time && time < r.end) return r;
    }
    return null;
  }

  private apply(it: Item, raw: Judge, pad: Pad, time: number): HitResult {
    if (it.kind === NoteKind.Kadon) {
      if (it.waitFirst === null) {
        if (raw !== 'poor') {
          it.waitFirst = time;
          it.waitPad = pad;
          return { type: 'wait', noteIdx: it.idx };
        }
      } else {
        // 2打目: 1打目の時刻で判定する
        const first = it.waitFirst;
        it.waitFirst = null;
        it.waitPad = null;
        return this.settle(it, this.rawJudge(first, it), first);
      }
    }
    return this.settle(it, raw, time);
  }

  private settle(it: Item, j: Judge, time: number): HitResult {
    it.judge = j;
    it.delta = time - it.time;
    this.hitIdx.add(it.idx);
    if (j === 'poor') this.combo = 0;
    else {
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
    }
    return { type: 'judge', judge: j, noteIdx: it.idx, delta: it.delta };
  }

  /** 紫ノーツの待ちが切れたら、もう一度1打目から（OpenTaiko の MultiHitNoteTimeout） */
  private expireWaits(now: number) {
    for (const it of this.items) if (it.waitFirst !== null && now - it.waitFirst >= this.waitMs) {
      it.waitFirst = null;
      it.waitPad = null;
    }
  }

  /** 時間を進める。不可の幅を過ぎたノーツは見逃し。新しく見逃したノーツを返す */
  update(nowTime: number): Item[] {
    const now = Math.trunc(nowTime);
    this.expireWaits(now);
    const out: Item[] = [];
    for (const it of this.items) {
      if (it.time > now) break;
      if (it.judge !== null || it.waitFirst !== null) continue;
      if (this.rawJudge(now, it) === 'miss') {
        it.judge = 'miss';
        this.combo = 0;
        out.push(it);
      }
    }
    return out;
  }

  /** 時刻 time より前のノーツを数えないことにする（途中から始めたとき） */
  skipBefore(time: number): void {
    for (let k = this.items.length - 1; k >= 0; k--) if (this.items[k].time < time && this.items[k].judge === null) this.items.splice(k, 1);
  }

  /** 全部のノーツの判定が終わったか */
  get finished(): boolean {
    return this.items.every((it) => it.judge !== null);
  }

  counts(): TrialCounts {
    const c: TrialCounts = { perfect: 0, good: 0, poor: 0, miss: 0, roll: 0, combo: this.combo, maxCombo: this.maxCombo, judged: 0, total: this.items.length, meanDelta: null };
    let sum = 0;
    let n = 0;
    for (const it of this.items) {
      if (!it.judge) continue;
      c.judged++;
      c[it.judge]++;
      if (it.judge === 'perfect' || it.judge === 'good') {
        sum += it.delta;
        n++;
      }
    }
    for (const r of this.rolls) c.roll += r.hits;
    c.meanDelta = n > 0 ? Math.round((sum / n) * 10) / 10 : null;
    return c;
  }
}

export const JUDGE_LABELS: Record<Judge, string> = { perfect: '良', good: '可', poor: '不可', miss: '不可' };
