/**
 * 新しい版が公開されていないか調べる。
 *
 * iPad のホーム画面に追加したアプリや開きっぱなしのタブは、閉じても裏で残り、
 * 開き直しても読み込み直しにならない。そのため、直したはずの不具合が古い版のまま続くことがある。
 * 画面に戻ってきたときに公開中のページを見て、いま動いている版と違えば知らせる。
 */

/** index.html から、アプリ本体（assets/index-….js）の名前を取り出す。名前には版が入っている */
export function entryName(html: string): string | null {
  return /<script\b[^>]*\bsrc="[^"]*?assets\/(index-[^"/?]+\.js)"/.exec(html)?.[1] ?? null;
}

export interface UpdateOptions {
  /** いま読み込み直しても失うものがないか（譜面を開いていない、など） */
  canReload: () => boolean;
  /** 新しい版があるが、勝手に読み込み直せないとき */
  onAvailable: () => void;
}

const TRIED_KEY = 'tja-editor-updated-to';
const INTERVAL = 30_000;

export function watchUpdates(o: UpdateOptions): void {
  const current = entryName(document.documentElement.outerHTML);
  if (!current) return;
  let last = -Infinity;
  const check = async () => {
    if (document.visibilityState !== 'visible' || performance.now() - last < INTERVAL) return;
    last = performance.now();
    let latest: string | null;
    try {
      // 端末に保存した版ではなく、必ず公開中のものを見る
      const res = await fetch(`./index.html?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      latest = entryName(await res.text());
    } catch {
      return; // オフライン
    }
    if (!latest || latest === current) return;
    // 同じ版への自動の読み込み直しは1回だけ（くり返し続けないように）
    let tried = true;
    try {
      tried = sessionStorage.getItem(TRIED_KEY) === latest;
      if (!tried && o.canReload()) {
        sessionStorage.setItem(TRIED_KEY, latest);
        location.reload();
        return;
      }
    } catch {
      // 記録できないときは、自動では読み込み直さない
    }
    o.onAvailable();
  };
  document.addEventListener('visibilitychange', () => void check());
  window.addEventListener('pageshow', () => void check());
  void check();
}
