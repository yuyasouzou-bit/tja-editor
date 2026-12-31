/**
 * 再生（曲・ドンカッ音）と、3つのウィンドウで共有する「再生位置」。
 *
 * - 再生位置は譜面の時刻(ms)。曲の位置 = 譜面の時刻 − OFFSET(ms)。
 * - 時計には Web Audio の AudioContext.currentTime を使う（音とずれない）。
 * - 再生速度を変えると、今は音の高さも変わる（AudioBufferSourceNode.playbackRate）。
 */
import { Emitter } from './emitter';
import { NoteKind, isBalloonLike, isBigNote, isDonLike, isDrumroll, isKaLike } from '../core/notes';
import type { TimedNote } from '../core/timing';

export interface PlaybackSource {
  notes: readonly TimedNote[];
  branchMask: number;
  offsetMs: number;
  music: AudioBuffer | null;
  endTime: number;
  /** メトロノームの拍（時刻順）。strong = 小節の頭 */
  beats?: readonly { time: number; strong: boolean }[];
}

type HitKind = 'don' | 'ka' | 'donBig' | 'kaBig' | 'tick' | 'tickHi';

export interface PlaybackEvents extends Record<string, unknown> {
  state: boolean; // 再生中か
  seek: number;
  speed: number;
  loop: { start: number; end: number } | null;
  metronome: boolean;
}

const LOOKAHEAD_MS = 160;
const TICK_MS = 25;

export class Playback {
  readonly events = new Emitter<PlaybackEvents>();
  private ctx: AudioContext | null = null;
  private musicGain: GainNode | null = null;
  private hitGain: GainNode | null = null;
  private buffers: Record<HitKind, AudioBuffer> | null = null;
  private _loop: { start: number; end: number } | null = null;
  private _metronome = false;
  private playing = false;
  private anchorCtx = 0;
  private anchorTime = 0;
  private pausedTime = 0;
  private _speed = 1;
  private musicSource: AudioBufferSourceNode | null = null;
  private scheduled: AudioBufferSourceNode[] = [];
  private scheduledUntil = 0;
  private timer: number | null = null;
  private musicVolume = 0.8;
  private hitVolume = 0.8;
  hitSoundsEnabled = true;
  /** 自分で選んだドン・カッの音（なければ合成した音） */
  private customBytes: Partial<Record<'don' | 'ka', ArrayBuffer>> = {};
  private custom: Partial<Record<'don' | 'ka', AudioBuffer>> = {};

  constructor(private readonly getSource: () => PlaybackSource | null) {}

  get isPlaying(): boolean {
    return this.playing;
  }

  get speed(): number {
    return this._speed;
  }

  /** 今の再生位置（譜面の時刻 ms）。音の出力遅れも考えて、聞こえている位置を返す */
  get time(): number {
    if (!this.playing || !this.ctx) return this.pausedTime;
    const lat = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? this.ctx.baseLatency ?? 0;
    return this.anchorTime + (this.ctx.currentTime - lat - this.anchorCtx) * 1000 * this._speed;
  }

  /** ユーザー操作の中で呼ぶ（iPad の Safari は操作がないと音を出せない） */
  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.musicGain = this.ctx.createGain();
      this.hitGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicVolume;
      this.hitGain.gain.value = this.hitVolume;
      this.musicGain.connect(this.ctx.destination);
      this.hitGain.connect(this.ctx.destination);
      this.buffers = makeHitSounds(this.ctx);
      for (const k of ['don', 'ka'] as const) {
        const b = this.customBytes[k];
        if (b) void this.decodeCustom(k, b).catch(() => {});
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  async decodeAudio(bytes: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    return await ctx.decodeAudioData(bytes.slice(0));
  }

  /** ドン・カッの音を差し替える（null で合成した音に戻す）。読めない音声なら例外 */
  async setCustomSound(kind: 'don' | 'ka', bytes: ArrayBuffer | null): Promise<void> {
    if (!bytes) {
      delete this.customBytes[kind];
      delete this.custom[kind];
      return;
    }
    this.customBytes[kind] = bytes;
    if (this.ctx) await this.decodeCustom(kind, bytes);
  }

  private async decodeCustom(kind: 'don' | 'ka', bytes: ArrayBuffer) {
    const buf = await this.ctx!.decodeAudioData(bytes.slice(0));
    if (this.customBytes[kind] === bytes) this.custom[kind] = buf;
  }

  private bufferOf(kind: HitKind): AudioBuffer {
    if (kind === 'don' || kind === 'donBig') return this.custom.don ?? this.buffers![kind];
    if (kind === 'ka' || kind === 'kaBig') return this.custom.ka ?? this.buffers![kind];
    return this.buffers![kind];
  }

  get loop(): { start: number; end: number } | null {
    return this._loop;
  }

  /** 区間ループ（null で解除）。再生位置が区間の外なら頭へ移る */
  setLoop(loop: { start: number; end: number } | null): void {
    this._loop = loop && loop.end - loop.start > 1 ? { ...loop } : null;
    if (this._loop && this.playing && (this.time < this._loop.start - 1 || this.time > this._loop.end)) this.seek(this._loop.start);
    else if (this._loop && !this.playing && (this.pausedTime < this._loop.start || this.pausedTime > this._loop.end)) this.seek(this._loop.start);
    this.events.emit('loop', this._loop);
  }

  get metronome(): boolean {
    return this._metronome;
  }

  setMetronome(on: boolean): void {
    this._metronome = on;
    this.events.emit('metronome', on);
  }

  /** 譜面（OFFSET やノーツ）が変わったとき、再生中なら今の位置から鳴らし直す */
  resync(): void {
    if (!this.playing) return;
    const t = this.time;
    this.stopSources();
    this.anchorCtx = this.ctx!.currentTime;
    this.anchorTime = t;
    this.startSources();
  }

  setVolumes(music: number, hit: number): void {
    this.musicVolume = music;
    this.hitVolume = hit;
    if (this.musicGain) this.musicGain.gain.value = music;
    if (this.hitGain) this.hitGain.gain.value = hit;
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  play(): void {
    if (this.playing) return;
    const ctx = this.ensureContext();
    this.playing = true;
    this.anchorCtx = ctx.currentTime;
    this.anchorTime = this.pausedTime;
    this.startSources();
    this.events.emit('state', true);
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedTime = this.time;
    this.playing = false;
    this.stopSources();
    this.events.emit('state', false);
  }

  seek(time: number): void {
    if (!Number.isFinite(time)) return;
    if (this.playing) {
      this.stopSources();
      this.anchorCtx = this.ctx!.currentTime;
      this.anchorTime = time;
      this.startSources();
    } else {
      this.pausedTime = time;
    }
    this.events.emit('seek', time);
  }

  setSpeed(speed: number): void {
    const s = Math.round(Math.max(0.1, Math.min(4, speed)) * 100) / 100;
    if (s === this._speed) return;
    const t = this.time;
    this._speed = s;
    if (this.playing) {
      this.stopSources();
      this.anchorCtx = this.ctx!.currentTime;
      this.anchorTime = t;
      this.startSources();
    }
    this.events.emit('speed', s);
  }

  /** 1音だけ鳴らす（打ち込み時の確認音など） */
  playHit(kind: HitKind): void {
    const ctx = this.ensureContext();
    if (!this.buffers || !this.hitGain) return;
    const src = ctx.createBufferSource();
    src.buffer = this.bufferOf(kind);
    src.connect(this.hitGain);
    src.start();
  }

  private ctxTimeOf(chartTime: number): number {
    return this.anchorCtx + (chartTime - this.anchorTime) / 1000 / this._speed;
  }

  private startSources() {
    const ctx = this.ctx!;
    const src = this.getSource();
    // 曲
    if (src?.music) {
      const musicPos = (this.anchorTime - src.offsetMs) / 1000;
      const s = ctx.createBufferSource();
      s.buffer = src.music;
      s.playbackRate.value = this._speed;
      s.connect(this.musicGain!);
      if (musicPos >= 0) {
        if (musicPos < src.music.duration) s.start(ctx.currentTime, musicPos);
      } else {
        s.start(ctx.currentTime + -musicPos / this._speed, 0);
      }
      this.musicSource = s;
    }
    // ドンカッ音の予約
    this.scheduledUntil = this.anchorTime - 1;
    this.scheduleHits();
    this.timer = window.setInterval(() => this.scheduleHits(), TICK_MS);
  }

  private stopSources() {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.musicSource?.stop();
    } catch {
      /* 既に止まっている */
    }
    this.musicSource?.disconnect();
    this.musicSource = null;
    for (const s of this.scheduled) {
      try {
        s.stop();
      } catch {
        /* 既に鳴り終わっている */
      }
      s.disconnect();
    }
    this.scheduled = [];
  }

  private scheduleHits() {
    if (!this.playing || !this.ctx || !this.buffers) return;
    // 区間ループ：終わりに来たら頭へ
    if (this._loop && this.time >= this._loop.end) {
      this.seek(this._loop.start);
      return;
    }
    const src = this.getSource();
    const from = this.scheduledUntil;
    // 予約は時計（currentTime）を基準にする。this.time は音の出力遅れを引いた値なので、
    // Bluetooth など遅れが大きい機器では先読みが足りず、音が全部捨てられてしまう
    let to = this.anchorTime + (this.ctx.currentTime - this.anchorCtx) * 1000 * this._speed + LOOKAHEAD_MS * this._speed;
    if (this._loop) to = Math.min(to, this._loop.end - 0.5);
    if (to <= from) return;
    this.scheduledUntil = to;
    // 予約が終わった音を片付ける
    const now = this.ctx.currentTime;
    if (this.scheduled.length > 256) this.scheduled = this.scheduled.filter((s) => (s as unknown as { _end: number })._end > now);
    if (src?.beats && this._metronome) {
      const bs = src.beats;
      let lo = 0;
      let hi = bs.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bs[mid].time <= from) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < bs.length && bs[k].time <= to; k++) this.scheduleBuffer(bs[k].strong ? 'tickHi' : 'tick', bs[k].time);
    }
    if (!src || !this.hitSoundsEnabled) return;
    const notes = src.notes;
    // from < note.time <= to のノーツ（notes は時刻順とは限らないが、ほぼ順番なので二分探索してから前後を見る）
    let i = lowerBound(notes, from);
    for (; i < notes.length; i++) {
      const n = notes[i];
      if (n.time > to + 2000) break;
      if (!(n.branches & src.branchMask)) continue;
      // 連打は頭の時刻から終わりまで、途中も鳴らす
      if (isDrumroll(n.kind) || isBalloonLike(n.kind)) {
        const end = n.endIdx >= 0 ? notes[n.endIdx].time : n.time;
        this.scheduleRoll(n, end, from, to);
        continue;
      }
      if (n.time <= from || n.time > to) continue;
      const kind = isDonLike(n.kind) || n.kind === NoteKind.Kadon ? (isBigNote(n.kind) ? 'donBig' : 'don') : isKaLike(n.kind) ? (isBigNote(n.kind) ? 'kaBig' : 'ka') : null;
      if (kind) this.scheduleBuffer(kind, n.time);
      if (n.kind === NoteKind.Kadon) this.scheduleBuffer('ka', n.time);
    }
  }

  private scheduleRoll(head: TimedNote, end: number, from: number, to: number) {
    const interval = isBalloonLike(head.kind) ? Math.max(1000 / 30, (end - head.time) / Math.max(1, head.balloon)) : 1000 / 15;
    const count = isBalloonLike(head.kind) ? head.balloon : Infinity;
    let k = 0;
    for (let t = head.time; t <= end && k < count; t += interval, k++) {
      if (t > from && t <= to) this.scheduleBuffer(head.kind === NoteKind.RollBig || head.kind === NoteKind.RollH ? 'donBig' : 'don', t);
      if (t > to) break;
    }
  }

  private scheduleBuffer(kind: HitKind, chartTime: number) {
    const ctx = this.ctx!;
    const when = this.ctxTimeOf(chartTime);
    if (when < ctx.currentTime - 0.01) return;
    const s = ctx.createBufferSource();
    s.buffer = this.bufferOf(kind);
    s.connect(this.hitGain!);
    s.start(Math.max(when, ctx.currentTime));
    (s as unknown as { _end: number })._end = when + 1;
    this.scheduled.push(s);
  }
}

function lowerBound(notes: readonly TimedNote[], t: number): number {
  // ノーツは書かれた順（分岐があると時刻が前後する）なので、少し手前から探す
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].time < t - 5000) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** ドン・カッの音を合成する（著作権のある音源はアプリに入れない。自分の音は設定で選べる） */
function makeHitSounds(ctx: AudioContext) {
  const rate = ctx.sampleRate;
  const make = (dur: number, fn: (t: number) => number) => {
    const len = Math.floor(rate * dur);
    const buf = ctx.createBuffer(1, len, rate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = fn(i / rate);
    return buf;
  };
  let seed = 1;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  const don = (gain: number) =>
    make(0.25, (t) => {
      const f = 60 + 110 * Math.exp(-t * 30);
      const phase = 2 * Math.PI * (60 * t + (110 / 30) * (1 - Math.exp(-t * 30)));
      void f;
      return gain * (Math.sin(phase) * Math.exp(-t * 14) + 0.15 * noise() * Math.exp(-t * 60));
    });
  const ka = (gain: number) =>
    make(0.12, (t) => {
      const env = Math.exp(-t * 45);
      return gain * env * (0.55 * Math.sin(2 * Math.PI * 1250 * t) + 0.35 * Math.sin(2 * Math.PI * 2650 * t) + 0.35 * noise());
    });
  const tick = make(0.05, (t) => 0.5 * Math.exp(-t * 80) * Math.sin(2 * Math.PI * 1800 * t));
  const tickHi = make(0.06, (t) => 0.7 * Math.exp(-t * 70) * Math.sin(2 * Math.PI * 2600 * t));
  return { don: don(0.9), donBig: don(1.0), ka: ka(0.55), kaBig: ka(0.7), tick, tickHi };
}
