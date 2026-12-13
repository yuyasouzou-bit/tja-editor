/**
 * 画面のボタンやショートカットから呼ぶ操作（開く・保存・再生など）をまとめたもの。
 */
import { Transaction } from '@codemirror/state';
import { SourceFile } from '../core/sourcefile';
import { lastHeaderValue } from '../core/parser';
import type { EditorDocument } from '../editor/document';
import type { Workspace } from '../editor/workspace';
import type { TextPanel } from '../text/textPanel';
import type { PreviewPanel } from '../preview/previewPanel';
import type { Layout } from '../ui/layout';
import { formatTime, measureAtTime } from '../editor/query';
import { editHeaderValue, shiftOffsetValue } from '../core/edit';
import type { HeaderItem } from '../core/parser';
import type { LanePanel } from '../lanes/lanePanel';
import type { CheckItem } from '../check/chartCheck';
import { BRANCH_NAMES } from '../core/timing';
import {
  canOpenFolder,
  collectFiles,
  findAudio,
  findAudioInDir,
  overwrite,
  pickAudio,
  pickFolder,
  pickTja,
  saveAs as saveAsFile,
  type OpenedSet,
} from '../io/files';
import { addBackup, deleteAutosave, deleteSound, listAutosaves, listSounds, putAutosave, putSound, type AutosaveRecord } from '../io/idb';

export type UnmappableChoice = 'utf8' | 'replace' | 'cancel';

export interface ControllerUi {
  /** Shift_JIS で書けない文字があるときに聞く */
  askUnmappable(chars: string[]): Promise<UnmappableChoice>;
  showHelp(): void;
  showSettings(): void;
  confirm(message: string): Promise<boolean>;
}

const NEW_TEMPLATE = [
  'TITLE:',
  'SUBTITLE:',
  'BPM:120',
  'WAVE:',
  'OFFSET:0',
  'DEMOSTART:0',
  '',
  'COURSE:Oni',
  'LEVEL:10',
  'BALLOON:',
  'SCOREINIT:',
  'SCOREDIFF:',
  '',
  '#START',
  '#HBSCROLL',
  '',
  '#END',
].join('\r\n');

export class AppController {
  ui: ControllerUi | null = null;
  layout: Layout | null = null;
  private autosaved = new WeakMap<EditorDocument, number>();
  /** レーンエディタ（main.ts がつなぐ） */
  lanes: LanePanel | null = null;

  constructor(
    readonly ws: Workspace,
    readonly text: TextPanel,
    readonly preview: PreviewPanel,
  ) {
    this.startAutosave();
    void this.loadHitSounds();
  }

  // ------------------------------------------------------------ ドン・カッの音

  private async loadHitSounds() {
    for (const r of await listSounds()) await this.ws.playback.setCustomSound(r.key, r.bytes).catch(() => {});
  }

  /** ドン・カッの音を自分のファイルにする（ブラウザ内に保存し、どこにも送らない） */
  async pickHitSound(kind: 'don' | 'ka'): Promise<void> {
    this.ws.playback.ensureContext();
    const f = await pickAudio();
    if (!f) return;
    const bytes = await f.arrayBuffer();
    try {
      await this.ws.playback.setCustomSound(kind, bytes);
    } catch {
      this.ws.toast(`${f.name} は読めませんでした。wav か mp3 で試してください`, 'error');
      return;
    }
    await putSound({ key: kind, name: f.name, bytes }).catch(() => {});
    this.ws.updateSettings(kind === 'don' ? { hitSoundDon: f.name } : { hitSoundKa: f.name });
    this.ws.playback.playHit(kind);
  }

  async resetHitSound(kind: 'don' | 'ka'): Promise<void> {
    await this.ws.playback.setCustomSound(kind, null);
    await deleteSound(kind).catch(() => {});
    this.ws.updateSettings(kind === 'don' ? { hitSoundDon: null } : { hitSoundKa: null });
  }

  // ------------------------------------------------------------ 開く

  async open(): Promise<void> {
    const set = await pickTja();
    if (set) await this.openSet(set);
  }

  async openFolder(): Promise<void> {
    const set = await pickFolder();
    if (!set) return;
    if (set.tjas.length === 0) {
      this.ws.toast('このフォルダには tja がありません', 'warn');
      return;
    }
    await this.openSet(set);
  }

  async openDropped(files: FileList): Promise<void> {
    const set = await collectFiles([...files]);
    if (set.tjas.length === 0 && set.audios.size > 0 && this.ws.active) {
      // 音声だけ落とされたら、開いている譜面の曲にする
      await this.loadAudio(this.ws.active, [...set.audios.values()][0]);
      return;
    }
    await this.openSet(set);
  }

  async openSet(set: OpenedSet): Promise<void> {
    for (const f of set.tjas) {
      const source = SourceFile.fromBytes(f.bytes, { asciiDefault: this.ws.settings.defaultEncoding });
      const doc = this.ws.createDocument(f.name, source);
      doc.fileHandle = f.handle;
      doc.dirHandle = set.dir;
      const wave = lastHeaderValue(doc.parsed, 'WAVE');
      let audio = findAudio(set.audios, wave);
      if (!audio && set.dir) audio = await findAudioInDir(set.dir, wave);
      if (audio) await this.loadAudio(doc, audio);
      else if (wave) this.ws.toast(`曲（${wave}）は読み込まれていません。「音声」ボタンで選べます`, 'info');
      this.ws.toast(`${f.name} を開きました（${source.encoding === 'utf-8' ? 'UTF-8' : 'Shift_JIS'}）`);
    }
    if (set.tjas.length > 0) this.ws.seek(Math.min(0, this.ws.timing()?.offsetMs ?? 0));
  }

  async openAudio(): Promise<void> {
    const doc = this.ws.active;
    if (!doc) return;
    const f = await pickAudio();
    if (f) await this.loadAudio(doc, f);
  }

  async loadAudio(doc: EditorDocument, file: File): Promise<void> {
    try {
      doc.audioBuffer = await this.ws.playback.decodeAudio(await file.arrayBuffer());
      doc.audioName = file.name;
      this.ws.toast(`曲を読み込みました: ${file.name}`);
      this.ws.events.emit('course', doc);
    } catch {
      this.ws.toast(`曲を読み込めませんでした: ${file.name}（このブラウザで再生できない形式かもしれません）`, 'error');
    }
  }

  newDocument(): void {
    const source = SourceFile.fromBytes(new Uint8Array(0), { encoding: this.ws.settings.defaultEncoding });
    const doc = this.ws.createDocument('新しい譜面.tja', source);
    doc.dispatch({ changes: { from: 0, insert: NEW_TEMPLATE.replace(/\r\n/g, '\n') }, annotations: Transaction.addToHistory.of(false) });
    doc.savedText = '';
  }

  async close(doc: EditorDocument | null = this.ws.active): Promise<void> {
    if (!doc) return;
    if (doc.dirty && this.ui && !(await this.ui.confirm(`${doc.name} は保存されていません。閉じてもよいですか？（ブラウザ内の自動保存も消えます）`))) return;
    this.ws.closeDocument(doc);
    await deleteAutosave(doc.key).catch(() => {});
  }

  // ------------------------------------------------------------ 保存

  /** 保存（設定が「別名保存」なら別名保存の画面を出す） */
  async save(forceSaveAs = false): Promise<void> {
    const doc = this.ws.active;
    if (!doc) return;
    let encoding = doc.source.encoding;
    let bom = doc.source.bom;
    const text = doc.text;
    let res = doc.source.serialize(text, encoding, bom);
    if (res.unmappable.length > 0) {
      const choice = this.ui ? await this.ui.askUnmappable(res.unmappable) : 'replace';
      if (choice === 'cancel') return;
      if (choice === 'utf8') {
        encoding = 'utf-8';
        bom = true;
        res = doc.source.serialize(text, encoding, bom);
      }
    }
    const overwriteMode = !forceSaveAs && this.ws.settings.saveMode === 'overwrite' && doc.fileHandle;
    try {
      if (overwriteMode && doc.fileHandle) {
        const r = await overwrite(doc.fileHandle, doc.dirHandle, res.bytes, addBackup);
        this.ws.toast(`上書き保存しました${r.backupFile ? `（元のファイルは ${r.backupFile} にも保存）` : '（元のファイルはブラウザ内にバックアップ）'}`);
      } else {
        const r = await saveAsFile(doc.name, res.bytes, doc.fileHandle ?? doc.dirHandle, (h) => this.backupBeforeSaveAs(doc, h));
        if (!r) return;
        if (r.handle) doc.fileHandle = r.handle;
        doc.name = r.name;
        this.ws.toast(r.handle ? `保存しました: ${r.name}` : `ダウンロードしました: ${r.name}（「ファイル」アプリのダウンロードに入ります）`);
      }
    } catch (e) {
      this.ws.toast(`保存できませんでした: ${(e as Error).message ?? e}`, 'error');
      return;
    }
    const newSource = SourceFile.fromBytes(res.bytes, { encoding });
    doc.markSaved(text, newSource);
    this.ws.events.emit('docs', undefined);
    await deleteAutosave(doc.key).catch(() => {});
  }

  /** 別名保存で既にあるファイルを選んだとき、書く前の中身をブラウザ内にバックアップする */
  private async backupBeforeSaveAs(doc: EditorDocument, h: FileSystemFileHandle): Promise<void> {
    try {
      if (doc.fileHandle && (await h.isSameEntry(doc.fileHandle))) {
        // 開いたファイルそのもの: 読み込んだときの中身をバックアップ
        if (doc.source.originalBytes.length > 0) await addBackup(h.name, doc.source.originalBytes);
        return;
      }
      const old = await h.getFile();
      if (old.size > 0) await addBackup(h.name, new Uint8Array(await old.arrayBuffer()));
    } catch {
      // 読めないときはバックアップなしで続ける（OS の「置き換えますか？」の確認は出ている）
    }
  }

  // ------------------------------------------------------------ 自動保存

  private startAutosave() {
    const tick = async () => {
      for (const doc of this.ws.docs) {
        if (this.autosaved.get(doc) === doc.version) continue;
        this.autosaved.set(doc, doc.version);
        try {
          if (doc.dirty) {
            await putAutosave({
              key: doc.key,
              name: doc.name,
              text: doc.text,
              encoding: doc.source.encoding,
              originalBytes: doc.source.originalBytes,
              savedText: doc.savedText,
              fileHandle: doc.fileHandle,
              updatedAt: Date.now(),
            });
          } else {
            await deleteAutosave(doc.key);
          }
        } catch {
          // ブラウザの保存領域が使えない環境（プライベートモードなど）
        }
      }
      setTimeout(tick, Math.max(1, this.ws.settings.autosaveSeconds) * 1000);
    };
    setTimeout(tick, 2000);
  }

  async listRestorable(): Promise<AutosaveRecord[]> {
    try {
      const open = new Set(this.ws.docs.map((d) => d.key));
      return (await listAutosaves()).filter((r) => !open.has(r.key));
    } catch {
      return [];
    }
  }

  restore(r: AutosaveRecord): void {
    const source = SourceFile.fromBytes(r.originalBytes, { encoding: r.encoding });
    const doc = this.ws.createDocument(r.name, source);
    doc.key = r.key;
    doc.fileHandle = r.fileHandle ?? null;
    if (doc.text !== r.text) {
      doc.dispatch({ changes: { from: 0, to: doc.state.doc.length, insert: r.text } });
    }
    doc.savedText = r.savedText;
    this.ws.events.emit('docs', undefined);
    this.ws.toast(`${r.name} を復元しました`);
  }

  async discard(r: AutosaveRecord): Promise<void> {
    await deleteAutosave(r.key).catch(() => {});
  }

  // ------------------------------------------------------------ OFFSET・ループ・メトロノーム・打ち込み

  /** OFFSET を dir × step 秒ずらす（OFFSET: の行の値だけを書き換える） */
  stepOffset(dir: -1 | 1, step = 0.01): void {
    const doc = this.ws.active;
    if (!doc) return;
    const p = doc.parsed;
    const delta = dir * step;
    let h: HeaderItem | undefined;
    for (let i = p.allHeaders.length - 1; i >= 0; i--) {
      if (p.allHeaders[i].key === 'OFFSET') {
        h = p.allHeaders[i];
        break;
      }
    }
    let changes: { from: number; to: number; insert: string };
    let value: string;
    if (h) {
      value = shiftOffsetValue(h.value, delta);
      const e = editHeaderValue(doc.lines, h, value);
      const from = doc.state.doc.line(e.line + 1).from;
      changes = { from: from + e.from, to: from + e.to, insert: e.insert };
    } else {
      // OFFSET が無いときは、BPM の行の下（無ければ1行目）に作る
      value = shiftOffsetValue('0', delta);
      const bpm = p.globalHeaders.find((x) => x.key === 'BPM');
      if (bpm) {
        const ln = doc.state.doc.line(bpm.line + 1);
        changes = { from: ln.to, to: ln.to, insert: `${doc.state.lineBreak}OFFSET:${value}` };
      } else changes = { from: 0, to: 0, insert: `OFFSET:${value}${doc.state.lineBreak}` };
    }
    doc.dispatch({ changes, userEvent: 'input.offset' });
    this.ws.toast(`OFFSET ${value}`);
  }

  // ------------------------------------------------------------ 分岐・チェック

  /** 表示（編集）する分岐を変える。0=普通 1=玄人 2=達人 */
  setBranch(b: number): void {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return;
    if (!t.hasBranches) {
      this.ws.toast('このコースには分岐（#BRANCHSTART）がありません');
      return;
    }
    if (doc.branch === b) return;
    doc.setBranch(b);
    this.ws.toast(`分岐: ${BRANCH_NAMES[b]}`);
  }

  /** チェックの結果の行へ移る（コース・分岐も切り替える） */
  jumpTo(it: CheckItem): void {
    const doc = this.ws.active;
    if (!doc || it.line < 0 || it.line >= doc.state.doc.lines) return;
    if (it.section >= 0 && (it.section !== doc.sectionIndex || it.chart !== doc.chartIndex)) doc.setCourse(it.section, it.chart);
    if (it.branch >= 0 && it.branch !== doc.branch) doc.setBranch(it.branch);
    const ln = doc.state.doc.line(it.line + 1);
    doc.dispatch({ selection: { anchor: ln.from }, scrollIntoView: true });
    this.ws.seekToCursor(doc);
    this.text.focus();
  }

  toggleMetronome(): void {
    this.ws.playback.setMetronome(!this.ws.playback.metronome);
  }

  /** 区間ループ：レーンで選んだ範囲（なければ今の小節）をくり返す。もう一度で解除 */
  toggleLoop(): void {
    const pb = this.ws.playback;
    if (pb.loop) {
      pb.setLoop(null);
      this.ws.toast('区間ループを解除しました');
      return;
    }
    let r = this.lanes?.rangeTimes() ?? null;
    if (!r) {
      const t = this.ws.timing();
      const doc = this.ws.active;
      const m = t && doc ? measureAtTime(t, pb.time, doc.branch) : null;
      if (m) r = { start: m.startTime, end: m.endTime };
    }
    if (!r) return;
    pb.setLoop(r);
    this.ws.toast(`区間ループ ${formatTime(r.start)} 〜 ${formatTime(r.end)}（もう一度で解除）`);
  }

  toggleRecord(): void {
    this.lanes?.toggleRecording();
  }

  // ------------------------------------------------------------ 再生・移動

  togglePlay(): void {
    this.ws.playback.toggle();
  }

  /** PeepoDrumKit と同じ段階: Z/C は 0.1 ずつ、Shift で 0.25、Alt で 0.05 */
  stepSpeed(dir: -1 | 1, mode: 'normal' | 'rough' | 'precise' = 'normal'): void {
    const step = mode === 'rough' ? 0.25 : mode === 'precise' ? 0.05 : 0.1;
    const cur = this.ws.settings.playbackSpeed;
    let v = dir > 0 ? Math.floor(cur / step + 1e-6) * step + step : Math.ceil(cur / step - 1e-6) * step - step;
    v = Math.round(Math.max(0.1, Math.min(2, v)) * 100) / 100;
    this.ws.updateSettings({ playbackSpeed: v });
    this.ws.toast(`再生速度 ×${v.toFixed(2)}`);
  }

  stepScrollRate(dir: -1 | 1): void {
    this.ws.changeScrollRate(dir * 0.1);
    this.ws.toast(`見た目の速さ ×${this.ws.settings.previewScrollRate.toFixed(2)}（tja は変わりません）`);
  }

  /** 小節単位で前後に移動 */
  stepMeasure(dir: -1 | 1): void {
    const doc = this.ws.active;
    const t = this.ws.timing(doc);
    if (!doc || !t) return;
    const now = this.ws.playback.time;
    const m = measureAtTime(t, now, doc.branch);
    if (!m) return;
    const ms = t.measures.filter((x) => x.branches & (1 << doc.branch));
    const i = ms.indexOf(m);
    let target: number;
    if (dir < 0) target = now - m.startTime > 30 || i <= 0 ? m.startTime : ms[i - 1].startTime;
    else target = i + 1 < ms.length ? ms[i + 1].startTime : m.endTime;
    this.ws.seek(target);
  }

  goStart(): void {
    const t = this.ws.timing();
    this.ws.seek(Math.min(0, t?.offsetMs ?? 0));
  }

  goEnd(): void {
    const t = this.ws.timing();
    if (t) this.ws.seek(t.endTime);
  }

  undo(): void {
    this.text.undo();
  }

  redo(): void {
    this.text.redo();
  }

  get canOpenFolder(): boolean {
    return canOpenFolder();
  }
}
