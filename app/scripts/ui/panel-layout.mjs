import assert from 'node:assert/strict';

const sidebar = '.sidebar-chrome-toggle';
const inspector = '.inspector-chrome-toggle';
const shortcut = '.canvas-chrome [title="Open saved artifacts"]';
const lane = '[aria-label="Workbench"] h2';

const paneWidth = (page, id) => page.$eval('#' + id, panel => panel.getBoundingClientRect().width);
const near = (actual, expected) => Math.abs(actual - expected) <= 1;
const waitWidth = (page, id, width) => page.waitForFunction((id, width) => {
  const panel = document.getElementById(id);
  return panel && Math.abs(panel.getBoundingClientRect().width - width) <= 1 && !document.querySelector('[data-flight-' + id + ']');
}, {}, id, width);
const waitLane = (page, label) => page.waitForFunction((selector, label) => document.querySelector(selector)?.textContent === label, {}, lane, label);

export async function readPanelChrome(page) {
  return page.evaluate(() => {
    const shell = document.querySelector('.workspace-shell');
    const frame = shell.getBoundingClientRect();
    const left = shell.querySelector('.sidebar-chrome-toggle').getBoundingClientRect();
    const right = shell.querySelector('.inspector-chrome-toggle').getBoundingClientRect();
    const chat = shell.querySelector('.chat-canvas');
    const corners = getComputedStyle(chat.querySelector('.chat-backdrop'));
    const joins = ['::before', '::after'].map(pseudo => getComputedStyle(chat, pseudo));
    const paneColors = [
      chat.querySelector('.chat-backdrop'),
      shell.querySelector('#sidebar .sidebar-shell'),
      shell.querySelector('#inspector .evidence-studio'),
    ].map(element => element && getComputedStyle(element).backgroundColor);
    const material = {
      paneColors,
      rail: getComputedStyle(shell.querySelector('.sidebar-rail')).backgroundColor,
      seams: joins.map(join => join.backgroundImage),
      faint: getComputedStyle(shell).getPropertyValue('--color-faint').trim(),
    };
    return {
      fullscreen: shell.hasAttribute('data-native-fullscreen'),
      leftInset: left.left - frame.left,
      rightInset: frame.right - right.right,
      aligned: left.top === right.top && left.height === right.height && left.width === right.width,
      cornerRadii: [corners.borderTopLeftRadius, corners.borderBottomLeftRadius, corners.borderTopRightRadius, corners.borderBottomRightRadius],
      curvedJoins: joins.every((join, index) =>
        join.backgroundImage.split('radial-gradient(').length === 3
        && join.backgroundSize.endsWith('1px calc(100% - 18px)')
        && join.backgroundPosition.endsWith(index === 0 ? '0% 50%' : '100% 50%')
        && join.width === corners.borderTopLeftRadius),
      material,
    };
  });
}

export function assertGlassMaterial({ paneColors, rail, seams, faint }) {
  const luminance = values => values.map(value => {
    const unit = value / 255;
    return unit <= .04045 ? unit / 12.92 : ((unit + .055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const text = luminance(faint.match(/[\da-f]{2}/gi).map(value => parseInt(value, 16)));
  const backdrop = text > .2 ? 64 : 220;
  assert.equal(rail, paneColors[1], 'The docked rail and sidebar share a tint');
  assert.equal(seams.length, 2);
  for (const seam of seams) assert.match(seam, /linear-gradient\(/, 'The panes have a visible seam');
  for (const color of paneColors) {
    assert.match(color, /^rgba\(/, 'Every pane passes through some of the shared backdrop');
    const [red, green, blue, alpha] = color.match(/[\d.]+/g).map(Number);
    assert(alpha > 0 && alpha < 1);
    const background = luminance([red, green, blue].map(channel => alpha * channel + (1 - alpha) * backdrop));
    const ratio = (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
    assert(ratio >= 4.5, `Secondary text ${faint} on ${color} meets 4.5:1 over the test backdrop`);
  }
}

export async function checkPanelCornersAndFullscreen(page) {
  await page.click(inspector);
  await page.waitForSelector('#inspector [aria-label="Workbench"]', { visible: true });
  await page.waitForFunction(() => !document.querySelector('[data-flight-inspector]'));
  await page.mouse.move(4, 120);
  const setChrome = async (fullScreen, maximized) => {
    await page.evaluate(chrome => {
      const harness = window.__bimaxHarness;
      harness.callbacks.windowChrome.forEach(listener => listener(chrome));
    }, { fullScreen, maximized, active: !maximized, accent: null });
    await page.waitForFunction((fullScreen, maximized) =>
      document.querySelector('.workspace-shell').hasAttribute('data-native-fullscreen') === fullScreen
      && (document.documentElement.dataset.windowActive === 'false') === maximized, {}, fullScreen, maximized);
    return readPanelChrome(page);
  };
  const windowed = await setChrome(false, false);
  assertGlassMaterial(windowed.material);
  assert.equal(windowed.leftInset, 73);
  assert(windowed.curvedJoins);
  assert.deepEqual(windowed.cornerRadii, ['9px', '9px', '9px', '9px']);
  const maximized = await setChrome(false, true);
  assert.equal(maximized.leftInset, windowed.leftInset, 'Keep room for the traffic lights in a zoomed window');
  assert.deepEqual(maximized.material, windowed.material);
  const fullscreen = await setChrome(true, false);
  assert.deepEqual(fullscreen.material, windowed.material);
  assert.equal(fullscreen.leftInset, fullscreen.rightInset);
  assert(fullscreen.aligned && fullscreen.curvedJoins);
  const appearance = await page.evaluate(() => document.documentElement.dataset.appearance);
  await page.evaluate(() => {
    document.documentElement.classList.remove('theme-moonlight', 'theme-starlight');
    document.documentElement.classList.add('theme-starlight');
  });
  const settleTints = colors => page.waitForFunction(colors => [
    '.chat-backdrop', '#sidebar .sidebar-shell', '#inspector .evidence-studio', '.sidebar-rail',
  ].every((selector, index) => getComputedStyle(document.querySelector(selector)).backgroundColor
    === colors[index === 3 ? 1 : index]), {}, colors);
  await settleTints(['rgba(252, 252, 251, 0.74)', 'rgba(243, 243, 241, 0.74)', 'rgba(248, 248, 246, 0.68)']);
  const light = await setChrome(false, false);
  assertGlassMaterial(light.material);
  assert.notDeepEqual(light.material.paneColors, windowed.material.paneColors);
  assert.deepEqual((await setChrome(false, true)).material, light.material);
  assert.deepEqual((await setChrome(true, false)).material, light.material);
  const cdp = await page.target().createCDPSession();
  const normal = [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }];
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [...normal, { name: 'prefers-reduced-transparency', value: 'reduce' }, { name: 'prefers-contrast', value: 'more' }],
  });
  await settleTints(['rgb(250, 250, 249)', 'rgb(243, 243, 241)', 'rgb(247, 247, 245)']);
  const reduced = (await setChrome(false, false)).material;
  for (const color of reduced.paneColors) assert.match(color, /^rgb\(/, 'Reduce Transparency uses solid colors');
  assert.deepEqual((await setChrome(true, false)).material, reduced);
  await cdp.send('Emulation.setEmulatedMedia', { features: normal });
  await cdp.detach();
  await page.evaluate(appearance => {
    document.documentElement.classList.remove('theme-starlight');
    document.documentElement.classList.add('theme-' + appearance);
  }, appearance);
  await settleTints(windowed.material.paneColors);
  await page.click(sidebar);
  await page.waitForSelector('#sidebar', { hidden: true });
  await page.waitForFunction(chatColor =>
    getComputedStyle(document.querySelector('.sidebar-rail')).backgroundColor === chatColor,
  {}, windowed.material.paneColors[0]);
  const collapsed = await readPanelChrome(page);
  assert.equal(collapsed.leftInset, fullscreen.leftInset);
  assert(collapsed.aligned);
  assert.equal(collapsed.material.rail, collapsed.material.paneColors[0]);
  await page.click(sidebar);
  await page.waitForSelector('#sidebar [aria-label="Navigation"]', { visible: true });
  await settleTints(windowed.material.paneColors);
  const restored = await setChrome(false, false);
  assert.equal(restored.leftInset, windowed.leftInset);
  assert.deepEqual(restored.cornerRadii, windowed.cornerRadii);
  assert.deepEqual(restored.material, windowed.material);
  await page.click(inspector);
  await page.waitForSelector('#inspector', { hidden: true });
  return { windowed, fullscreen, light };
}

async function dragSeparator(page, selector, delta) {
  const handle = await page.$(selector);
  assert(handle);
  const { x, y, width, height } = await handle.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + delta, y + height / 2);
  await page.mouse.up();
}

async function checkMotion(page, selector, panel, action, settled, closing, handoff = false) {
  await page.evaluate(({ selector, panel }) => {
    const toggle = document.querySelector(selector);
    const start = toggle.getBoundingClientRect();
    const sample = () => {
      const rect = toggle.getBoundingClientRect();
      const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const style = getComputedStyle(toggle);
      const handoff = document.querySelector('.artifact-handoff')?.getBoundingClientRect().x;
      window.panelFrames.push({
        fixed: rect.x === start.x && rect.y === start.y && rect.width === start.width && rect.height === start.height,
        visible: style.visibility === 'visible' && style.opacity === '1' && toggle.contains(target),
        sameControl: document.querySelectorAll(selector).length === 1 && document.querySelector(selector) === toggle,
        width: document.getElementById(panel)?.getBoundingClientRect().width ?? 0,
        handoff: handoff ?? null,
        sliding: Boolean(document.querySelector('[data-flight-' + panel + ']')),
      });
      window.panelFrame = requestAnimationFrame(sample);
    };
    window.panelFrames = [];
    sample();
  }, { selector, panel });
  let frames;
  try {
    await action();
    await settled();
  } finally {
    frames = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      cancelAnimationFrame(window.panelFrame);
      return window.panelFrames;
    });
  }
  const ceiling = Math.max(frames[0].width, frames.at(-1).width);
  assert(frames.some(frame => frame.width > 2 && frame.width < ceiling - 2), 'Captured an intermediate ' + panel + ' width');
  assert(frames.every(frame => frame.fixed && frame.visible && frame.sameControl), JSON.stringify({ panel, frames }));
  const sign = closing ? -1 : 1;
  assert(frames.every((frame, index) => index === 0 || (frame.width - frames[index - 1].width) * sign >= -1),
    JSON.stringify({ panel, widths: frames.map(frame => frame.width) }));
  const lastSliding = frames.findLast(frame => frame.sliding);
  assert(lastSliding && Math.abs(frames.at(-1).width - lastSliding.width) <= Math.max(8, ceiling * 0.03),
    `${panel} stays continuous when the slide hands back to the layout: ${JSON.stringify(frames.map(frame => [frame.width, frame.sliding]))}`);
  if (closing) assert.equal(frames.at(-1).width, 0);
  if (handoff) {
    const travel = frames.filter(frame => frame.sliding && frame.handoff !== null).map(frame => frame.handoff);
    assert(travel.length >= 2 && Math.abs(travel[0] - travel.at(-1)) > 10, 'Artifacts moves while the workbench opens');
    await page.waitForSelector('.artifact-handoff', { hidden: true });
  }
  return frames.length;
}

const closeAndCheckToggle = (page, selector, panel) => checkMotion(page, selector, panel,
  () => page.click(selector), () => page.waitForSelector('#' + panel, { hidden: true }), true);

export async function checkPanelLayout(page, windowWidth, evidenceScreenshot, resizeWindow = false) {
  const [leftDefault, rightDefault] = { 720: [156, 214], 1180: [183, 307], 1680: [200, 320] }[windowWidth];
  const leftMin = 136;
  const rightMin = 180;
  await waitWidth(page, 'sidebar', leftDefault);
  assert.equal(await paneWidth(page, 'inspector'), 0);
  assert.equal(await page.$('#inspector .evidence-studio'), null);
  await page.waitForSelector(shortcut, { visible: true });
  await checkMotion(page, inspector, 'inspector', () => page.click(inspector), () => waitWidth(page, 'inspector', rightDefault), false);
  await waitLane(page, 'Files');
  assert(await page.$(shortcut), 'Artifacts shortcut is visible in Files');
  const chatWidth = await paneWidth(page, 'task');
  assert(chatWidth >= (windowWidth - 48) * 0.34 - 1);
  if (resizeWindow) {
    const original = page.viewport();
    await page.setViewport({ ...original, width: 720, height: 480 });
    await waitWidth(page, 'sidebar', 156);
    await waitWidth(page, 'inspector', 214);
    await page.setViewport(original);
    await waitWidth(page, 'sidebar', leftDefault);
    await waitWidth(page, 'inspector', rightDefault);
  }

  await page.click(shortcut);
  await waitLane(page, 'Artifacts');
  assert.equal(await page.$(shortcut), null);
  await page.click('[aria-label="Right panel pages"] [data-pane-page="files"]');
  await waitLane(page, 'Files');
  assert(await page.$(shortcut));
  if (evidenceScreenshot) await page.screenshot({ path: evidenceScreenshot });

  const leftDivider = '#sidebar + [data-separator]';
  const rightDivider = '#task + [data-separator]';
  await dragSeparator(page, leftDivider, -200);
  await waitWidth(page, 'sidebar', leftMin);
  assert(near(await paneWidth(page, 'inspector'), rightDefault));
  const compactNavigation = await page.evaluate(() => ['.sidebar-header button', '.glass-pill', '[aria-expanded][aria-controls="sidebar-section-recents"]',
    'button:has(svg.lucide-layout-grid)'].every(selector => {
    const control = document.querySelector('#sidebar ' + selector);
    return control && control.getBoundingClientRect().width > 0 && control.scrollWidth <= control.clientWidth + 1;
  }));
  assert(compactNavigation, 'Compact sidebar keeps its navigation controls usable');
  await dragSeparator(page, rightDivider, 320);
  await waitWidth(page, 'inspector', rightMin);
  await dragSeparator(page, rightDivider, -Math.round(windowWidth * 0.48));
  const maxRight = (windowWidth - 48) * 0.66 - leftMin;
  await waitWidth(page, 'inspector', maxRight);
  assert(near(await paneWidth(page, 'task'), (windowWidth - 48) * 0.34));
  assert(near(await paneWidth(page, 'sidebar'), leftMin));
  await dragSeparator(page, rightDivider, Math.ceil(maxRight - rightMin) + 20);
  await waitWidth(page, 'inspector', rightMin);
  await dragSeparator(page, rightDivider, rightMin - rightDefault - 36);
  await waitWidth(page, 'inspector', rightDefault + 36);
  assert(await paneWidth(page, 'task') >= (windowWidth - 48) * 0.34 - 1);
  if (windowWidth > 1000) {
    await dragSeparator(page, leftDivider, 250);
    await waitWidth(page, 'sidebar', 260);
    if (resizeWindow) {
      const original = page.viewport();
      await page.setViewport({ ...original, width: 720, height: 480 });
      await waitWidth(page, 'sidebar', 156);
      await waitWidth(page, 'inspector', (720 - 48) * 0.66 - 156);
      await page.setViewport(original);
      await waitWidth(page, 'sidebar', 260);
      await waitWidth(page, 'inspector', rightDefault + 36);
    }
  }

  // Keep the widened right pane fixed during the left pane's close and reopen.
  const rightWidth = await paneWidth(page, 'inspector');
  const leftClosingFrames = await closeAndCheckToggle(page, sidebar, 'sidebar');
  const afterLeftClose = await paneWidth(page, 'inspector');
  await checkMotion(page, sidebar, 'sidebar', () => page.click(sidebar), () => waitWidth(page, 'sidebar', leftDefault), false);
  const afterLeftOpen = await paneWidth(page, 'inspector');
  assert(near(afterLeftOpen, rightWidth), `The right pane changed from ${rightWidth} to ${afterLeftClose} to ${afterLeftOpen}`);
  const rightClosingFrames = await closeAndCheckToggle(page, inspector, 'inspector');
  assert(await page.$(shortcut), 'Artifacts shortcut is visible with the panel closed');
  await checkMotion(page, inspector, 'inspector', () => page.click(shortcut), () => waitWidth(page, 'inspector', rightDefault), false, true);
  await waitLane(page, 'Artifacts');
  assert.equal(await page.$(shortcut), null);
  await closeAndCheckToggle(page, inspector, 'inspector');
  assert(await page.$(shortcut), 'Artifacts shortcut reappears when Artifacts closes');
  await page.click(inspector);
  await waitWidth(page, 'inspector', rightDefault);
  await page.click('[aria-label="Right panel pages"] [data-pane-page="files"]');
  await waitLane(page, 'Files');
  await page.click('[aria-label="Fill the window with this panel"]');
  assert(near(await paneWidth(page, 'task'), 0), 'The explicit enlarged view still fills chat space');
  await page.click('.workbench-strip .output-entry');
  await waitLane(page, 'Artifacts');
  assert.equal(await page.$('button[title="Open saved artifacts"]'), null);
  await closeAndCheckToggle(page, inspector, 'inspector');
  return { leftDefault, rightDefault, leftMinimum: leftMin, rightMinimum: rightMin,
    maximumRight: Math.round(maxRight), widenedRight: Math.round(rightWidth), chatWidth, leftClosingFrames, rightClosingFrames };
}
