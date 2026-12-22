/** 別名保存の画面を最初に開く場所 */
import { describe, expect, it } from 'vitest';
import { saveStart } from '../src/io/files';

const file = { kind: 'file', name: 'a.tja' } as unknown as FileSystemFileHandle;
const dir = { kind: 'directory', name: 'song' } as unknown as FileSystemDirectoryHandle;
const songs = (inside: unknown[], fail = false) =>
  ({
    resolve: async (h: unknown) => {
      if (fail) throw new Error('x');
      return inside.includes(h) ? ['06 Vocaloid', 'a.tja'] : null;
    },
  }) as unknown as FileSystemDirectoryHandle;

describe('saveStart', () => {
  it('Songs を開いていなければ今までどおり', async () => {
    expect(await saveStart(file, dir, null)).toBe(file);
    expect(await saveStart(null, dir, null)).toBe(dir);
    expect(await saveStart(null, null, null)).toBe(null);
  });
  it('新しい譜面・Songs の外の譜面は Songs フォルダから', async () => {
    const s = songs([]);
    expect(await saveStart(null, null, s)).toBe(s);
    expect(await saveStart(file, null, s)).toBe(s);
  });
  it('Songs の中の曲は、その曲のフォルダから', async () => {
    expect(await saveStart(file, dir, songs([file]))).toBe(file);
  });
  it('調べられないときは Songs フォルダから', async () => {
    const s = songs([], true);
    expect(await saveStart(file, null, s)).toBe(s);
  });
});
