/**
 * キャンバスで描く色を、CSS の変数（styles.css の :root やテーマ）から読む。
 * テーマを切り替えたら clearThemeColors() で読み直す。
 */
const cache = new Map<string, string>();
let stamp = 0;

export type ThemeName = 'dark' | 'light' | 'opentaiko' | 'proseka';

export const THEME_LABELS: Record<ThemeName, string> = {
  dark: 'ダーク（いつもの）',
  light: 'ライト（明るい）',
  opentaiko: 'OpenTaiko風',
  proseka: 'プロセカ風',
};

/** html に data-theme を付けて、画面の色を切り替える */
export function applyTheme(name: ThemeName): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (name === 'dark') delete root.dataset.theme;
  else root.dataset.theme = name;
  clearThemeColors();
}

/** テーマを変えるたびに増える数（色を覚えておく所が、読み直しの合図に使う） */
export function themeStamp(): number {
  return stamp;
}

/** #rrggbb の色を、f（0〜1）の分だけ黒に近づける。#rrggbb でなければそのまま返す */
export function darken(color: string, f: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * (1 - f))));
  const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

export function themeColor(name: string, fallback: string): string {
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  let v = '';
  if (typeof document !== 'undefined') v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const out = v || fallback;
  cache.set(name, out);
  return out;
}

export function clearThemeColors(): void {
  cache.clear();
  stamp++;
}
