// A small pop-up menu at the pointer, used for right-click / long-press on photos and videos.
import { h } from './dom.js';

let menu = null;
let onCloseMenu = null;

// chosen: true when the menu closes because an item was picked (onClose can tell "dismissed").
export function closeMenu(chosen = false) {
  menu?.remove();
  menu = null;
  const onClose = onCloseMenu;
  onCloseMenu = null;
  onClose?.(chosen === true); // also called as an event listener (scroll), with an event
}

/**
 * title: shown at the top (the file name).
 * items: [{ label, icon, action, disabled? }]
 * onClose(chosen): optional, called once when the menu goes away.
 */
export function openMenu({ title, items, x, y, onClose = null }) {
  closeMenu();
  if (!items.length) return;
  onCloseMenu = onClose;

  menu = h('div', { class: 'menu', role: 'menu', 'aria-label': title },
    h('div', { class: 'menu-title' }, title),
    items.map(({ label, icon, action, disabled }) =>
      h('button', {
        type: 'button',
        role: 'menuitem',
        disabled: !!disabled,
        onclick: () => { closeMenu(true); action(); },
      }, icon ? h('span', { html: icon }) : null, label)));
  document.body.append(menu);

  // At the pointer, but fully on screen.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(Math.max(8, x), window.innerWidth - width - 8)}px`;
  menu.style.top = `${Math.min(Math.max(8, y), window.innerHeight - height - 8)}px`;
  menu.querySelector('button')?.focus({ preventScroll: true });
}

export const isMenuOpen = () => menu !== null;

// Close on a tap elsewhere, Escape or scroll. Capture phase, so it runs before PhotoSwipe or the
// grid act on the same tap.
document.addEventListener('pointerdown', (e) => {
  if (menu && !menu.contains(e.target)) closeMenu();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu) {
    e.stopPropagation();
    closeMenu();
  }
}, true);
window.addEventListener('scroll', closeMenu, { passive: true });

// Short message just under the top bar ("Flagged 3 for editing"). One at a time.
let toast = null;
let toastTimer = null;
export function showToast(text) {
  if (!toast) {
    toast = h('div', { class: 'toast', role: 'status' });
    document.body.append(toast);
  }
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}

// Starts a download without leaving the page.
export function startDownload(href) {
  const a = h('a', { href, download: true, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
}
