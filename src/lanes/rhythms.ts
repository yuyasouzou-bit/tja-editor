/**
 * リズム辞書：よく使うリズムを名前をつけてしまっておき、カーソルの位置に置く。
 * 位置は「最初のノーツからの長さ（全音符いくつ分か）」で持つので、どの拍子・BPMの小節にも置ける。
 */
import { frac, type Frac } from '../core/frac';

export interface RhythmItem {
  w: Frac;
  ch: string;
  balloon?: number;
}
export interface Rhythm {
  name: string;
  items: RhythmItem[];
}

/** '1210' のような文字の並びを、grid 分音符ごとのリズムにする（0 は置かない） */
export function rhythmFromText(text: string, grid: number): RhythmItem[] {
  const out: RhythmItem[] = [];
  [...text].forEach((ch, k) => {
    if (ch !== '0') out.push({ w: frac(k, grid), ch });
  });
  return out;
}

const NAME: Record<string, string> = { '1': 'ド', '2': 'カ', '3': 'ドン', '4': 'カッ', '5': '連', '6': '大連', '7': '風', '8': '' };

/** リズムを「ドドカ」のような短い文字で */
export function rhythmLabel(items: readonly RhythmItem[]): string {
  const s = items.map((it) => NAME[it.ch] ?? it.ch).join('');
  return s.length > 16 ? s.slice(0, 16) + '…' : s || '（空）';
}

/** 最初から入っているリズム（消せない） */
export const BUILTIN_RHYTHMS: readonly Rhythm[] = [
  { name: 'ドドド（16分）', items: rhythmFromText('111', 16) },
  { name: 'ドカド（16分）', items: rhythmFromText('121', 16) },
  { name: 'ドドドド（16分）', items: rhythmFromText('1111', 16) },
  { name: 'ドカドカ（16分）', items: rhythmFromText('1212', 16) },
  { name: '5連打 ドドドドド（16分）', items: rhythmFromText('11111', 16) },
  { name: '3連符 ドドド（12分）', items: rhythmFromText('111', 12) },
  { name: 'ドドド（24分）', items: rhythmFromText('111', 24) },
  { name: 'ドドン（16分＋8分）', items: rhythmFromText('1101', 16) },
];

/** 保存されたリズムを読む（形のおかしいものは捨てる） */
export function sanitizeRhythms(v: unknown): Rhythm[] {
  if (!Array.isArray(v)) return [];
  const out: Rhythm[] = [];
  for (const r of v) {
    if (!r || typeof r.name !== 'string' || !Array.isArray(r.items)) continue;
    const items: RhythmItem[] = [];
    for (const it of r.items) {
      if (!it || typeof it.ch !== 'string' || !it.w || !Number.isInteger(it.w.n) || !Number.isInteger(it.w.d) || it.w.d <= 0) continue;
      items.push({ w: frac(it.w.n, it.w.d), ch: it.ch, balloon: typeof it.balloon === 'number' ? it.balloon : undefined });
    }
    if (items.length) out.push({ name: r.name.slice(0, 40), items });
  }
  return out;
}
