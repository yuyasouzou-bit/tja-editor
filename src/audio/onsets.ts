/**
 * 音の立ち上がり（オンセット）を曲から探す。OFFSET の推定と、波形の上の印に使う。
 *
 * やり方：曲を約22kHzに落とし、短い区間ごとに周波数の強さを出して、前の区間より強くなった量（スペクトルフラックス）を足す。
 * この量が周りより大きく盛り上がった所を「立ち上がり」とする。
 */

export interface OnsetData {
  /** 1区間の長さ（秒） */
  hopSec: number;
  /** env[k] の時刻（秒）= t0 + k × hopSec */
  t0: number;
  /** 立ち上がりの強さ（0〜1 くらい。なめらかにしたもの） */
  env: Float32Array;
  /** 立ち上がりの時刻（秒・曲の頭から） */
  onsets: number[];
}

const WIN = 512;
const HOP = 128;

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k];
        const ai = im[i + k];
        const br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ar + br;
        im[i + k] = ai + bi;
        re[i + k + len / 2] = ar - br;
        im[i + k + len / 2] = ai - bi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** 曲（モノラル）から立ち上がりを探す */
export function computeOnsets(data: Float32Array, sampleRate: number): OnsetData {
  // 約22kHzに落とす
  const ds = Math.max(1, Math.round(sampleRate / 22050));
  const sr = sampleRate / ds;
  const n = Math.floor(data.length / ds);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < ds; k++) s += data[i * ds + k];
    x[i] = s / ds;
  }
  const frames = Math.max(0, Math.floor((n - WIN) / HOP) + 1);
  const hann = new Float64Array(WIN);
  for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  const half = WIN / 2;
  let prev = new Float64Array(half);
  let cur = new Float64Array(half);
  const flux = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    for (let i = 0; i < WIN; i++) {
      re[i] = x[off + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    let sum = 0;
    for (let k = 1; k < half; k++) {
      const m = Math.log1p(100 * Math.hypot(re[k], im[k]));
      cur[k] = m;
      const d = m - prev[k];
      if (d > 0) sum += d;
    }
    flux[f] = f === 0 ? 0 : sum;
    [prev, cur] = [cur, prev];
  }
  // 周りの平均を引いて、盛り上がりだけを残す
  const R = 16;
  const env = new Float32Array(frames);
  let acc = 0;
  for (let i = 0; i < Math.min(frames, R); i++) acc += flux[i];
  for (let f = 0; f < frames; f++) {
    if (f + R < frames) acc += flux[f + R];
    if (f - R - 1 >= 0) acc -= flux[f - R - 1];
    const cnt = Math.min(frames - 1, f + R) - Math.max(0, f - R) + 1;
    env[f] = Math.max(0, flux[f] - acc / cnt);
  }
  let max = 0;
  for (const v of env) if (v > max) max = v;
  if (max > 0) for (let f = 0; f < frames; f++) env[f] /= max;
  // 区間の真ん中を、その区間の時刻とする
  const hopSec = HOP / sr;
  const t0 = (WIN / 2) / sr;
  // 立ち上がりの印：周り ±3 区間でいちばん大きく、ある程度の強さがあるところ
  const onsets: number[] = [];
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, frames);
  const th = Math.max(0.05, mean * 3);
  let last = -1e9;
  for (let f = 1; f < frames - 1; f++) {
    const v = env[f];
    if (v < th) continue;
    let peak = true;
    for (let k = Math.max(0, f - 3); k <= Math.min(frames - 1, f + 3); k++) {
      if (env[k] > v) {
        peak = false;
        break;
      }
    }
    if (!peak) continue;
    const t = t0 + f * hopSec;
    if (t - last < 0.03) continue;
    onsets.push(t);
    last = t;
  }
  return { hopSec, t0, env, onsets };
}

function envAt(d: OnsetData, sec: number): number {
  const p = (sec - d.t0) / d.hopSec;
  const i = Math.floor(p);
  if (i < 0 || i + 1 >= d.env.length) return 0;
  const a = p - i;
  return d.env[i] * (1 - a) + d.env[i + 1] * a;
}

export interface OffsetEstimate {
  /** ノーツを何ms遅らせると曲の立ち上がりに合うか（＋で遅く） */
  shiftMs: number;
  /** 合い方の目安：'high' | 'mid' | 'low' */
  confidence: 'high' | 'mid' | 'low';
  /** 使ったノーツの数 */
  used: number;
}

/**
 * ノーツの時刻（秒・曲の頭から）を少しずつずらして、立ち上がりといちばん重なるずれを探す。
 * rangeMs の範囲（±）で 1ms ずつ調べる。
 */
export function estimateShift(d: OnsetData, noteSec: readonly number[], rangeMs = 300): OffsetEstimate | null {
  const dur = d.t0 + d.env.length * d.hopSec;
  const notes = noteSec.filter((s) => s > 0.2 && s < dur - 0.2);
  if (notes.length < 8) return null;
  // 多すぎるときは間引く（調べる時間を短くする）
  const step = Math.ceil(notes.length / 3000);
  const use = notes.filter((_, i) => i % step === 0);
  // 少しなめらかにした強さ（±1区間）で数える
  const smooth = (s: number) => (envAt(d, s - d.hopSec) + 2 * envAt(d, s) + envAt(d, s + d.hopSec)) / 4;
  const scores: number[] = [];
  let best = -Infinity;
  let bestMs = 0;
  for (let ms = -rangeMs; ms <= rangeMs; ms++) {
    let sum = 0;
    for (const s of use) sum += smooth(s + ms / 1000);
    const v = sum / use.length;
    scores.push(v);
    if (v > best) {
      best = v;
      bestMs = ms;
    }
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length) || 1e-9;
  const z = (best - mean) / sd;
  // 調べた幅のはしで止まったときは、本当はもっとずれているかもしれない
  const atEdge = Math.abs(bestMs) >= rangeMs;
  return { shiftMs: bestMs, confidence: atEdge ? 'low' : z > 4 ? 'high' : z > 2.5 ? 'mid' : 'low', used: use.length };
}

const cache = new WeakMap<AudioBuffer, OnsetData>();

/** 曲ごとに1回だけ計算する */
export function onsetsOf(buf: AudioBuffer): OnsetData {
  let d = cache.get(buf);
  if (!d) {
    const n = buf.length;
    const mono = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += ch[i] / buf.numberOfChannels;
    }
    d = computeOnsets(mono, buf.sampleRate);
    cache.set(buf, d);
  }
  return d;
}

export function hasOnsets(buf: AudioBuffer): boolean {
  return cache.has(buf);
}
