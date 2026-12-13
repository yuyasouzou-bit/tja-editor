/**
 * Songs フォルダの一覧に出す、曲ごとの情報（曲名・ジャンル・コースとレベル）を tja から読む。
 * 一覧を作るだけなので、譜面の中身までは読まない。
 */
import { courseValueToDifficulty } from '../core/parser';

export interface SongCourse {
  /** 0:かんたん 〜 4:おに(裏)、5:タワー、6:段位 */
  difficulty: number;
  level: number | null;
}

export interface SongInfo {
  title: string;
  subtitle: string;
  /** tja の GENRE:（無ければ空） */
  genre: string;
  courses: SongCourse[];
}

function headerOf(raw: string): [string, string] | null {
  const cut = raw.indexOf('//');
  const line = (cut >= 0 ? raw.slice(0, cut) : raw).trim();
  if (line.startsWith('#')) return [line.split(/\s+/)[0].toUpperCase(), ''];
  const c = line.indexOf(':');
  if (c <= 0) return null;
  return [line.slice(0, c).trim().toUpperCase(), line.slice(c + 1).trim()];
}

/** tja の文章から、一覧に出す情報を読む */
export function readSongInfo(text: string): SongInfo {
  const info: SongInfo = { title: '', subtitle: '', genre: '', courses: [] };
  let difficulty = 3;
  let level: number | null = null;
  let inChart = false;
  for (const raw of text.split('\n')) {
    const h = headerOf(raw);
    if (!h) continue;
    const [key, value] = h;
    if (key === '#START') {
      inChart = true;
      if (!info.courses.some((c) => c.difficulty === difficulty)) info.courses.push({ difficulty, level });
      continue;
    }
    if (key === '#END') {
      inChart = false;
      continue;
    }
    if (inChart) continue;
    if (key === 'TITLE' && !info.title) info.title = value;
    else if (key === 'SUBTITLE' && !info.subtitle) info.subtitle = value.replace(/^(--|\+\+)/, '');
    else if (key === 'GENRE' && !info.genre) info.genre = value;
    else if (key === 'COURSE') {
      difficulty = courseValueToDifficulty(value);
      level = null;
    } else if (key === 'LEVEL') {
      const n = parseInt(value, 10);
      level = Number.isFinite(n) ? n : null;
    }
  }
  info.courses.sort((a, b) => a.difficulty - b.difficulty);
  return info;
}

/** box.def（#GENRE:）や genre.ini（GenreName=）からジャンル名を読む */
export function genreFromDef(text: string): string | null {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    let m = /^#GENRE\s*:\s*(.+)$/i.exec(line);
    if (m) return m[1].trim();
    m = /^GenreName\s*=\s*(.+)$/i.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** 探すときに、大文字小文字・全角半角・ひらがなカタカナの違いを無視する */
export function foldForSearch(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

/** 一覧の行の短い表記（例：「鬼10 裏9」） */
export const COURSE_SHORT = ['か', 'ふ', 'む', '鬼', '裏', 'タ', '段'] as const;

export function coursesLabel(courses: readonly SongCourse[]): string {
  return courses.map((c) => `${COURSE_SHORT[c.difficulty] ?? '?'}${c.level ?? ''}`).join(' ');
}
