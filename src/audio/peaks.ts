/**
 * 波形の表示用データ（一定の長さごとの最小値・最大値）。
 * 曲ごとに1回だけ作り、拡大・縮小に合わせて必要な範囲をまとめて読む。
 */
const BLOCK = 128;

export class Peaks {
  /** BLOCK サンプルごとの最小値・最大値。粗い段も持つ（BLOCK×16, ×256） */
  private readonly levels: { size: number; min: Float32Array; max: Float32Array }[] = [];

  constructor(
    data: Float32Array,
    readonly sampleRate: number,
  ) {
    const n = Math.ceil(data.length / BLOCK);
    const min = new Float32Array(n);
    const max = new Float32Array(n);
    for (let b = 0; b < n; b++) {
      let lo = 1;
      let hi = -1;
      const end = Math.min(data.length, (b + 1) * BLOCK);
      for (let i = b * BLOCK; i < end; i++) {
        const v = data[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      min[b] = lo;
      max[b] = hi;
    }
    this.levels.push({ size: BLOCK, min, max });
    for (let k = 0; k < 2; k++) {
      const prev = this.levels[this.levels.length - 1];
      const m = Math.ceil(prev.min.length / 16);
      const mn = new Float32Array(m);
      const mx = new Float32Array(m);
      for (let b = 0; b < m; b++) {
        let lo = 1;
        let hi = -1;
        const end = Math.min(prev.min.length, (b + 1) * 16);
        for (let i = b * 16; i < end; i++) {
          if (prev.min[i] < lo) lo = prev.min[i];
          if (prev.max[i] > hi) hi = prev.max[i];
        }
        mn[b] = lo;
        mx[b] = hi;
      }
      this.levels.push({ size: prev.size * 16, min: mn, max: mx });
    }
  }

  /** 曲の [t0, t1) 秒の最小値・最大値（範囲の外なら [0, 0]） */
  range(t0: number, t1: number): [number, number] {
    const s0 = Math.max(0, Math.floor(t0 * this.sampleRate));
    const s1 = Math.floor(t1 * this.sampleRate);
    if (s1 <= s0) return [0, 0];
    const span = s1 - s0;
    // 1区間に16ブロック以上入るなら粗い段を使う
    let lv = this.levels[0];
    for (const l of this.levels) if (span / l.size >= 16) lv = l;
    const b0 = Math.floor(s0 / lv.size);
    const b1 = Math.min(lv.min.length, Math.max(b0 + 1, Math.ceil(s1 / lv.size)));
    if (b0 >= lv.min.length) return [0, 0];
    let lo = 1;
    let hi = -1;
    for (let b = b0; b < b1; b++) {
      if (lv.min[b] < lo) lo = lv.min[b];
      if (lv.max[b] > hi) hi = lv.max[b];
    }
    return hi < lo ? [0, 0] : [lo, hi];
  }
}

const cache = new WeakMap<AudioBuffer, Peaks>();

/** 曲の波形データ（左右の平均） */
export function peaksOf(buf: AudioBuffer): Peaks {
  let p = cache.get(buf);
  if (!p) {
    const ch0 = buf.getChannelData(0);
    let data = ch0;
    if (buf.numberOfChannels > 1) {
      const ch1 = buf.getChannelData(1);
      data = new Float32Array(ch0.length);
      for (let i = 0; i < ch0.length; i++) data[i] = (ch0[i] + ch1[i]) * 0.5;
    }
    p = new Peaks(data, buf.sampleRate);
    cache.set(buf, p);
  }
  return p;
}
