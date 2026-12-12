/**
 * 設定（ブラウザの localStorage に保存）。
 */
import type { CompatMode } from '../core/timing';
import type { TextEncodingName } from '../core/encoding';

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
  /** 自分で選んだドン・カッの音のファイル名（音そのものはブラウザ内に保存） */
  hitSoundDon: string | null;
  hitSoundKa: string | null;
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
  hitSoundDon: null,
  hitSoundKa: null,
};

const KEY = 'tja-editor.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    return { ...DEFAULTS, ...JSON.parse(raw) };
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
