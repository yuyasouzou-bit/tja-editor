import { describe, expect, it } from 'vitest';
import { entryName } from '../src/app/update';

describe('新しい版の確認', () => {
  it('ページからアプリ本体の名前を取り出す', () => {
    expect(entryName('<script type="module" crossorigin src="./assets/index-Dn8AE-iZ.js"></script>')).toBe('index-Dn8AE-iZ.js');
    expect(entryName('<script type="module" crossorigin="" src="./assets/index-Dn8AE-iZ.js"></script>')).toBe('index-Dn8AE-iZ.js');
  });
  it('違うページ（開発版やエラー画面）では何も返さない', () => {
    expect(entryName('<script type="module" src="/src/main.ts"></script>')).toBeNull();
    expect(entryName('<h1>404</h1>')).toBeNull();
  });
});
