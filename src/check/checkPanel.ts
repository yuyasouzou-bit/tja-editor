/**
 * 「チェック」のウィンドウ。譜面チェックの結果を一覧にし、クリックでその行へ移る。
 * 文章が変わるたびに少し待ってから作り直す。
 */
import type { Workspace } from '../editor/workspace';
import { BRANCH_NAMES } from '../core/timing';
import { checkChart, checkDocument, courseName, sortItems, SEVERITY_LABEL, type CheckItem } from './chartCheck';

export interface CheckHooks {
  /** その行へ移る（コース・分岐も切り替える） */
  jump(item: CheckItem): void;
}

type Scope = 'course' | 'all';

export class CheckPanel {
  readonly element: HTMLElement;
  private readonly list: HTMLElement;
  private readonly summary: HTMLElement;
  private scope: Scope = 'course';
  private showInfo = true;
  private timer = 0;
  /** 最後に作った一覧（テスト・ほかの画面から数を見る用） */
  items: CheckItem[] = [];

  constructor(
    private readonly ws: Workspace,
    private readonly hooks: CheckHooks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'check-panel';

    const bar = document.createElement('div');
    bar.className = 'check-bar';
    const scopeSel = document.createElement('select');
    scopeSel.title = 'どのコースをチェックするか';
    for (const [v, label] of [
      ['course', '表示中のコース'],
      ['all', 'すべてのコース'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      scopeSel.append(o);
    }
    scopeSel.addEventListener('change', () => {
      this.scope = scopeSel.value as Scope;
      scopeSel.blur();
      this.refresh();
    });
    const info = document.createElement('label');
    info.className = 'check-opt';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = this.showInfo;
    cb.addEventListener('change', () => {
      this.showInfo = cb.checked;
      this.render();
    });
    info.append(cb, ' メモも出す');
    this.summary = document.createElement('span');
    this.summary.className = 'check-summary';
    bar.append(scopeSel, info, this.summary);

    this.list = document.createElement('div');
    this.list.className = 'check-list';
    this.element.append(bar, this.list);

    const soon = () => this.queue();
    ws.events.on('active', () => this.refresh());
    ws.events.on('change', soon);
    ws.events.on('course', () => this.refresh());
    ws.events.on('settings', soon);
  }

  private queue() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), 400);
  }

  refresh(): void {
    clearTimeout(this.timer);
    const doc = this.ws.active;
    if (!doc) {
      this.items = [];
      this.render();
      return;
    }
    const compat = this.ws.settings.compat;
    const p = doc.parsed;
    if (this.scope === 'all') {
      this.items = checkDocument(p, (si, ci) => doc.timingFor(si, ci, compat));
    } else {
      const si = doc.sectionIndex;
      const ci = doc.chartIndex;
      // 読み込みの注意のうち、このコースの行のものと、どのコースにも入らないもの
      const all = checkDocument(p, () => null).filter((x) => x.section === si || x.section < 0);
      const own = checkChart(p, si, ci, doc.timingFor(si, ci, compat));
      const seen = new Set<string>();
      this.items = sortItems([...all, ...own]).filter((x) => {
        const k = `${x.line}/${x.message}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    this.render();
  }

  private render() {
    const doc = this.ws.active;
    const items = this.showInfo ? this.items : this.items.filter((x) => x.severity !== 'info');
    const count = (s: CheckItem['severity']) => this.items.filter((x) => x.severity === s).length;
    this.summary.textContent = doc ? `エラー ${count('error')}・注意 ${count('warning')}・メモ ${count('info')}` : '';
    this.list.replaceChildren();
    if (!doc) {
      this.list.append(this.note('tja を開くと、書き間違いや気をつけたほうがいいところをここに出します'));
      return;
    }
    if (items.length === 0) {
      this.list.append(this.note(this.items.length ? 'エラーと注意はありません（メモだけです）' : '見つかったものはありません'));
      return;
    }
    const p = doc.parsed;
    for (const it of items) {
      const row = document.createElement('button');
      row.className = `check-row ${it.severity}`;
      row.title = 'クリックでその行へ移ります';
      const badge = document.createElement('span');
      badge.className = 'check-badge';
      badge.textContent = SEVERITY_LABEL[it.severity];
      const where = document.createElement('span');
      where.className = 'check-where';
      const parts: string[] = [];
      if (this.scope === 'all' || it.section < 0) parts.push(courseName(p, it.section, it.chart));
      if (it.branch >= 0) parts.push(BRANCH_NAMES[it.branch]);
      if (it.line >= 0) parts.push(`${it.line + 1}行`);
      where.textContent = parts.join(' ');
      const msg = document.createElement('span');
      msg.className = 'check-msg';
      msg.textContent = it.message;
      row.append(badge, where, msg);
      if (it.line >= 0) row.addEventListener('click', () => this.hooks.jump(it));
      else row.disabled = true;
      this.list.append(row);
    }
  }

  private note(text: string) {
    const d = document.createElement('div');
    d.className = 'check-note';
    d.textContent = text;
    return d;
  }
}
