/**
 * ノーツ記号の定義（OpenTaiko 0.7 の NotesManager.CharToNoteType に合わせる）。
 * 大文字のみが記号として扱われ、小文字や未定義の英字は「空白（置かない）」扱い。
 */

export enum NoteKind {
  Blank = 0,
  Don = 1,
  Ka = 2,
  DonBig = 3,
  KaBig = 4,
  Roll = 5,
  RollBig = 6,
  Balloon = 7,
  RollEnd = 8,
  Kusudama = 9,
  /** A: 手をつなぐ大ドン（2P） */
  DonHand = 10,
  /** B: 手をつなぐ大カッ（2P） */
  KaHand = 11,
  /** C: 爆弾（地雷） */
  Bomb = 12,
  /** D: 導火線連打（ProjectOutfox由来） */
  Fuse = 13,
  /** F: ADLIB（見えないノーツ） */
  Adlib = 15,
  /** G: 紫ノーツ（ドンとカッ同時） */
  Kadon = 16,
  /** H: 大連打（Taiko） */
  RollH = 17,
  /** I: 連打（Taiko） */
  RollI = 18,
  /** 定義されていない記号（空白として扱う） */
  Unknown = -1,
}

const CHAR_TO_KIND: Record<string, NoteKind> = {
  '0': NoteKind.Blank,
  '1': NoteKind.Don,
  '2': NoteKind.Ka,
  '3': NoteKind.DonBig,
  '4': NoteKind.KaBig,
  '5': NoteKind.Roll,
  '6': NoteKind.RollBig,
  '7': NoteKind.Balloon,
  '8': NoteKind.RollEnd,
  '9': NoteKind.Kusudama,
  A: NoteKind.DonHand,
  B: NoteKind.KaHand,
  C: NoteKind.Bomb,
  D: NoteKind.Fuse,
  F: NoteKind.Adlib,
  G: NoteKind.Kadon,
  H: NoteKind.RollH,
  I: NoteKind.RollI,
};

export function noteKindOf(ch: string): NoteKind {
  return CHAR_TO_KIND[ch] ?? NoteKind.Unknown;
}

export const NOTE_CHAR: Partial<Record<NoteKind, string>> = Object.fromEntries(
  Object.entries(CHAR_TO_KIND).map(([c, k]) => [k, c]),
);

/** コンボに数えるノーツ（OpenTaiko の IsMissableNote） */
export const isComboNote = (k: NoteKind) =>
  k === NoteKind.Don ||
  k === NoteKind.Ka ||
  k === NoteKind.DonBig ||
  k === NoteKind.KaBig ||
  k === NoteKind.DonHand ||
  k === NoteKind.KaHand ||
  k === NoteKind.Kadon;

export const isDonLike = (k: NoteKind) => k === NoteKind.Don || k === NoteKind.DonBig || k === NoteKind.DonHand;
export const isKaLike = (k: NoteKind) => k === NoteKind.Ka || k === NoteKind.KaBig || k === NoteKind.KaHand;
export const isBigNote = (k: NoteKind) =>
  k === NoteKind.DonBig || k === NoteKind.KaBig || k === NoteKind.DonHand || k === NoteKind.KaHand;

/** 連打系（終端 8 を除く頭） */
export const isRollHead = (k: NoteKind) =>
  k === NoteKind.Roll ||
  k === NoteKind.RollBig ||
  k === NoteKind.RollH ||
  k === NoteKind.RollI ||
  k === NoteKind.Balloon ||
  k === NoteKind.Kusudama ||
  k === NoteKind.Fuse;

export const isBalloonLike = (k: NoteKind) => k === NoteKind.Balloon || k === NoteKind.Kusudama || k === NoteKind.Fuse;
export const isDrumroll = (k: NoteKind) =>
  k === NoteKind.Roll || k === NoteKind.RollBig || k === NoteKind.RollH || k === NoteKind.RollI;
export const isBigRoll = (k: NoteKind) => k === NoteKind.RollBig || k === NoteKind.RollH;

/** 叩く対象になるノーツ（空白・未定義以外） */
export const isPlacedNote = (k: NoteKind) => k !== NoteKind.Blank && k !== NoteKind.Unknown;

export const NOTE_LABEL_JA: Partial<Record<NoteKind, string>> = {
  [NoteKind.Don]: 'ドン',
  [NoteKind.Ka]: 'カッ',
  [NoteKind.DonBig]: '大ドン',
  [NoteKind.KaBig]: '大カッ',
  [NoteKind.Roll]: '連打',
  [NoteKind.RollBig]: '大連打',
  [NoteKind.Balloon]: '風船',
  [NoteKind.RollEnd]: '連打の終わり',
  [NoteKind.Kusudama]: 'くすだま',
  [NoteKind.DonHand]: '手つなぎ大ドン',
  [NoteKind.KaHand]: '手つなぎ大カッ',
  [NoteKind.Bomb]: '爆弾',
  [NoteKind.Fuse]: '導火線連打',
  [NoteKind.Adlib]: 'ADLIB',
  [NoteKind.Kadon]: '紫ノーツ',
  [NoteKind.RollH]: '大連打(H)',
  [NoteKind.RollI]: '連打(I)',
};
