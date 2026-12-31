/**
 * レーンの各段の高さを決める。
 *
 * ふだんは full の高さ（余った分はノーツの段に足す）。高さが足りないとき（iPad の横向きなど）は、
 * 一番下の波形がはみ出さないように、min まで少しずつ縮める。それでも足りなければ全体を同じ割合で縮める。
 */
export interface RowSpec {
  full: number;
  min: number;
}

export function fitRowHeights(rows: readonly RowSpec[], stretch: number, height: number): number[] {
  const full = rows.reduce((a, r) => a + r.full, 0);
  const min = rows.reduce((a, r) => a + r.min, 0);
  if (height >= full) return rows.map((r, i) => (i === stretch ? r.full + height - full : r.full));
  const k = Math.max(0, (height - min) / (full - min));
  const s = Math.min(1, height / min);
  // 境目を丸めて、段の間にすき間やはみ出しが出ないようにする
  let sum = 0;
  let prev = 0;
  return rows.map((r) => {
    sum += (r.min + (r.full - r.min) * k) * s;
    const y = Math.round(sum);
    const h = y - prev;
    prev = y;
    return h;
  });
}
