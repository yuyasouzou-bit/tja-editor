/**
 * アプリの入口。3つのウィンドウ（テキスト・プレビュー・レーン）と作業場をつなぐ。
 */
import { mount } from 'svelte';
import './vendor/dockview.css';
import './styles.css';
import App from './ui/App.svelte';
import { Workspace } from './editor/workspace';
import { TextPanel } from './text/textPanel';
import { PreviewPanel } from './preview/previewPanel';
import { LanePanel } from './lanes/lanePanel';
import { DensityPanel } from './stats/densityPanel';
import { CheckPanel } from './check/checkPanel';
import { Layout } from './ui/layout';
import { AppController } from './app/controller';
import { installShortcuts } from './app/shortcuts';

const ws = new Workspace();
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
const check = new CheckPanel(ws, { jump: (it) => controller.jumpTo(it) });

const controller: AppController = new AppController(ws, text, preview);
controller.lanes = lanes;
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
        { id: 'check', title: 'チェック', element: check.element },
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

// 開発用: コンソールから中身を見られるようにする
(window as unknown as { tjaEditor: unknown }).tjaEditor = { ws, controller, lanes };
