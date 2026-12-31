import { expect, test } from 'vitest';
import { fitRowHeights } from '../src/lanes/rowHeights';

const rows = [
  { full: 20, min: 14 },
  { full: 48, min: 44 },
  { full: 20, min: 10 },
  { full: 44, min: 26 },
];

test('高さが足りるときは、余りをノーツの段に足す', () => {
  expect(fitRowHeights(rows, 1, 132)).toEqual([20, 48, 20, 44]);
  expect(fitRowHeights(rows, 1, 200)).toEqual([20, 116, 20, 44]);
});

test('高さが足りないときも、全部の段がちょうど収まる', () => {
  for (let h = 40; h < 132; h++) {
    const hs = fitRowHeights(rows, 1, h);
    expect(hs.reduce((a, b) => a + b, 0)).toBe(h);
    expect(Math.min(...hs)).toBeGreaterThan(0);
  }
  expect(fitRowHeights(rows, 1, 94)).toEqual([14, 44, 10, 26]);
});
