/**
 * タップで BPM を測る。叩いた時刻（ms）の並びから、いちばん当てはまる一定の間隔を出す（最小二乗）。
 */

/** 前のタップからこれ以上あいたら、測り直す（ms） */
export const TAP_RESET_MS = 2000;

export function bpmFromTaps(times: readonly number[]): number | null {
  const n = times.length;
  if (n < 2) return null;
  // i 番目のタップの時刻 ≈ a + i × 間隔
  const mi = (n - 1) / 2;
  const mt = times.reduce((s, t) => s + t, 0) / n;
  let num = 0;
  let den = 0;
  times.forEach((t, i) => {
    num += (i - mi) * (t - mt);
    den += (i - mi) ** 2;
  });
  const interval = num / den;
  if (!(interval > 0)) return null;
  return 60000 / interval;
}

/** 表示や BPM: に入れる値。整数に近ければ整数にする */
export function roundBpm(bpm: number): string {
  const r = Math.round(bpm);
  if (Math.abs(bpm - r) < 0.3) return String(r);
  return (Math.round(bpm * 10) / 10).toFixed(1);
}

export class TapTempo {
  private times: number[] = [];

  /** 叩いた。今の BPM（2回目から）と回数を返す */
  tap(now: number): { bpm: number | null; count: number } {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && now - last > TAP_RESET_MS) this.times = [];
    this.times.push(now);
    if (this.times.length > 32) this.times.shift();
    return { bpm: bpmFromTaps(this.times), count: this.times.length };
  }

  reset(): void {
    this.times = [];
  }
}
