// First visit on this phone or computer: a small note under the logo, with an arrow to it, saying
// the logo explains how the gallery works. It fades away by itself after a moment (or when the
// logo is tapped). Shown once per device, never in admin mode.
import { h } from './dom.js';

const SEEN_KEY = 'shp:welcome-seen';
const DELAY_MS = 400;  // let the page settle first
const SHOW_MS = 2300;  // fade-in (0.3 s) plus 2 s on screen

let note = null;

function dismiss() {
  if (!note) return;
  const el = note;
  note = null;
  el.classList.remove('is-visible'); // fades out (gallery.css)
  setTimeout(() => el.remove(), 500);
  document.querySelector('.topbar .brand')?.classList.remove('brand-pulse');
  window.removeEventListener('resize', place);
}

// Under the logo, the arrow pointing at its middle.
function place() {
  const logo = document.querySelector('.topbar .brand');
  if (!note || !logo) return;
  const r = logo.getBoundingClientRect();
  note.style.top = `${r.bottom + 12}px`;
  note.style.left = `${Math.max(8, r.left - 4)}px`;
  note.style.setProperty('--arrow-x', `${r.left + r.width / 2 - Math.max(8, r.left - 4)}px`);
}

export function showWelcome() {
  let seen = false;
  try { seen = !!localStorage.getItem(SEEN_KEY); } catch { /* treat as not seen */ }
  if (seen || note) return;
  const logo = document.querySelector('.topbar .brand');
  if (!logo) return;

  note = h('div', { class: 'welcome', role: 'status' },
    h('p', { class: 'welcome-title' }, 'Welcome to your gallery!'),
    h('p', {}, 'Tap the logo at any time for a short guide to viewing, downloading and flagging.'));
  document.body.append(note);
  try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* private mode: it just shows again */ }
  setTimeout(() => note?.classList.add('is-visible'), DELAY_MS); // fades in (gallery.css)
  setTimeout(dismiss, DELAY_MS + SHOW_MS);
  logo.classList.add('brand-pulse');
  // Tapping the logo opens the help (main.js) and also means the note has done its job.
  logo.addEventListener('click', dismiss, { once: true });
  window.addEventListener('resize', place);
  place();
}
