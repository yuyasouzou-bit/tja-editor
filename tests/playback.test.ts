import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NoteKind } from '../src/core/notes';
import type { TimedNote } from '../src/core/timing';
import { Playback } from '../src/editor/playback';

/** 音の出力遅れ（秒）を変えられる、にせの AudioContext */
let latency = 0;
let ctx: FakeContext;
class FakeContext {
  currentTime = 0;
  state = 'running';
  sampleRate = 8000;
  destination = {};
  baseLatency = 0.01;
  outputLatency = latency;
  starts: number[] = [];
  constructor() {
    ctx = this;
  }
  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }
  createBuffer(_ch: number, len: number) {
    const d = new Float32Array(len);
    return { getChannelData: () => d };
  }
  createBufferSource() {
    return { buffer: null, connect() {}, disconnect() {}, stop() {}, start: (when: number) => this.starts.push(when) };
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('AudioContext', FakeContext);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const cases = [0, 0.05, 0.16, 0.2, 0.3].flatMap((lat) => [0.5, 1, 2].map((speed) => [lat, speed] as const));

test.each(cases)('出力遅れ %f 秒・速度 %f でも、ドン・カッの音が全部正しい時刻に1回ずつ鳴る', (lat, speed) => {
  latency = lat;
  const notes = Array.from({ length: 50 }, (_, i) => ({
    time: 500 + i * 103,
    kind: i % 2 ? NoteKind.Ka : NoteKind.Don,
    branches: 7,
    endIdx: -1,
    balloon: 0,
  })) as unknown as TimedNote[];
  const pb = new Playback(() => ({ notes, branchMask: 1, offsetMs: 0, music: null, endTime: 6000 }));
  pb.setSpeed(speed);
  pb.play();
  for (let i = 0; i < 600; i++) {
    ctx.currentTime += 0.025;
    vi.advanceTimersByTime(25);
  }
  pb.pause();
  expect(ctx.starts.length).toBe(notes.length);
  ctx.starts.forEach((t, i) => expect(t).toBeCloseTo(notes[i].time / 1000 / speed, 6));
});
