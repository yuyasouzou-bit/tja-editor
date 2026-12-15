/**
 * 設定（ブラウザの localStorage に保存）。
 */
import type { CompatMode } from '../core/timing';
import type { TextEncodingName } from '../core/encoding';
import type { KeyMap } from '../app/keys';

import type { Rhythm } from '../lanes/rhythms';
import type { StreamGap } from '../stats/hands';
import type { ThemeName } from '../ui/themeColors';

export interface Settings {
  /** 時刻計算の互換モード。'auto' = 譜面の COMPAT: ヘッダーに従う（なければ OpenTaiko） */
  compat: 'auto' | CompatMode;
  /** 半角だけのファイル・新規ファイルの文字コード */
  defaultEncoding: TextEncodingName;
  /** 新しく書く小節の文字数: 'min'=必要最小限 / 'fixed96'=96文字(48×2行) */
  newMeasureWidth: 'min' | 'fixed96';
  /** 保存ボタンの動き: 'saveAs'=いつも別名保存 / 'overwrite'=上書き（バックアップを取ってから） */
  saveMode: 'saveAs' | 'overwrite';
  /** プレビューのスクロール倍率（見た目だけ。tja の #SCROLL は変えない） */
  previewScrollRate: number;
  /** 再生速度 */
  playbackSpeed: number;
  /** ドン・カッの音量（0〜1） */
  hitVolume: number;
  /** 曲の音量（0〜1） */
  musicVolume: number;
  /** 通り過ぎたノーツも表示し続ける（ギミックの確認用） */
  showPassedNotes: boolean;
  /** 再生中にテキストのカーソルを追いかける */
  followPlayback: boolean;
  /** 自動保存の間隔（秒） */
  autosaveSeconds: number;
  /** レーンのグリッド（何分音符か） */
  laneGrid: number;
  /** レーンの拡大率（1秒あたりの幅 px） */
  laneZoom: number;
  /** レーンでノーツを置いたら、カーソルを1グリッド進める */
  laneAdvance: boolean;
  /** 分岐のある譜面では、レーンのノーツを 普通・玄人・達人 の3段で見せる */
  laneBranchRows: boolean;
  /** レーンの波形に、曲の音の立ち上がりの印を出す */
  laneOnsets: boolean;
  /** リズム辞書に登録した自分のリズム */
  rhythms: Rhythm[];
  /** 自分で選んだドン・カッの音のファイル名（音そのものはブラウザ内に保存） */
  hitSoundDon: string | null;
  hitSoundKa: string | null;
  /** 変えたキーの割り当て（変えていない操作は初期設定） */
  keymap: KeyMap;
  /** リアルタイム打ち込み：同じ色を2つほぼ同時に叩いたら大音符にする */
  recordBigOnDouble: boolean;
  /** リアルタイム打ち込み：同時とみなす間隔(ms) */
  recordDoubleMs: number;
  /** リアルタイム打ち込み：入力の遅れの補正(ms)。叩いた時刻からこの分だけ前に置く */
  recordLatencyMs: number;
  /** 密度の「1秒ごと」: 'sliding'=前後0.5秒のなめらかな値 / 'bucket'=1秒ずつ区切った値 */
  densitySecond: 'sliding' | 'bucket';
  /** 運手の分析：となりのノーツとの間がこの音符以下なら「つながり」とする（0 = 全部つなげる） */
  handGap: StreamGap;
  /** 見た目（色）: ダーク・ライト・OpenTaiko風・プロセカ風 */
  theme: ThemeName;
}

const DEFAULTS: Settings = {
  compat: 'auto',
  defaultEncoding: 'shift_jis',
  newMeasureWidth: 'fixed96',
  saveMode: 'saveAs',
  previewScrollRate: 1,
  playbackSpeed: 1,
  hitVolume: 0.8,
  musicVolume: 0.8,
  showPassedNotes: false,
  followPlayback: true,
  autosaveSeconds: 5,
  laneGrid: 16,
  laneZoom: 240,
  laneAdvance: true,
  laneBranchRows: true,
  laneOnsets: false,
  rhythms: [],
  hitSoundDon: null,
  hitSoundKa: null,
  keymap: {},
  recordBigOnDouble: true,
  recordDoubleMs: 30,
  recordLatencyMs: 0,
  densitySecond: 'sliding',
  handGap: 16,
  theme: 'dark',
};

const KEY = 'tja-editor.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const s: Settings = { ...DEFAULTS, ...JSON.parse(raw) };
    if (!['dark', 'light', 'opentaiko', 'proseka'].includes(s.theme)) s.theme = 'dark';
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // 保存できない環境（プライベートモードなど）は無視
  }
}
