/**
 * レーンエディタのウィンドウ（1-B で作る。今は場所だけ用意している）。
 */
export class LanePanel {
  readonly element: HTMLElement;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'lane-panel placeholder';
    this.element.innerHTML =
      '<div><strong>レーンエディタ</strong><br>次の段階（1-B）で、ノーツ・BPM・拍子・SCROLL・ゴーゴーなどを<br>ここで直接置けるようになります。</div>';
  }
}
