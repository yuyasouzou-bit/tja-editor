/**
 * アプリの入口。3つのウィンドウ（テキスト・プレビュー・レーン）と作業場をつなぐ。
 */
import { applyTheme } from './ui/themeColors';
import { mount } from 'svelte';
import './vendor/dockview.css';
import './styles.css';
import App from './ui/App.svelte';
import { Workspace } from './editor/workspace';
import { TextPanel } from './text/textPanel';
import { PreviewPanel } from './preview/previewPanel';
import { LanePanel } from './lanes/lanePanel';
import { DensityPanel } from './stats/densityPanel';
import { HandsPanel } from './stats/handsPanel';
import { ScrollPanel } from './gimmick/scrollPanel';
import { CheckPanel } from './check/checkPanel';
import { DiffPanel } from './diff/diffPanel';
import { SongsPanel } from './songs/songsPanel';
import { Layout } from './ui/layout';
import { AppController } from './app/controller';
import { TrialMode } from './play/trialMode';
import { installShortcuts } from './app/shortcuts';
import { watchUpdates } from './app/update';

const ws = new Workspace();
// 保存してある見た目（色）を、画面を作る前に当てる
applyTheme(ws.settings.theme);
let preview: PreviewPanel;
const text = new TextPanel(ws, {
  togglePlay: () => ws.playback.toggle(),
  changeSpeed: (d) => controller.stepSpeed(d > 0 ? 1 : -1),
  changeScrollRate: (d) => controller.stepScrollRate(d > 0 ? 1 : -1),
  focusPreview: () => preview.focus(),
});
preview = new PreviewPanel(ws);
const lanes = new LanePanel(ws);
const density = new DensityPanel(ws);
const hands = new HandsPanel(ws);
const scrollGraph = new ScrollPanel(ws);
const check = new CheckPanel(ws, { jump: (it) => controller.jumpTo(it) });
const diff = new DiffPanel(ws, {
  jump: (line, section, chart, branch) => controller.jumpTo({ severity: 'info', message: '', line, section, chart, branch }),
});

const controller: AppController = new AppController(ws, text, preview);
const songs = new SongsPanel(ws, { open: (set) => controller.openSet(set) });
controller.lanes = lanes;
controller.songsRoot = () => songs.root;
const trial = new TrialMode(ws);
controller.trial = trial;
trial.getSelection = () => lanes.rangeTimes();
trial.onStart = () => {
  if (lanes.recording) lanes.toggleRecording();
  if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.cm-editor')) preview.focus();
};
lanes.trialKey = (pad, repeat) => {
  if (!trial.active || !ws.playback.isPlaying) return false;
  if (!repeat) trial.hit(pad);
  return true;
};
preview.trialView = () => trial.view();
trial.events.on('state', () => preview.invalidate());
check.refresh();

mount(App, {
  target: document.getElementById('app')!,
  props: {
    c: controller,
    layoutHost: (el: HTMLElement) => {
      controller.layout = new Layout(el, [
        { id: 'text', title: 'テキスト', element: text.element },
        { id: 'preview', title: 'プレビュー', element: preview.element },
        { id: 'lanes', title: 'レーン', element: lanes.element },
        { id: 'density', title: '密度', element: density.element },
        { id: 'hands', title: '運手', element: hands.element },
        { id: 'scroll', title: 'スクロール', element: scrollGraph.element },
        { id: 'check', title: 'チェック', element: check.element },
        { id: 'diff', title: '差分', element: diff.element },
        { id: 'songs', title: '曲一覧', element: songs.element },
      ]);
    },
  },
});
installShortcuts(controller);

// 保存していない変更があるときは、閉じる前に確認する
window.addEventListener('beforeunload', (e) => {
  if (ws.docs.some((d) => d.dirty)) e.preventDefault();
});

// 公開版ではオフラインでも開けるようにする（開発中は使わない）
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
// 古い版のまま開きっぱなしにならないように、新しい版が出たら切り替える
if (import.meta.env.PROD) {
  watchUpdates({
    canReload: () =>
      ws.docs.length === 0 && songs.isEmpty && !document.querySelector('dialog[open], input[type="file"]'),
    onAvailable: () => controller.ui?.showUpdate(),
  });
}

// 開発用: コンソールから中身を見られるようにする
(window as unknown as { tjaEditor: unknown }).tjaEditor = { ws, controller, lanes };
