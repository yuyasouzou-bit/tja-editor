/** 重さの確認用に、とても長い譜面を作る */
export function makeHugeChart(measures = 280, div = 192): string {
  const out = ['TITLE:stress', 'BPM:240', 'OFFSET:0', '', 'COURSE:Oni', 'LEVEL:10', '', '#START', '#HBSCROLL'];
  const pattern = '1212112122121121';
  for (let m = 0; m < measures; m++) {
    if (m % 8 === 0) out.push(`#SCROLL ${1 + (m % 5) * 0.25}`);
    if (m % 16 === 4) out.push('#BPMCHANGE 260');
    if (m % 16 === 12) out.push('#BPMCHANGE 240');
    // 96文字×2行（192分）
    let line = '';
    for (let i = 0; i < div; i++) line += pattern[(i + m) % pattern.length];
    out.push(line.slice(0, div / 2) + ' // メモ');
    out.push(line.slice(div / 2) + ',');
  }
  out.push('#END');
  return out.join('\r\n');
}
