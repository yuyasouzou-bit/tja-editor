/**
 * ウィンドウの配置。
 * - 広い画面: dockview（ドッキング）。ウィンドウの境目をドラッグして大きさを変え、タブをドラッグして場所を変えられる。
 * - 狭い画面（iPad の縦向きなど）: 上のタブで1つずつ切り替えて表示する。
 */
import { createDockview, themeDark, type DockviewApi, type IContentRenderer } from 'dockview-core';

export type PanelId = 'text' | 'preview' | 'lanes' | 'density' | 'hands' | 'scroll' | 'check' | 'diff' | 'songs';

export interface PanelDef {
  id: PanelId;
  title: string;
  element: HTMLElement;
}

const LAYOUT_KEY = 'tja-editor.layout.v1';
const NARROW_WIDTH = 900;

export class Layout {
  private api: DockviewApi | null = null;
  private mode: 'dock' | 'tabs' | null = null;
  private readonly dockHost: HTMLElement;
  private readonly tabsHost: HTMLElement;
  private readonly tabBar: HTMLElement;
  private readonly tabBody: HTMLElement;
  private activeTab: PanelId = 'preview';
  private splitTabs = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly panels: PanelDef[],
  ) {
    this.dockHost = document.createElement('div');
    this.dockHost.className = 'dock-host';
    this.tabsHost = document.createElement('div');
    this.tabsHost.className = 'tabs-host';
    this.tabBar = document.createElement('div');
    this.tabBar.className = 'tabs-bar';
    this.tabBody = document.createElement('div');
    this.tabBody.className = 'tabs-body';
    this.tabsHost.append(this.tabBar, this.tabBody);
    this.root.append(this.dockHost, this.tabsHost);
    new ResizeObserver(() => this.update()).observe(this.root);
    this.update();
  }

  /** 配置を最初の形に戻す */
  reset(): void {
    localStorage.removeItem(LAYOUT_KEY);
    if (this.mode === 'dock') {
      this.api?.dispose();
      this.api = null;
      this.mode = null;
      this.update();
    }
  }

  /** そのウィンドウを前に出す（狭い画面ではタブを切り替える） */
  show(id: PanelId): void {
    if (this.mode === 'tabs') {
      this.activeTab = id;
      this.renderTabs();
    } else {
      this.api?.getPanel(id)?.api.setActive();
    }
  }

  private update() {
    const narrow = this.root.clientWidth < NARROW_WIDTH;
    const want = narrow ? 'tabs' : 'dock';
    if (want === this.mode) return;
    this.mode = want;
    if (want === 'dock') {
      this.tabsHost.style.display = 'none';
      this.dockHost.style.display = '';
      this.createDock();
    } else {
      this.saveLayout();
      this.api?.dispose();
      this.api = null;
      this.dockHost.replaceChildren();
      this.dockHost.style.display = 'none';
      this.tabsHost.style.display = '';
      this.renderTabs();
    }
  }

  private createDock() {
    const byId = new Map(this.panels.map((p) => [p.id, p]));
    const api = createDockview(this.dockHost, {
      theme: themeDark,
      disableFloatingGroups: false,
      createComponent: ({ name }): IContentRenderer => {
        const def = byId.get(name as PanelId)!;
        const el = document.createElement('div');
        el.className = 'dock-panel-body';
        return {
          element: el,
          init: () => {
            el.append(def.element);
          },
        };
      },
    });
    this.api = api;
    let restored = false;
    const saved = localStorage.getItem(LAYOUT_KEY);
    if (saved) {
      try {
        api.fromJSON(JSON.parse(saved));
        // 後から増えたウィンドウ（密度・スクロール・チェック・差分）は、レーンと同じ場所にタブで足す
        for (const p of this.panels) {
          // 曲一覧はテキストと同じ場所に足す
          const ref = p.id === 'songs' && api.getPanel('text') ? 'text' : 'lanes';
          if (api.getPanel(p.id) || !api.getPanel(ref)) continue;
          api.addPanel({ id: p.id, component: p.id, title: p.title, position: { referencePanel: ref, direction: 'within' }, inactive: true });
        }
        restored = this.panels.every((p) => api.getPanel(p.id));
      } catch {
        restored = false;
      }
      if (!restored) api.clear();
    }
    if (!restored) {
      // 左: テキスト（縦長）、右上: プレビュー、右下: レーン
      const w = this.root.clientWidth;
      const h = this.root.clientHeight;
      api.addPanel({ id: 'preview', component: 'preview', title: byId.get('preview')!.title });
      api.addPanel({
        id: 'text',
        component: 'text',
        title: byId.get('text')!.title,
        position: { referencePanel: 'preview', direction: 'left' },
        initialWidth: Math.round(Math.min(560, w * 0.34)),
      });
      api.addPanel({
        id: 'lanes',
        component: 'lanes',
        title: byId.get('lanes')!.title,
        position: { referencePanel: 'preview', direction: 'below' },
        initialHeight: Math.round(h * 0.52),
      });
      for (const id of ['density', 'hands', 'scroll', 'check', 'diff'] as const) {
        if (!byId.has(id)) continue;
        api.addPanel({
          id,
          component: id,
          title: byId.get(id)!.title,
          position: { referencePanel: 'lanes', direction: 'within' },
          inactive: true,
        });
      }
      if (byId.has('songs')) {
        api.addPanel({ id: 'songs', component: 'songs', title: byId.get('songs')!.title, position: { referencePanel: 'text', direction: 'within' }, inactive: true });
      }
    }
    api.onDidLayoutChange(() => this.saveLayout());
  }

  private saveLayout() {
    if (!this.api) return;
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.api.toJSON()));
    } catch {
      // 保存できなくても動きは変わらない
    }
  }

  private renderTabs() {
    this.tabBar.replaceChildren();
    for (const p of this.panels) {
      const b = document.createElement('button');
      b.textContent = p.title;
      b.className = 'tab' + (p.id === this.activeTab ? ' active' : '');
      b.onclick = () => {
        this.activeTab = p.id;
        this.renderTabs();
      };
      this.tabBar.append(b);
    }
    // 横向きのときは「プレビュー＋レーン」を上下に並べて表示できる
    const split = document.createElement('button');
    split.className = 'tab split' + (this.splitTabs ? ' active' : '');
    split.textContent = '上下に並べる';
    split.title = 'プレビューとレーンを上下に並べる';
    split.onclick = () => {
      this.splitTabs = !this.splitTabs;
      this.renderTabs();
    };
    this.tabBar.append(split);

    this.tabBody.replaceChildren();
    const shown: PanelId[] =
      this.splitTabs && this.activeTab !== 'text' && this.activeTab !== 'songs' ? ['preview', this.activeTab === 'preview' ? 'lanes' : this.activeTab] : [this.activeTab];
    for (const id of shown) {
      const def = this.panels.find((p) => p.id === id)!;
      const wrap = document.createElement('div');
      wrap.className = 'tabs-pane';
      wrap.append(def.element);
      this.tabBody.append(wrap);
    }
  }
}
