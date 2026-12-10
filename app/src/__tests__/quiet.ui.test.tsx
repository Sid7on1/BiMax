import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThinkingIndicator } from '../renderer/src/components/ThinkingIndicator';
const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../renderer/src', file), 'utf8');
const css = () => read('styles.css');

// The rotating words were the owner's request. The text still surfaces the real running state.
test('the working row rotates its words, and still shows the real retry status and reasoning', () => {
  const html = renderToStaticMarkup(<ThinkingIndicator thinking="Look at the current files first." status="Provider retry in 2s" />);
  expect(html).toContain('Provider retry in 2s');
  expect(html).toContain('Look at the current files first.');
  const source = read('components/ThinkingIndicator.tsx');
  expect(source).toMatch(/THINKING_VERBS/);
  expect(source).toMatch(/nextVerb/);
  expect(css().match(/\.thinking-verb \{([^}]*)\}/)![1]).toContain('animation: thinking-shimmer');
});
test('new-chat starters offer editable drafts and the shared controls still respond on hover', () => {
  expect(css().match(/\.pressable:hover::after \{([^}]*)\}/)![1]).toContain('translateX(125%)');
  const home = read('components/HomeView.tsx');
  expect(home).toContain("new CustomEvent('bimax:compose-insert'");
  expect(home).not.toContain('sessionsMeta()');
});
test('dense history leads with the task title before its age or metadata', () => {
  const source = read('components/GalleryView.tsx');
  expect(source).toMatch(/title=\{title\}>\{title\}<\/span>[\s\S]*?\[date, detail\]/);
});
test('a pressed button is not boxed in by an outline', () => {
  expect(css()).not.toMatch(/button:enabled:active[\s\S]{0,200}outline: 1px solid currentColor/);
});
