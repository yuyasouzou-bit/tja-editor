/**
 * プレビューでのノーツの位置（判定枠からの距離）を計算する。
 * OpenTaiko 0.7 の NotesManager.GetNoteXY と CTja.ApplyNoteXYDirection
 * （MIT License, Copyright (c) 2021 0auBSQ）と同じ式。
 */
import { ScrollMode, type CompatMode } from '../core/timing';

/** 1280×720 の画面で 4拍 = 960px（OpenTaiko の Game_Notes_Interval の既定値） */
export const PX_PER_4BEATS = 960;

export interface ScrollObject {
  time: number;
  beatRe: number;
  beatIm: number;
  bpm: number;
  scrollRe: number;
  scrollIm: number;
  mode: ScrollMode;
  direction: number;
}

/**
 * 判定枠からのずれ（px）。x が正なら右（これから来る）、y が正なら下。
 * @param now 今の時刻(ms)
 * @param nowBeat 今の拍（16分=1、beatAt で求めたもの）
 * @param unit 4拍ぶんの px（画面の大きさに合わせたもの）
 * @param rate 見た目だけのスクロール倍率
 * @param isRoll 連打（TJAP3 互換では縦に動かず、#DIRECTION も効かない）
 */
export function scrollOffset(
  o: ScrollObject,
  now: number,
  nowBeat: { re: number; im: number },
  unit: number,
  rate: number,
  compat: CompatMode,
  isRoll = false,
): [number, number] {
  let nRe: number;
  let nIm: number;
  if (o.mode === ScrollMode.Normal) {
    // 4拍の数 = 時間差 × BPM / 240000 × SCROLL
    const q = ((o.time - now) * o.bpm) / 240000;
    nRe = q * o.scrollRe * rate;
    nIm = q * o.scrollIm * rate;
  } else {
    // 4拍の数 = 拍の差 / 16 × SCROLL（BMSCROLL は SCROLL を使わない）
    const dRe = (o.beatRe - nowBeat.re) / 16;
    const dIm = (o.beatIm - nowBeat.im) / 16;
    const sRe = o.mode === ScrollMode.BM ? rate : o.scrollRe * rate;
    const sIm = o.mode === ScrollMode.BM ? 0 : o.scrollIm * rate;
    nRe = dRe * sRe - dIm * sIm;
    nIm = dRe * sIm + dIm * sRe;
  }
  let dx = nRe * unit;
  let dy = nIm * unit;
  // 縦方向: OpenTaiko/TJAP3 は下向きが正、次郎互換は上向きが正。TJAP3 の連打は縦に動かない
  if (compat === 'tjap3' && isRoll) dy = 0;
  else if (compat === 'jiro1') dy = -dy;
  if (o.direction !== 0 && !(compat === 'tjap3' && isRoll)) {
    const dyOrig = dy;
    switch (o.direction) {
      case 1: // ↓
        [dx, dy] = [0, -dx];
        break;
      case 2: // ↑
        [dx, dy] = [0, dx];
        break;
      case 3: // ↙
        [dx, dy] = [dx, -dx];
        break;
      case 4: // ↖
        [dx, dy] = [dx, dx];
        break;
      case 5: // →
        [dx, dy] = [-dx, 0];
        break;
      case 6: // ↘
        [dx, dy] = [-dx, -dx];
        break;
      case 7: // ↗
        [dx, dy] = [-dx, dx];
        break;
    }
    // TJAP3/OpenTaiko: 複素数の #SCROLL による縦の動きはそのまま残す
    if (compat !== 'jiro1' && dyOrig !== 0) dy = dyOrig;
  }
  return [dx, dy];
}
