import { mkdtempSync, readFileSync, rmSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reflexChoices } from '../main/reflex.choices';
import { REFLEX_TOOLS } from '../shared/reflex.choices';

let home: string;
let file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'reflex-choice-'));
  file = join(home, '.bimax-reflex', 'choices-v1.json');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const example = { action: 'save', query: 'Find files containing a word', choice: 'GrepTool', consent: true };
test('never records a count request, missing consent or disallowed text', () => {
  expect(reflexChoices(home, { action: 'count' })).toEqual({ count: 0 });
  for (const patch of [{ consent: false }, { choice: 'OtherTool' }, { query: 'My secret here' }, { query: 'A file /Users/me' }, {query: 'a@b.example'}]) {
    expect(reflexChoices(home, { ...example, ...patch }).error).toBeTruthy();
  }
  expect(existsSync(file)).toBe(false);
});
test('one reviewed choice, private permissions, update and confirmed clear', () => {
  expect(reflexChoices(home, { ...example, screenshot: 'discard', history: 'discard' })).toEqual({count: 1});
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, votes: [{
    query: example.query, choice: example.choice, consent: true, source: 'bimax-explicit-v1', options: REFLEX_TOOLS.map(([id]) => id),
  }]});
  expect(reflexChoices(home, { ...example, choice: 'none' })).toEqual({count: 1});
  expect(reflexChoices(home, { ...example, choice: 'ambiguous' })).toEqual({count: 1});
  expect(reflexChoices(home, { action: 'clear' }).error).toBeTruthy();
  expect(existsSync(file)).toBe(true);
  expect(reflexChoices(home, { action: 'clear', confirmed: true })).toEqual({count: 0});
  expect(existsSync(file)).toBe(false);
});
test('reject links outside the choice store', () => {
  symlinkSync(tmpdir(), join(home, '.bimax-reflex'));
  expect(reflexChoices(home, example).error).toBeTruthy();
});
