/**
 * キャンバスで描く色を、CSS の変数（styles.css の :root やテーマ）から読む。
 * テーマを切り替えたら clearThemeColors() で読み直す。
 */
const cache = new Map<string, string>();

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
}
