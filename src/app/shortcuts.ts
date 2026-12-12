/**
 * ショートカットキーの一覧（ヘルプ画面にもこの表を出す）。
 * PeepoDrumKit の既定のキー（Space 再生、Z/C 再生速度、←/→ 移動、Ctrl+O/S など）に合わせている。
 * キーの変更は 1-C で設定画面から行えるようにする。
 */
import type { AppController } from './controller';

export interface ShortcutDef {
  keys: string;
  label: string;
  where: '全体' | 'プレビュー・レーン' | 'テキスト欄';
}

export const SHORTCUTS: ShortcutDef[] = [
  { keys: 'Space', label: '再生／一時停止', where: 'プレビュー・レーン' },
  { keys: 'Ctrl+Enter', label: '再生／一時停止（テキスト欄でも効く。iPad は ⌘+Enter）', where: '全体' },
  { keys: 'Z / C', label: '再生速度を下げる／上げる（0.1ずつ。Shift で0.25、Alt で0.05ずつ）', where: 'プレビュー・レーン' },
  { keys: '[ / ]', label: 'ノーツの見た目の速さを下げる／上げる（tja の #SCROLL は変えない）', where: 'プレビュー・レーン' },
  { keys: '← / →', label: '1小節もどる／進む', where: 'プレビュー・レーン' },
  { keys: 'Home / End', label: '曲の最初／最後へ', where: 'プレビュー・レーン' },
  { keys: 'マウスホイール', label: '1拍ずつ移動（Shift で1小節ぶん）', where: 'プレビュー・レーン' },
  { keys: 'Esc', label: 'テキスト欄からプレビューへ移る（スペースで再生できるように）', where: 'テキスト欄' },
  { keys: 'Alt+Z / Alt+C', label: '再生速度を下げる／上げる', where: 'テキスト欄' },
  { keys: 'Alt+[ / Alt+]', label: '見た目の速さを下げる／上げる', where: 'テキスト欄' },
  { keys: 'Alt+B', label: '#BPMCHANGE を入れる（今のBPMが入る）', where: 'テキスト欄' },
  { keys: 'Alt+M', label: '#MEASURE を入れる', where: 'テキスト欄' },
  { keys: 'Alt+S', label: '#SCROLL を入れる（今のSCROLLが入る）', where: 'テキスト欄' },
  { keys: 'Alt+W', label: '#DELAY を入れる', where: 'テキスト欄' },
  { keys: 'Alt+G / Alt+Shift+G', label: '#GOGOSTART ／ #GOGOEND を入れる', where: 'テキスト欄' },
  { keys: 'Alt+N / Alt+Shift+N', label: '#BARLINEOFF ／ #BARLINEON を入れる', where: 'テキスト欄' },
  { keys: 'Alt+H / Alt+Shift+H', label: '#HBSCROLL ／ #BMSCROLL を入れる', where: 'テキスト欄' },
  { keys: 'Alt+Y', label: '#LYRIC を入れる', where: 'テキスト欄' },
  { keys: '#', label: '命令の候補を出す（↑↓で選んで Enter）', where: 'テキスト欄' },
  { keys: 'Ctrl+/', label: '行を // でコメントにする／戻す', where: 'テキスト欄' },
  { keys: 'Ctrl+F', label: '検索・置換', where: 'テキスト欄' },
  { keys: 'Ctrl+Z / Ctrl+Y', label: '元に戻す／やり直す（何段階でも）', where: '全体' },
  { keys: 'Ctrl+O', label: 'tja を開く', where: '全体' },
  { keys: 'Ctrl+Shift+O', label: '曲のフォルダを開く', where: '全体' },
  { keys: 'Ctrl+S', label: '保存（初期設定は別名保存）', where: '全体' },
  { keys: 'Ctrl+Shift+S', label: '別名で保存', where: '全体' },
  { keys: 'F1 / ?', label: 'この一覧を出す', where: '全体' },
];

function inTextInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.closest) return false;
  if (el.closest('.cm-editor')) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function installShortcuts(c: AppController): void {
  window.addEventListener(
    'keydown',
    (e) => {
      // テキスト欄（CodeMirror）が処理したキーは二重に動かさない
      if (e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key;
      const lower = k.length === 1 ? k.toLowerCase() : k;
      // どこでも効くもの
      if (mod && !e.altKey) {
        if (lower === 's') {
          e.preventDefault();
          void c.save(e.shiftKey);
          return;
        }
        if (lower === 'o') {
          e.preventDefault();
          void (e.shiftKey ? c.openFolder() : c.open());
          return;
        }
        if (k === 'Enter') {
          e.preventDefault();
          c.togglePlay();
          return;
        }
      }
      if (k === 'F1') {
        e.preventDefault();
        c.ui?.showHelp();
        return;
      }
      if (inTextInput(e.target)) return;
      // ダイアログが開いているときは何もしない
      if (document.querySelector('dialog[open]')) return;
      if (mod && !e.altKey) {
        if (lower === 'z' && !e.shiftKey) {
          e.preventDefault();
          c.undo();
        } else if (lower === 'y' || (lower === 'z' && e.shiftKey)) {
          e.preventDefault();
          c.redo();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      const speedMode = e.shiftKey ? 'rough' : e.altKey ? 'precise' : 'normal';
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          c.togglePlay();
          return;
        case 'KeyZ':
          e.preventDefault();
          c.stepSpeed(-1, speedMode);
          return;
        case 'KeyC':
          e.preventDefault();
          c.stepSpeed(1, speedMode);
          return;
        case 'ArrowLeft':
          e.preventDefault();
          c.stepMeasure(-1);
          return;
        case 'ArrowRight':
          e.preventDefault();
          c.stepMeasure(1);
          return;
        case 'Home':
          e.preventDefault();
          c.goStart();
          return;
        case 'End':
          e.preventDefault();
          c.goEnd();
          return;
      }
      // [ ] は日本語キーボードと英語キーボードで位置が違うので、文字で判定する
      if (k === '[' || k === '「') {
        e.preventDefault();
        c.stepScrollRate(-1);
        return;
      }
      if (k === ']' || k === '」') {
        e.preventDefault();
        c.stepScrollRate(1);
        return;
      }
      if (k === '?') {
        e.preventDefault();
        c.ui?.showHelp();
      }
    },
    { capture: false },
  );
}
