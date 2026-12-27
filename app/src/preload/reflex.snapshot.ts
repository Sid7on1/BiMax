import { SHADOW_NAV, SHADOW_PAGES } from '../shared/reflex.shadow';
import type { ReflexFrame } from '../main/reflex.observation';

/** Isolated preload reads only explicitly tagged navigation buttons in our foreground dialog. */
export function settingsSnapshot(): ReflexFrame | undefined {
  if (!document.hasFocus() || document.visibilityState !== 'visible') return;
  const dialogs = document.querySelectorAll('[role="dialog"],[role="alertdialog"]');
  const shell = dialogs[0]?.matches('.settings-shell') ? dialogs[0] : dialogs[0]?.querySelector('.settings-shell');
  if (dialogs.length !== 1 || !shell?.matches('.settings-shell') || shell.closest('[inert],[aria-hidden="true"]')) return;
  const controls: ReflexFrame['controls'] = [];
  const viewport = shell.getBoundingClientRect();
  const capturedAt = Date.now();
  for (const button of shell.querySelectorAll<HTMLButtonElement>('button[data-reflex-nav]')) {
    const section = button.classList.contains('settings-nav-item') ? 'Section' : 'Page';
    const label = button.dataset.reflexNav!;
    if (!(section === 'Section' ? SHADOW_NAV : SHADOW_PAGES).includes(label) ||
        button.disabled || button.closest('[aria-disabled="true"],[aria-hidden="true"],[inert]') ||
        !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const b = button.getBoundingClientRect();
    if (b.width < 8 || b.height < 8 || b.left < viewport.left || b.top < viewport.top ||
        b.bottom > viewport.bottom || b.right > viewport.right) continue;
    if (![[.5,.5],[.12,.5],[.88,.5],[.5,.15],[.5,.85]].every(([x,y]) =>
      button.contains(document.elementFromPoint(b.left + x*b.width, b.top + y*b.height)))) continue;
    controls.push({ label, role: 'AXButton', section, layer: 'dialog', enabled: true, visible: true, origin: 'ax',
      box: [(b.left-viewport.left)/viewport.width,(b.top-viewport.top)/viewport.height,
        (b.right-viewport.left)/viewport.width,(b.bottom-viewport.top)/viewport.height] });
  }
  if (controls.length < 2) return;
  return { capturedAt, revision: capturedAt, scope: 'dialog', controls };
}
