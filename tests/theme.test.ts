import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEME_LABELS, darken } from '../src/ui/themeColors';

describe('見た目の切り替え', () => {
  it('darken は #rrggbb を黒に近づけ、ほかの書き方はそのまま返す', () => {
    expect(darken('#ffffff', 0)).toBe('#ffffff');
    expect(darken('#ffffff', 0.5)).toBe('#808080');
    expect(darken('#c6f2ff', 0.2)).toBe('#9ec2cc');
    expect(darken('#000000', 0.3)).toBe('#000000');
    expect(darken('rgba(1,2,3,0.5)', 0.3)).toBe('rgba(1,2,3,0.5)');
  });

  it('ダーク以外のテーマはどれも styles.css に色の組があり、ノーツと背景の色を決めている', () => {
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    for (const name of Object.keys(THEME_LABELS)) {
      if (name === 'dark') continue;
      const start = css.indexOf(`:root[data-theme='${name}']`);
      expect(start, name).toBeGreaterThan(0);
      const block = css.slice(start, css.indexOf('}', start));
      for (const v of ['--bg:', '--fg:', '--canvas-bg:', '--note-don:', '--note-ka:', '--pv-lane:']) expect(block, `${name} ${v}`).toContain(v);
    }
  });

  it('キャンバスが読む変数は、すべて :root（ダーク）に決めてある', () => {
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
    const used = new Set<string>();
    for (const f of ['src/preview/renderer.ts', 'src/lanes/lanePanel.ts', 'src/stats/handsPanel.ts', 'src/stats/densityPanel.ts', 'src/gimmick/scrollPanel.ts']) {
      const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      for (const m of src.matchAll(/themeColor\('(--[a-z0-9-]+)'/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    for (const v of used) expect(root, v).toContain(`${v}:`);
  });
});
