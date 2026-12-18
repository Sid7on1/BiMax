import { StreamPlayout, visibleStreamEnd } from '../renderer/src/stream.playout';

test('uneven arrivals play continuously with a bounded first paint and tail', () => {
  const clock = new StreamPlayout();
  const packets = [0, 240, 630, 760, 1380, 1800, 2010, 2740, 2990, 3440, 3720, 4310, 4610, 4950, 5440];
  let received = 0, visible = 0, next = 0;
  const paints: number[] = [];
  for (let ms = 0; ms < 7_000; ms += 16) {
    if (next < packets.length && packets[next] <= ms) {
      received += ('a' + next++ + 'x').length * 18;
      clock.receive(received, ms);
    }
    const end = clock.visible(ms);
    expect(end).toBeGreaterThanOrEqual(visible);
    expect(end).toBeLessThanOrEqual(received);
    if (end > visible) paints.push(ms);
    visible = end;
  }
  expect(paints[0]).toBeGreaterThanOrEqual(800);
  expect(paints[0]).toBeLessThan(1100);
  expect(Math.max(...paints.slice(1).map((time, i) => time - paints[i]))).toBeLessThanOrEqual(48);
  expect(visible).toBe(900);
});

test('same time gives the same position across refresh rates, pause and reset', () => {
  const slow = new StreamPlayout(), fast = new StreamPlayout();
  for (const clock of [slow, fast]) clock.receive(512, 0);
  for (let ms = 0; ms < 1200; ms += 8) fast.visible(ms);
  expect(fast.visible(1200)).toBe(slow.visible(1200));
  expect(fast.visible(50_000)).toBe(512);
  fast.receive(600, 50_001);
  fast.flush(600);
  expect(fast.visible(50_001)).toBe(600);
  fast.receive(10, 50_002);
  expect(fast.visible(50_002)).toBe(0);
  expect(fast.visible(52_000)).toBe(10);
});

test('raw packet boundaries and painted prefixes never expose lone high surrogates', () => {
  expect(visibleStreamEnd('a\ud83d', 2)).toBe(1);
  for (const cluster of ['👩🏽‍💻', 'e\u0301', '🇮🇳', 'நி']) {
    const text = 'x' + cluster + 'y';
    expect(visibleStreamEnd(text, 0)).toBe(0);
    expect(text.slice(0, visibleStreamEnd(text, 2))).toBe('x' + cluster);
  }
});
