/**
 * 行単位の差分（Myers のアルゴリズム）。
 * 保存時に「元のファイルのどの行が、今のどの行と同じか」を求め、
 * 同じ行は元のバイト列・改行コードをそのまま書き出すために使う。
 */

/**
 * a と b の対応表を返す。戻り値 map[j] = b[j] と同じ a の行番号（なければ -1）。
 * 差分が大きすぎる場合は、計算量を抑えるために前後一致＋内容一致で近似する。
 */
export function matchLines(a: readonly string[], b: readonly string[], maxEditDistance = 4000): Int32Array {
  const map = new Int32Array(b.length).fill(-1);
  // 前方・後方の一致部分を先に取り除く（ほとんどの編集はこれで済む）
  let pre = 0;
  const minLen = Math.min(a.length, b.length);
  while (pre < minLen && a[pre] === b[pre]) {
    map[pre] = pre;
    pre++;
  }
  let suf = 0;
  while (suf < minLen - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
    map[b.length - 1 - suf] = a.length - 1 - suf;
    suf++;
  }
  const aStart = pre;
  const aEnd = a.length - suf;
  const bStart = pre;
  const bEnd = b.length - suf;
  if (aStart >= aEnd || bStart >= bEnd) return map;

  // 文字列を整数IDにして比較を速くする
  const ids = new Map<string, number>();
  const idOf = (s: string) => {
    let v = ids.get(s);
    if (v === undefined) {
      v = ids.size;
      ids.set(s, v);
    }
    return v;
  };
  const A = new Int32Array(aEnd - aStart);
  const B = new Int32Array(bEnd - bStart);
  for (let i = 0; i < A.length; i++) A[i] = idOf(a[aStart + i]);
  for (let j = 0; j < B.length; j++) B[j] = idOf(b[bStart + j]);

  const pairs = myers(A, B, maxEditDistance);
  if (pairs) {
    for (const [i, j] of pairs) map[bStart + j] = aStart + i;
  } else {
    greedyMatch(A, B, (i, j) => (map[bStart + j] = aStart + i));
  }
  return map;
}

/** Myers O(ND)。一致した (i, j) の組を返す。D が上限を超えたら null */
function myers(A: Int32Array, B: Int32Array, maxD: number): Array<[number, number]> | null {
  const N = A.length;
  const M = B.length;
  const max = Math.min(N + M, maxD);
  const offset = max + 1;
  const V = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(V.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && V[offset + k - 1] < V[offset + k + 1])) x = V[offset + k + 1];
      else x = V[offset + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) {
        x++;
        y++;
      }
      V[offset + k] = x;
      if (x >= N && y >= M) {
        return backtrack(trace, d, N, M, offset, A, B);
      }
    }
  }
  return null;
}

function backtrack(
  trace: Int32Array[],
  dEnd: number,
  N: number,
  M: number,
  offset: number,
  _A: Int32Array,
  _B: Int32Array,
): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  let x = N;
  let y = M;
  for (let d = dEnd; d > 0; d--) {
    const V = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && V[offset + k - 1] < V[offset + k + 1])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = V[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    pairs.push([x, y]);
  }
  pairs.reverse();
  return pairs;
}

/** 近似: 内容が同じ行を前から順に対応づける */
function greedyMatch(A: Int32Array, B: Int32Array, set: (i: number, j: number) => void): void {
  const positions = new Map<number, number[]>();
  for (let i = A.length - 1; i >= 0; i--) {
    let arr = positions.get(A[i]);
    if (!arr) positions.set(A[i], (arr = []));
    arr.push(i);
  }
  let lastI = -1;
  for (let j = 0; j < B.length; j++) {
    const arr = positions.get(B[j]);
    if (!arr) continue;
    while (arr.length && arr[arr.length - 1] <= lastI) arr.pop();
    if (arr.length) {
      const i = arr.pop()!;
      set(i, j);
      lastI = i;
    }
  }
}
