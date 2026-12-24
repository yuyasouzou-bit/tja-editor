/**
 * 変えられるキーの割り当て。
 *
 * キーは「Ctrl+Alt+Shift+」と KeyboardEvent.code（キーの場所）で表す（例: 'KeyD', 'Ctrl+KeyR'）。
 * '[' ']' のように、日本語キーボードと英語キーボードで場所が違うものは 'char:[' のように文字で表す。
 */
export type KeyAction =
  | 'don'
  | 'ka'
  | 'play'
  | 'speedDown'
  | 'speedUp'
  | 'scrollDown'
  | 'scrollUp'
  | 'flip'
  | 'size'
  | 'mirror'
  | 'loop'
  | 'metronome'
  | 'record'
  | 'offsetDown'
  | 'offsetUp'
  | 'tapBpm'
  | 'trial';

export interface KeyActionDef {
  id: KeyAction;
  label: string;
  defaults: string[];
  /** Shift・Alt を押していても反応する（Shift で大きい音符、など別の意味に使う） */
  loose?: boolean;
}

export const KEY_ACTIONS: KeyActionDef[] = [
  { id: 'don', label: 'ドン（Shift で大ドン）', defaults: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'], loose: true },
  { id: 'ka', label: 'カッ（Shift で大カッ）', defaults: ['KeyE', 'KeyR', 'KeyU', 'KeyI'], loose: true },
  { id: 'play', label: '再生／一時停止', defaults: ['Space'] },
  { id: 'speedDown', label: '再生速度を下げる', defaults: ['KeyZ'], loose: true },
  { id: 'speedUp', label: '再生速度を上げる', defaults: ['KeyC'], loose: true },
  { id: 'scrollDown', label: '見た目の速さを下げる', defaults: ['char:[', 'char:「'] },
  { id: 'scrollUp', label: '見た目の速さを上げる', defaults: ['char:]', 'char:」'] },
  { id: 'flip', label: '面（ドン）⇔縁（カッ）反転（レーン）', defaults: ['KeyW'] },
  { id: 'size', label: '大小の切り替え（レーン）', defaults: ['KeyQ'] },
  { id: 'mirror', label: '左右反転（レーン）', defaults: ['KeyH'] },
  { id: 'loop', label: '区間ループ', defaults: ['KeyL'] },
  { id: 'metronome', label: 'メトロノーム', defaults: ['KeyM'] },
  { id: 'record', label: 'リアルタイム打ち込み（録音）', defaults: ['Ctrl+KeyR'] },
  { id: 'offsetDown', label: 'OFFSET を −0.01 秒（Shift で −0.1）', defaults: ['KeyO'], loose: true },
  { id: 'offsetUp', label: 'OFFSET を ＋0.01 秒（Shift で ＋0.1）', defaults: ['KeyP'], loose: true },
  { id: 'tapBpm', label: 'タップで BPM を測る', defaults: ['KeyT'] },
  { id: 'trial', label: '試し打ちモード（判定あり）', defaults: ['Alt+KeyT'] },
];

export type KeyMap = Partial<Record<KeyAction, string[]>>;

export function bindingsOf(map: KeyMap, id: KeyAction): string[] {
  const def = KEY_ACTIONS.find((a) => a.id === id)!;
  return map[id] ?? def.defaults;
}

/** キーを押したときの割り当ての文字列（設定画面でキーを覚えるとき） */
export function bindingFromEvent(e: KeyboardEvent): string | null {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return null;
  const mods = `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}`;
  return mods + e.code;
}

function matches(e: KeyboardEvent, b: string, loose: boolean): boolean {
  const parts = b.split('+');
  // 'char:+' のような + 自体の割り当てにも対応
  let key = parts.pop()!;
  if (key === '' && b.endsWith('+')) key = '+';
  const ctrl = parts.includes('Ctrl');
  const alt = parts.includes('Alt');
  const shift = parts.includes('Shift');
  if ((e.ctrlKey || e.metaKey) !== ctrl) return false;
  if (!loose && (e.altKey !== alt || e.shiftKey !== shift)) return false;
  if (key.startsWith('char:')) return e.key === key.slice(5);
  return e.code === key;
}

/** 押されたキーがどの操作か（なければ null） */
export function actionOf(e: KeyboardEvent, map: KeyMap, only?: readonly KeyAction[]): KeyAction | null {
  for (const a of KEY_ACTIONS) {
    if (only && !only.includes(a.id)) continue;
    for (const b of bindingsOf(map, a.id)) if (matches(e, b, !!a.loose)) return a.id;
  }
  return null;
}

/** 画面に出す名前（'Ctrl+KeyR' → 'Ctrl+R'） */
export function keyLabel(b: string): string {
  return b
    .split('+')
    .map((p) =>
      p.startsWith('char:')
        ? p.slice(5)
        : p.startsWith('Key')
          ? p.slice(3)
          : p.startsWith('Digit')
            ? p.slice(5)
            : p === 'Space'
              ? 'スペース'
              : p.replace(/^Arrow/, '矢印').replace(/^Numpad/, 'テンキー'),
    )
    .join('+');
}
