import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { mindSingletonRoot } from '../self.model';

test('Jest reuses a private mind directory for the lifetime of the loaded engine', () => {
  const root = mindSingletonRoot();
  expect(existsSync(root)).toBe(true);
  expect(mindSingletonRoot()).toBe(root);
  expect(dirname(root)).toBe(process.env.BIMAX_JEST_ROOT);
  jest.isolateModules(() => {
    const second = require('../self.model').mindSingletonRoot();
    expect(second).not.toBe(root);
    expect(dirname(second)).toBe(dirname(root));
  });
});
