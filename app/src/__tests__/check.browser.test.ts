jest.mock('electron', () => ({}), { virtual: true });

import { pageCommand } from '../main/check.browser';

describe('offline linked UI checks', () => {
  test.each([
    ['Browser.grantPermissions', {}],
    ['Target.attachToTarget', {}],
    ['Target.setAutoAttach', {}],
    ['Network.loadNetworkResource', {}],
    ['DOM.setFileInputFiles', {}],
    ['Page.setBypassCSP', {}],
    ['Page.navigate', { url: 'file:///etc/hosts' }],
    ['Page.navigate', { url: 'https://fixture.invalid.example/' }],
    ['Page.navigate', { url: 'http://127.0.0.1/' }],
    ['Page.captureScreenshot', { clip: { width: 120000 } }],
    ['Emulation.setDeviceMetricsOverride', { width: 99999, height: 800, deviceScaleFactor: 1 }],
    ['Input.dispatchKeyEvent', { modifiers: 4, key: 'v' }],
    ['Input.dispatchKeyEvent', { commands: ['paste'] }],
  ] as const)('rejects %s outside the page capability', (method, args) => {
    expect(() => pageCommand(method, args)).toThrow('Unavailable');
  });

  test('limits navigation and script worlds to the fixture', () => {
    const url = 'https://fixture.invalid/';
    expect(pageCommand('Page.navigate', { url, referrer: 'https://example.org' })).toEqual({ url });
    expect(pageCommand('Page.createIsolatedWorld', { frameId: 'main', worldName: 'test', grantUniveralAccess: true }))
      .toEqual({ frameId: 'main', worldName: 'test' });
    expect(pageCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2 }))
      .toEqual({ width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
  });
});
