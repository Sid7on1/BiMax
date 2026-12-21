import { layoutWidth, slidePane } from '../renderer/src/pane.flight';

class FakeElement {
  attributes = new Map<string, string>();
  props = new Map<string, string>();
  children: FakeElement[] = [];
  width = 0;
  style = {
    setProperty: (name: string, value: string) => { this.props.set(name, value); },
    removeProperty: (name: string) => { this.props.delete(name); },
    getPropertyValue: (name: string) => this.props.get(name) ?? '',
  };
  constructor(attrs: Record<string, string> = {}, width = 0) {
    for (const [key, value] of Object.entries(attrs)) this.attributes.set(key, value);
    this.width = width;
  }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  getBoundingClientRect(): { width: number } { return { width: this.width }; }
  querySelector(selector: string): FakeElement | null {
    const id = selector.match(/id="([a-z]+)"/)?.[1];
    return this.children.find((child) => child.attributes.get('id') === id && child.hasAttribute('data-panel')) ?? null;
  }
}

/** Sidebar | separator | task | separator | inspector, 1180px wide, as the app lays it out. */
function makeGroup(inspectorWidth: number) {
  const group = new FakeElement({}, 1180);
  const sidebar = new FakeElement({ 'data-panel': '', id: 'sidebar' }, 212);
  const inspector = new FakeElement({ 'data-panel': '', id: 'inspector' }, inspectorWidth);
  group.children = [
    sidebar, new FakeElement({ 'data-separator': '' }, 1), new FakeElement({ 'data-panel': '', id: 'task' }, 566),
    new FakeElement({ 'data-separator': '' }, 1), inspector,
  ];
  return { group, el: group as unknown as HTMLElement };
}

const registered = { getLayout: () => ({ sidebar: 18, task: 48, inspector: 34 }), setLayout: () => undefined };
const unregistered = { getLayout: (): Record<string, number> => { throw new Error('Could not find Group with id ":r0:"'); }, setLayout: () => undefined };
let callbacks: Map<number, FrameRequestCallback>;
const nativeRAF = global.requestAnimationFrame;
const nativeCAF = global.cancelAnimationFrame;
beforeEach(() => {
  callbacks = new Map();
  let next = 0;
  global.requestAnimationFrame = callback => { callbacks.set(++next, callback); return next; };
  global.cancelAnimationFrame = id => { callbacks.delete(id); };
});
afterEach(() => {
  global.requestAnimationFrame = nativeRAF;
  global.cancelAnimationFrame = nativeCAF;
});

function advance(time: number): void {
  const current = [...callbacks.values()];
  callbacks.clear();
  current.forEach(callback => callback(time));
}

test('the open width comes from the registered group, including separators', () => {
  const { el } = makeGroup(11.7);
  expect(layoutWidth(el, registered, 'inspector')).toBeCloseTo(0.34 * 1178, 5);
  expect(layoutWidth(el, unregistered, 'inspector')).toBeNull();
});

test('closing a pane below its default keeps the narrower content width', () => {
  const { group, el } = makeGroup(180);
  slidePane(el, registered, 'inspector', false, 307, false, jest.fn());
  expect(group.props.get('--flight-start-inspector')).toBe('180px');
});

test('opening starts at zero, passes through an intermediate width and removes the override', () => {
  const { group, el } = makeGroup(0);
  slidePane(el, registered, 'inspector', true, 218, false, jest.fn());
  expect(group.props.get('--flight-inspector')).toBe('0px');
  advance(0);
  advance(90);
  expect(parseFloat(group.props.get('--flight-inspector')!)).toBeGreaterThan(0);
  expect(parseFloat(group.props.get('--flight-inspector')!)).toBeLessThan(401);
  expect(parseFloat(group.props.get('--flight-start-inspector')!)).toBeCloseTo(400.52);
  advance(200);
  expect(group.hasAttribute('data-flight-inspector')).toBe(true);
  expect(parseFloat(group.props.get('--flight-inspector')!)).toBeCloseTo(400.52);
  advance(217);
  expect(group.hasAttribute('data-flight-inspector')).toBe(false);
});

test('a delayed paint reaches the closed edge before unmount and can still be cancelled', () => {
  const { group, el } = makeGroup(250);
  const finish = jest.fn();
  const cancel = slidePane(el, registered, 'inspector', false, 250, false, finish);
  advance(0);
  advance(70);
  advance(240);
  expect(group.props.get('--flight-inspector')).toBe('0px');
  expect(finish).not.toHaveBeenCalled();
  cancel();
  advance(260);
  expect(finish).not.toHaveBeenCalled();
});

test('closing keeps the live width until the slide ends, and reversal cancels the close', () => {
  const { group, el } = makeGroup(400);
  const finish = jest.fn();
  const cancel = slidePane(el, registered, 'inspector', false, 218, false, finish);
  expect(group.props.get('--flight-inspector')).toBe('400px');
  advance(0);
  advance(65);
  const halfway = parseFloat(group.props.get('--flight-inspector')!);
  expect(halfway).toBeLessThan(400);
  expect(halfway).toBeGreaterThan(0);
  group.children.at(-1)!.width = halfway;
  cancel();
  slidePane(el, registered, 'inspector', true, 218, false, finish);
  expect(group.props.get('--flight-inspector')).toBe(halfway + 'px');
  advance(65);
  advance(265);
  advance(282);
  expect(finish).not.toHaveBeenCalled();
  expect(group.hasAttribute('data-flight-inspector')).toBe(false);
});

test('Reduced Motion skips width animation', () => {
  const { group, el } = makeGroup(400);
  const finish = jest.fn();
  slidePane(el, registered, 'inspector', true, 218, true, finish);
  expect(group.hasAttribute('data-flight-inspector')).toBe(false);
  slidePane(el, registered, 'inspector', false, 218, true, finish);
  expect(group.props.get('--flight-inspector')).toBe('0px');
  expect(callbacks.size).toBe(0);
  expect(finish).toHaveBeenCalledTimes(1);
});
