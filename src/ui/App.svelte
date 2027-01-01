<script lang="ts">
  import { onMount } from 'svelte';
  import type { AppController, UnmappableChoice } from '../app/controller';
  import { SHORTCUTS } from '../app/shortcuts';
  import { DIFFICULTY_LABELS_JA } from '../core/parser';
  import { BRANCH_NAMES, COMPAT_LABELS, type CompatMode } from '../core/timing';
  import { formatTime } from '../editor/query';
  import type { AutosaveRecord } from '../io/idb';
  import type { Toast } from '../editor/workspace';
  import { lastHeaderValue } from '../core/parser';
  import { KEY_ACTIONS, bindingFromEvent, bindingsOf, keyLabel, type KeyAction } from '../app/keys';
  import { roundBpm } from '../audio/tap';
  import { THEME_LABELS, type ThemeName } from './themeColors';

  let { c, layoutHost }: { c: AppController; layoutHost: (el: HTMLElement) => void } = $props();
  const ws = $derived(c.ws);

  // ws の変化で画面を描き直すための合図
  let tick = $state(0);
  const bump = () => tick++;
  let playing = $state(false);
  let timeText = $state('0:00.000');
  let toasts = $state<(Toast & { id: number })[]>([]);
  let restorable = $state<AutosaveRecord[]>([]);
  let dragging = $state(false);
  let updateReady = $state(false);
  let helpDialog: HTMLDialogElement;
  let settingsDialog: HTMLDialogElement;
  let restoreDialog: HTMLDialogElement;
  let unmappableDialog: HTMLDialogElement;
  let confirmDialog: HTMLDialogElement;
  let unmappableChars = $state<string[]>([]);
  let confirmText = $state('');
  let resolveUnmappable: ((v: UnmappableChoice) => void) | null = null;
  let resolveConfirm: ((v: boolean) => void) | null = null;
  let main: HTMLElement;
  let toastId = 0;

  const doc = $derived.by(() => (void tick, ws.active));
  const docs = $derived.by(() => (void tick, [...ws.docs]));
  const parsed = $derived.by(() => (void tick, doc?.parsed ?? null));
  const timing = $derived.by(() => (void tick, doc ? ws.timing(doc) : null));
  const settings = $derived.by(() => (void tick, { ...ws.settings }));
  const offsetText = $derived.by(() => (void tick, parsed ? (lastHeaderValue(parsed, 'OFFSET')?.trim() || '0') : ''));
  let metronome = $state(false);
  let looping = $state(false);
  let recording = $state(false);
  let trialOn = $state(false);
  let tapInfo = $state<{ bpm: number | null; count: number }>({ bpm: null, count: 0 });
  const tapText = $derived(tapInfo.count === 0 ? 'BPM —' : tapInfo.bpm && tapInfo.count >= 2 ? `BPM ${roundBpm(tapInfo.bpm)}` : '叩いて…');
  let capturing = $state<{ id: KeyAction; idx: number } | null>(null);

  /** キーの割り当てを変える：次に押したキーを覚える */
  function onCaptureKey(e: KeyboardEvent) {
    if (!capturing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') {
      capturing = null;
      return;
    }
    const b = bindingFromEvent(e);
    if (!b) return;
    const map = { ...ws.settings.keymap };
    const arr = [...bindingsOf(map, capturing.id)];
    arr[capturing.idx] = b;
    map[capturing.id] = arr;
    const other = KEY_ACTIONS.find((a) => a.id !== capturing!.id && bindingsOf(map, a.id).includes(b));
    if (other) ws.toast(`${keyLabel(b)} は「${other.label}」にも割り当てられています`, 'warn');
    ws.updateSettings({ keymap: map });
    capturing = null;
  }

  const courseOptions = $derived.by(() => {
    void tick;
    if (!parsed) return [];
    const out: { value: string; label: string }[] = [];
    parsed.sections.forEach((s, i) => {
      if (s.charts.length === 0) return;
      const level = s.headers.find((h) => h.key.toUpperCase() === 'LEVEL')?.value;
      const name = DIFFICULTY_LABELS_JA[s.difficulty] ?? s.courseValue;
      s.charts.forEach((ch, j) => {
        const side = s.charts.length > 1 ? ` ${ch.startArg || j + 1 + 'P'}` : '';
        out.push({ value: `${i}/${j}`, label: `${name}${level ? ` ★${level}` : ''}${side}` });
      });
    });
    return out;
  });

  onMount(() => {
    layoutHost(main);
    const offs = [
      ws.events.on('docs', bump),
      ws.events.on('active', bump),
      ws.events.on('course', bump),
      ws.events.on('settings', bump),
      ws.events.on('saved', bump),
      ws.events.on('change', () => {
        // 変更のたびではなく、少しまとめて描き直す
        if (!changeQueued) {
          changeQueued = true;
          setTimeout(() => {
            changeQueued = false;
            bump();
          }, 120);
        }
      }),
      ws.events.on('toast', (t) => {
        const id = ++toastId;
        toasts = [...toasts, { ...t, id }];
        setTimeout(() => (toasts = toasts.filter((x) => x.id !== id)), t.kind === 'error' ? 8000 : 3500);
      }),
      ws.playback.events.on('state', (p) => {
        playing = p;
        if (p) loopTime();
        else updateTime();
      }),
      ws.playback.events.on('seek', updateTime),
      ws.playback.events.on('metronome', (m) => (metronome = m)),
      ws.playback.events.on('loop', (l) => (looping = !!l)),
      c.tapEvents.on('tap', (v) => (tapInfo = v)),
      ...(c.lanes ? [c.lanes.events.on('recording', (r) => (recording = r))] : []),
      ...(c.trial ? [c.trial.events.on('state', (v) => (trialOn = v))] : []),
    ];
    c.ui = {
      askUnmappable: (chars) =>
        new Promise((res) => {
          unmappableChars = chars;
          resolveUnmappable = res;
          unmappableDialog.showModal();
        }),
      showUpdate: () => (updateReady = true),
      showHelp: () => helpDialog.showModal(),
      showSettings: () => settingsDialog.showModal(),
      confirm: (text) =>
        new Promise((res) => {
          confirmText = text;
          resolveConfirm = res;
          confirmDialog.showModal();
        }),
    };
    void c.listRestorable().then((list) => {
      restorable = list;
      if (list.length > 0) restoreDialog.showModal();
    });
    return () => offs.forEach((f) => f());
  });
  let changeQueued = false;

  /** 新しい版に切り替える（ページを読み込み直す） */
  async function applyUpdate() {
    if (ws.docs.length > 0 && !(await c.ui!.confirm('ページを読み込み直して、新しい版に切り替えます。開いている譜面は閉じます。先に保存しておいてください。\n切り替えますか？'))) return;
    location.reload();
  }

  function updateTime() {
    timeText = formatTime(ws.playback.time);
  }
  function loopTime() {
    const step = () => {
      updateTime();
      if (ws.playback.isPlaying) setTimeout(step, 50);
    };
    step();
  }

  function onCourse(e: Event) {
    const el = e.target as HTMLSelectElement;
    const [s, ch] = el.value.split('/').map(Number);
    doc?.setCourse(s, ch);
    el.blur();
  }
  function onBranch(e: Event) {
    const el = e.target as HTMLSelectElement;
    doc?.setBranch(Number(el.value));
    el.blur();
  }
  function onCompat(e: Event) {
    const el = e.target as HTMLSelectElement;
    ws.updateSettings({ compat: el.value as 'auto' | CompatMode });
    el.blur();
  }
  function answerUnmappable(v: UnmappableChoice) {
    unmappableDialog.close();
    resolveUnmappable?.(v);
    resolveUnmappable = null;
  }
  function answerConfirm(v: boolean) {
    confirmDialog.close();
    resolveConfirm?.(v);
    resolveConfirm = null;
  }
  async function restoreOne(r: AutosaveRecord) {
    c.restore(r);
    restorable = restorable.filter((x) => x.key !== r.key);
    if (restorable.length === 0) restoreDialog.close();
  }
  async function discardOne(r: AutosaveRecord) {
    await c.discard(r);
    restorable = restorable.filter((x) => x.key !== r.key);
    if (restorable.length === 0) restoreDialog.close();
  }
  function setNum(key: 'hitVolume' | 'musicVolume' | 'autosaveSeconds', e: Event) {
    ws.updateSettings({ [key]: Number((e.target as HTMLInputElement).value) });
  }

  function onDragOver(e: DragEvent) {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      dragging = true;
    }
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    if (e.dataTransfer?.files.length) void c.openDropped(e.dataTransfer.files);
  }
  const fmtDate = (t: number) => new Date(t).toLocaleString('ja-JP');
</script>

<svelte:window onkeydowncapture={onCaptureKey} ondragover={onDragOver} ondrop={onDrop} ondragleave={(e) => { if (!e.relatedTarget) dragging = false; }} />

<div class="app">
  <!-- ボタンを押してもフォーカスを取らない（スペースで再生したときに、ボタンがもう一度押されないように） -->
  <header class="toolbar" role="toolbar" tabindex="-1" onmousedown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault(); }}>
    <div class="group">
      <button onclick={() => c.newDocument()} title="新しい譜面">新規</button>
      <button onclick={() => c.open()} title="tja を開く（Ctrl+O）。音声も一緒に選べます">開く</button>
      {#if c.canOpenFolder}
        <button onclick={() => c.openFolder()} title="曲のフォルダを開く（Ctrl+Shift+O）">フォルダ</button>
      {/if}
      <button onclick={() => c.openAudio()} disabled={!doc} title="曲の音声を選ぶ（mp3/ogg/wav）">音声</button>
      <button class="primary" onclick={() => c.save(false)} disabled={!doc} title={settings.saveMode === 'saveAs' ? '保存（別名保存。Ctrl+S）' : '上書き保存（バックアップを取ってから。Ctrl+S）'}>保存</button>
      <button onclick={() => c.save(true)} disabled={!doc} title="別名で保存（Ctrl+Shift+S）">別名保存</button>
    </div>
    <div class="group">
      <select onchange={onCourse} disabled={!doc} value={doc ? `${doc.sectionIndex}/${doc.chartIndex}` : ''} title="コース">
        {#each courseOptions as o (o.value)}
          <option value={o.value}>{o.label}</option>
        {/each}
      </select>
      {#if timing?.hasBranches}
        <select onchange={onBranch} value={String(doc?.branch ?? 0)} title="表示する分岐">
          {#each BRANCH_NAMES as b, i (b)}
            <option value={String(i)}>{b}</option>
          {/each}
        </select>
      {/if}
      <select onchange={onCompat} value={settings.compat} title="時刻の計算と見た目を、どのシミュレーターに合わせるか">
        <option value="auto">互換: 譜面に従う{timing ? `（${COMPAT_LABELS[timing.compat]}）` : ''}</option>
        {#each Object.entries(COMPAT_LABELS) as [k, v] (k)}
          <option value={k}>互換: {v}</option>
        {/each}
      </select>
    </div>
    <div class="group">
      <button class="play" onclick={() => c.togglePlay()} disabled={!doc} title="再生／一時停止（Space）">{playing ? '❚❚ 停止' : '▶ 再生'}</button>
      <span class="time">{timeText}</span>
      <button onclick={() => c.stepSpeed(-1)} title="再生速度を下げる（Z）">Z</button>
      <span class="val" title="再生速度">×{settings.playbackSpeed.toFixed(2)}</span>
      <button onclick={() => c.stepSpeed(1)} title="再生速度を上げる（C）">C</button>
      <button onclick={() => c.stepScrollRate(-1)} title="見た目の速さを下げる（[）">[</button>
      <span class="val" title="ノーツの見た目の速さ（tja は変わりません）">見た目×{settings.previewScrollRate.toFixed(1)}</span>
      <button onclick={() => c.stepScrollRate(1)} title="見た目の速さを上げる（]）">]</button>
    </div>
    <div class="group">
      <button onclick={(e) => c.stepOffset(-1, e.shiftKey ? 0.1 : 0.01)} disabled={!doc} title="OFFSET を −0.01 秒（O。Shift で −0.1）">−</button>
      <span class="val" title="OFFSET（秒）">OFFSET {offsetText}</span>
      <button onclick={(e) => c.stepOffset(1, e.shiftKey ? 0.1 : 0.01)} disabled={!doc} title="OFFSET を ＋0.01 秒（P。Shift で ＋0.1）">＋</button>
      <button onclick={() => void c.estimateOffset()} disabled={!doc} title="曲の音の立ち上がりとノーツを比べて、OFFSET を推定する（曲の読み込みが必要）">推定</button>
    </div>
    <div class="group">
      <button onclick={() => c.tap()} title="曲に合わせて叩くと BPM を測ります（T。2秒あけると測り直し）">タップ</button>
      <button class="val tapval" onclick={() => void c.applyTapBpm()} disabled={!doc || !tapInfo.bpm || tapInfo.count < 4} title="押すと、測った BPM を BPM: に入れます（確かめてから）">{tapText}{tapInfo.count >= 2 ? `（${tapInfo.count}）` : ''}</button>
      <button class:on={metronome} onclick={() => c.toggleMetronome()} title="メトロノーム（M）">メトロノーム</button>
      <button class:on={looping} onclick={() => c.toggleLoop()} disabled={!doc} title="区間ループ（L）。レーンで選んだ範囲、なければ今の小節をくり返す">ループ</button>
      <button class:rec={recording} onclick={() => c.toggleRecord()} disabled={!doc} title="リアルタイム打ち込み（Ctrl+R）。再生中に 8キーで叩くとノーツが入る">● 録音</button>
      <button class:on={trialOn} onclick={() => c.toggleTrial()} disabled={!doc} title="試し打ち（Alt+T）。区間（レーンで選んだ範囲・区間ループ・なければ今の小節から最後まで）を再生し、8キーで叩くと 良・可・不可 が出る。判定の幅は OpenTaiko と同じ">試し打ち</button>
    </div>
    <div class="group right">
      {#if updateReady}
        <button class="primary" onclick={() => void applyUpdate()} title="新しい版が出ています。押すと読み込み直します">新しい版に更新</button>
      {/if}
      <button onclick={() => settingsDialog.showModal()} title="設定">設定</button>
      <button onclick={() => helpDialog.showModal()} title="ショートカット一覧（F1）">？</button>
    </div>
  </header>

  {#if docs.length > 0}
    <nav class="doctabs">
      {#each docs as d (d.id)}
        <div class="doctab" class:active={d === doc}>
          <button class="name" onclick={() => ws.setActive(d)} onauxclick={(e) => { if (e.button === 1) void c.close(d); }} title={`${d.name}（Alt+PageUp／PageDown で切り替え。ホイールボタンで閉じる）`}>{d.dirty ? '● ' : ''}{d.name}</button>
          <button class="close" onclick={() => c.close(d)} title="閉じる">×</button>
        </div>
      {/each}
    </nav>
  {/if}

  <main bind:this={main} class="main"></main>

  {#if !doc}
    <div class="empty">
      <h1>tja エディタ</h1>
      <p>「開く」で tja を選ぶか、ここに tja と曲のファイルをドラッグしてください。</p>
      <p class="sub">譜面と音声はこの端末の中だけで扱い、どこにも送りません。</p>
    </div>
  {/if}

  {#if dragging}
    <div class="dropzone">ここに離すと開きます（tja・曲の音声）</div>
  {/if}

  <div class="toasts">
    {#each toasts as t (t.id)}
      <div class="toast {t.kind}">{t.text}</div>
    {/each}
  </div>
</div>

<dialog bind:this={helpDialog} class="help">
  <h2>ショートカット一覧</h2>
  <table>
    <thead><tr><th>キー</th><th>動き</th><th>使える場所</th></tr></thead>
    <tbody>
      {#each SHORTCUTS as s (s.keys + s.label)}
        <tr><td><kbd>{s.keys}</kbd></td><td>{s.label}</td><td>{s.where}</td></tr>
      {/each}
    </tbody>
  </table>
  <p class="note">Mac・iPad では Ctrl の代わりに ⌘、Alt の代わりに option を使います。キーの変更は次の段階で設定から行えるようにします。</p>
  <div class="buttons"><button onclick={() => helpDialog.close()}>閉じる</button></div>
</dialog>

<dialog bind:this={settingsDialog} class="settings">
  <h2>設定</h2>
  <label>
    見た目
    <select value={settings.theme} onchange={(e) => ws.updateSettings({ theme: (e.target as HTMLSelectElement).value as ThemeName })}>
      {#each Object.entries(THEME_LABELS) as [value, label] (value)}
        <option {value}>{label}</option>
      {/each}
    </select>
  </label>
  <label>
    保存ボタンの動き
    <select value={settings.saveMode} onchange={(e) => ws.updateSettings({ saveMode: (e.target as HTMLSelectElement).value as 'saveAs' | 'overwrite' })}>
      <option value="saveAs">いつも別名で保存（おすすめ）</option>
      <option value="overwrite">上書き保存（元のファイルをバックアップしてから）</option>
    </select>
  </label>
  <label>
    新しく書く小節の文字数
    <select value={settings.newMeasureWidth} onchange={(e) => ws.updateSettings({ newMeasureWidth: (e.target as HTMLSelectElement).value as 'min' | 'fixed96' })}>
      <option value="fixed96">96文字（48文字×2行）</option>
      <option value="min">必要最小限にまとめる</option>
    </select>
    <small>レーンエディタで、入りきらない細かさのノーツを置いたときに使います</small>
  </label>
  <label>
    半角だけのファイル・新しい譜面の文字コード
    <select value={settings.defaultEncoding} onchange={(e) => ws.updateSettings({ defaultEncoding: (e.target as HTMLSelectElement).value as 'shift_jis' | 'utf-8' })}>
      <option value="shift_jis">Shift_JIS</option>
      <option value="utf-8">UTF-8</option>
    </select>
  </label>
  <label class="check">
    <input type="checkbox" checked={settings.showPassedNotes} onchange={(e) => ws.updateSettings({ showPassedNotes: (e.target as HTMLInputElement).checked })} />
    判定枠を過ぎたノーツも表示する（ギミックの確認用）
  </label>
  <label class="check">
    <input type="checkbox" checked={settings.followPlayback} onchange={(e) => ws.updateSettings({ followPlayback: (e.target as HTMLInputElement).checked })} />
    再生中、テキスト欄とレーンを再生位置に合わせて動かす
  </label>
  <label class="check">
    <input type="checkbox" checked={settings.laneAdvance} onchange={(e) => ws.updateSettings({ laneAdvance: (e.target as HTMLInputElement).checked })} />
    レーンでキーを押してノーツを置いたら、カーソルを1グリッド進める
  </label>
  {#each [['don', 'ドンの音', settings.hitSoundDon], ['ka', 'カッの音', settings.hitSoundKa]] as [kind, label, name] (kind)}
    <div class="sound-row">
      {label}：<span class="sound-name">{name ?? '標準（合成した音）'}</span>
      <button onclick={() => c.pickHitSound(kind as 'don' | 'ka')}>選ぶ</button>
      <button onclick={() => c.ws.playback.playHit(kind as 'don' | 'ka')}>試す</button>
      {#if name}<button onclick={() => c.resetHitSound(kind as 'don' | 'ka')}>標準に戻す</button>{/if}
    </div>
  {/each}
  <h3>リアルタイム打ち込み（録音）・試し打ち</h3>
  <label class="check">
    <input type="checkbox" checked={settings.recordBigOnDouble} onchange={(e) => ws.updateSettings({ recordBigOnDouble: (e.target as HTMLInputElement).checked })} />
    同じ色を2つほぼ同時に叩いたら大音符にする（切ると、ふつうの音符1つ）
  </label>
  <label>
    同時とみなす間隔（ms） <input type="number" min="5" max="100" value={settings.recordDoubleMs} onchange={(e) => ws.updateSettings({ recordDoubleMs: Number((e.target as HTMLInputElement).value) || 30 })} />
  </label>
  <label>
    入力の遅れの補正（ms） <input type="number" min="-200" max="300" value={settings.recordLatencyMs} onchange={(e) => ws.updateSettings({ recordLatencyMs: Number((e.target as HTMLInputElement).value) || 0 })} />
    <small>ノーツがいつも後ろにずれて入るときは、ずれた分を正の数で入れます（試し打ちの判定にも使います）</small>
  </label>
  <h3>キーの割り当て</h3>
  <table class="keymap">
    <tbody>
      {#each KEY_ACTIONS as a (a.id)}
        <tr>
          <td>{a.label}</td>
          <td>
            {#each bindingsOf(settings.keymap, a.id) as b, i (i)}
              <button class:capturing={capturing?.id === a.id && capturing?.idx === i} onclick={() => (capturing = { id: a.id, idx: i })} title="押してから、割り当てたいキーを押す（Esc でやめる）">
                {capturing?.id === a.id && capturing?.idx === i ? 'キーを押す…' : keyLabel(b)}
              </button>
            {/each}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  <div class="buttons left">
    <button onclick={() => ws.updateSettings({ keymap: {} })}>キーの割り当てを初期設定に戻す</button>
  </div>
  <small>テキスト欄の Alt+英字（命令の入力）は変えられません。</small>
  <h3>音</h3>
  <label>
    曲の音量 <input type="range" min="0" max="1" step="0.05" value={settings.musicVolume} oninput={(e) => setNum('musicVolume', e)} />
  </label>
  <label>
    ドン・カッの音量 <input type="range" min="0" max="1" step="0.05" value={settings.hitVolume} oninput={(e) => setNum('hitVolume', e)} />
  </label>
  <label>
    自動保存の間隔（秒） <input type="number" min="1" max="600" value={settings.autosaveSeconds} onchange={(e) => setNum('autosaveSeconds', e)} />
  </label>
  <div class="buttons">
    <button onclick={() => c.layout?.reset()}>ウィンドウの配置を最初に戻す</button>
    <button onclick={() => settingsDialog.close()}>閉じる</button>
  </div>
</dialog>

<dialog bind:this={restoreDialog}>
  <h2>前回の作業が残っています</h2>
  <p>保存されていない変更が、ブラウザの中に自動保存されています。</p>
  <ul class="restore">
    {#each restorable as r (r.key)}
      <li>
        <span>{r.name}<small>（{fmtDate(r.updatedAt)}）</small></span>
        <button class="primary" onclick={() => restoreOne(r)}>復元する</button>
        <button onclick={() => discardOne(r)}>捨てる</button>
      </li>
    {/each}
  </ul>
  <div class="buttons"><button onclick={() => restoreDialog.close()}>あとで決める</button></div>
</dialog>

<dialog bind:this={unmappableDialog}>
  <h2>Shift_JIS で書けない文字があります</h2>
  <p>この文字は Shift_JIS では保存できません: <strong>{unmappableChars.join(' ')}</strong></p>
  <p>どうしますか？</p>
  <div class="buttons column">
    <button onclick={() => answerUnmappable('utf8')}>UTF-8（BOMつき）で保存する（OpenTaiko は読めます）</button>
    <button onclick={() => answerUnmappable('replace')}>その文字を「?」にして Shift_JIS で保存する</button>
    <button onclick={() => answerUnmappable('cancel')}>保存をやめる</button>
  </div>
</dialog>

<dialog bind:this={confirmDialog}>
  <p>{confirmText}</p>
  <div class="buttons">
    <button class="primary" onclick={() => answerConfirm(true)}>はい</button>
    <button onclick={() => answerConfirm(false)}>いいえ</button>
  </div>
</dialog>
