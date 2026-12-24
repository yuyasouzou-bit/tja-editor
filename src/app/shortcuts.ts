/**
 * ショートカットキーの一覧（ヘルプ画面にもこの表を出す）。
 * PeepoDrumKit の既定のキー（Space 再生、Z/C 再生速度、←/→ 移動、Ctrl+O/S など）に合わせている。
 * キーの変更は 1-C で設定画面から行えるようにする。
 */
import type { AppController } from './controller';
import { actionOf } from './keys';

export interface ShortcutDef {
  keys: string;
  label: string;
  where: '全体' | 'プレビュー・レーン' | 'プレビュー' | 'レーン' | 'テキスト欄';
}

export const SHORTCUTS: ShortcutDef[] = [
  { keys: 'Space', label: '再生／一時停止', where: 'プレビュー・レーン' },
  { keys: 'Ctrl+Enter', label: '再生／一時停止（テキスト欄でも効く。iPad は ⌘+Enter）', where: '全体' },
  { keys: 'Z / C', label: '再生速度を下げる／上げる（0.1ずつ。Shift で0.25、Alt で0.05ずつ）', where: 'プレビュー・レーン' },
  { keys: '[ / ]', label: 'ノーツの見た目の速さを下げる／上げる（tja の #SCROLL は変えない）', where: 'プレビュー・レーン' },
  { keys: '← / →', label: '1小節もどる／進む', where: 'プレビュー' },
  { keys: 'Home / End', label: '曲の最初／最後へ', where: 'プレビュー・レーン' },
  { keys: 'マウスホイール', label: '1拍ずつ移動（Shift で1小節ぶん）', where: 'プレビュー' },
  { keys: 'L', label: '区間ループ（レーンで選んだ範囲、なければ今の小節）。もう一度で解除', where: '全体' },
  { keys: 'M', label: 'メトロノームの入／切', where: '全体' },
  { keys: 'O / P', label: 'OFFSET を −0.01／＋0.01 秒（Shift で 0.1 秒）。OFFSET: の行だけ書き換えます', where: '全体' },
  { keys: 'T', label: 'タップで BPM を測る（曲に合わせて4回以上叩く。上の「タップ」の数字を押すと BPM: に入れられます）', where: '全体' },
  { keys: 'Alt+1 / 2 / 3', label: '分岐を 普通／玄人／達人 に切り替える（レーン・テキスト・プレビュー・密度がそろって切り替わる）', where: '全体' },
  { keys: 'Alt+T', label: '試し打ちモードの開始／終わり。区間（レーンで選んだ範囲、区間ループ、なければ今の小節から最後まで）を再生し、8キーで叩くと 良・可・不可 が出る', where: '全体' },
  { keys: 'Ctrl+R', label: 'リアルタイム打ち込み（録音）の開始／終わり。再生中に 8キーで叩くとノーツが入る', where: '全体' },
  { keys: 'D F J K', label: 'カーソルの位置にドンを置く（Shift で大ドン）。キーは「設定」で変えられます', where: 'レーン' },
  { keys: 'E R U I', label: 'カーソルの位置にカッを置く（Shift で大カッ）', where: 'レーン' },
  { keys: '1〜9', label: 'その記号を置く（5 6 7 9 は範囲または1拍の長さの連打・風船）。0 で消す', where: 'レーン' },
  { keys: '← / →', label: 'グリッド1つぶん動く（Ctrl で1小節。Shift で範囲を選ぶ）', where: 'レーン' },
  { keys: '↑ / ↓', label: 'グリッドを細かく／粗く（4〜192分）', where: 'レーン' },
  { keys: 'W', label: '面（ドン）⇔縁（カッ）を反転（選んだノーツ、なければカーソルの位置）。レーンの上の「面⇔縁」ボタンでも', where: 'レーン' },
  { keys: 'Q', label: '大小の切り替え（連打⇔大連打、風船⇔くすだま も）', where: 'レーン' },
  { keys: 'H', label: '選んだ範囲を左右反転', where: 'レーン' },
  { keys: 'Delete / Backspace', label: '選んだノーツ・マーカー（命令）を消す', where: 'レーン' },
  { keys: 'Ctrl+C / X / V / A', label: 'コピー／切り取り／カーソルの位置に貼り付け／ノーツを全部選ぶ。BPM・SCROLL などのマーカーもコピーできます', where: 'レーン' },
  { keys: 'Shift / Ctrl+クリック', label: 'ノーツやマーカーをいくつも選ぶ', where: 'レーン' },
  { keys: 'Tab', label: '選択ツール ⇔ ペン（ドン）の切り替え', where: 'レーン' },
  { keys: 'Esc', label: '選択を外す', where: 'レーン' },
  { keys: 'Alt+B / M / S / W / G / N / Y', label: 'カーソルの位置に BPM・拍子・SCROLL・DELAY・ゴーゴー・小節線・歌詞 を入れる', where: 'レーン' },
  { keys: 'ダブルクリック', label: '命令の値を変える（空いた場所ならその命令を入れる）。風船は打数を変える', where: 'レーン' },
  { keys: 'ドラッグ', label: '囲んだレーンのノーツ・マーカーを選ぶ。ノーツをつかむと移動、連打の終わりをつかむと長さを変える', where: 'レーン' },
  { keys: '右クリック', label: 'ノーツを消す', where: 'レーン' },
  { keys: 'ホイール / Ctrl+ホイール', label: '左右に動かす／拡大・縮小（中ボタンか Alt+ドラッグでもつかんで動かせる）', where: 'レーン' },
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
  { keys: 'Alt+PageUp / PageDown', label: '開いている譜面（上のタブ）を前／次に切り替える。戻ると前の再生位置から', where: '全体' },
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

function isFormField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  const tag = el?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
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
      if (actionOf(e, c.ws.settings.keymap, ['record'])) {
        e.preventDefault();
        c.toggleRecord();
        return;
      }
      if (actionOf(e, c.ws.settings.keymap, ['trial']) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        c.toggleTrial();
        return;
      }
      // 試し打ち中で再生中なら、8キーで叩く（テキスト欄にいても文字は入れない）
      if (c.trial?.active && c.ws.playback.isPlaying && !document.querySelector('dialog[open]') && !isFormField(e.target)) {
        const a = actionOf(e, c.ws.settings.keymap, ['don', 'ka']);
        if (a === 'don' || a === 'ka') {
          e.preventDefault();
          if (!e.repeat) c.trial.hit(a);
          return;
        }
      }
      if (k === 'F1') {
        e.preventDefault();
        c.ui?.showHelp();
        return;
      }
      // Alt+1〜3: 分岐（普通・玄人・達人）の切り替え。テキスト欄でも効く
      if (e.altKey && !mod && /^(Digit|Numpad)[123]$/.test(e.code) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        c.setBranch(Number(e.code.slice(-1)) - 1);
        return;
      }
      // Alt+PageUp／PageDown: 開いている譜面（上のタブ）を切り替える。テキスト欄でも効く
      if (e.altKey && !mod && (e.code === 'PageUp' || e.code === 'PageDown') && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        c.ws.switchDoc(e.code === 'PageUp' ? -1 : 1);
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
      const map = c.ws.settings.keymap;
      const action = actionOf(e, map);
      // 録音中で再生中なら、8キーでノーツを打ち込む
      if ((action === 'don' || action === 'ka') && c.lanes?.recording && c.ws.playback.isPlaying) {
        e.preventDefault();
        if (!e.repeat) c.lanes.recordHit(action, e.code, e.shiftKey);
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      const speedMode = e.shiftKey ? 'rough' : e.altKey ? 'precise' : 'normal';
      switch (action) {
        case 'play':
          e.preventDefault();
          c.togglePlay();
          return;
        case 'speedDown':
          e.preventDefault();
          c.stepSpeed(-1, speedMode);
          return;
        case 'speedUp':
          e.preventDefault();
          c.stepSpeed(1, speedMode);
          return;
        case 'scrollDown':
          e.preventDefault();
          c.stepScrollRate(-1);
          return;
        case 'scrollUp':
          e.preventDefault();
          c.stepScrollRate(1);
          return;
        case 'loop':
          e.preventDefault();
          c.toggleLoop();
          return;
        case 'metronome':
          e.preventDefault();
          c.toggleMetronome();
          return;
        case 'offsetDown':
        case 'offsetUp':
          e.preventDefault();
          c.stepOffset(action === 'offsetUp' ? 1 : -1, e.shiftKey ? 0.1 : 0.01);
          return;
        case 'tapBpm':
          e.preventDefault();
          if (!e.repeat) c.tap();
          return;
      }
      switch (e.code) {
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
      if (k === '?') {
        e.preventDefault();
        c.ui?.showHelp();
      }
    },
    { capture: false },
  );
}
