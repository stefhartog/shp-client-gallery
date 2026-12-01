// Downloading a selection: separate files, never a zip (they come off the NAS, hence the size
// limit in CONFIG.selectionMaxBytes).
//
// iPhone: the files go into the phone's own share sheet, where "Save Images" (or "Save N Items")
// puts them straight in Photos. That takes two taps: the files must be loaded first, and Safari
// only opens the share sheet right after a tap. Everywhere else (Android, computers) the files
// download one after another; Android's Photos app shows them under Downloads.
import { h, icons, formatBytes, plural } from './dom.js';
import { startDownload, showToast } from './menu.js';
import { platform } from './device.js';

// What the share sheet needs to offer "Save to Photos": the right type on each file.
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif',
  gif: 'image/gif', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
};
const typeOf = (name) => TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

const canShareFiles = () =>
  platform() === 'ios' && typeof navigator.canShare === 'function' && typeof navigator.share === 'function';

/** items: [{ name, downloadHref, size }] in shooting order. */
export function saveFiles(items) {
  if (!items.length) return;
  if (canShareFiles()) shareSheet(items);
  else downloadOneByOne(items);
}

function downloadOneByOne(items) {
  if (items.length > 1) showToast(`Downloading ${plural(items.length, 'file')}`);
  // Spaced out: browsers ask once to allow several downloads, and drop clicks that come too fast.
  items.forEach((item, i) => setTimeout(() => startDownload(item.downloadHref), i * 350));
}

// ---- iPhone: load, then "Save to Photos" ------------------------------------------------------

let sheet = null;
let aborter = null;

function close() {
  aborter?.abort();
  aborter = null;
  sheet?.remove();
  sheet = null;
  document.body.classList.remove('help-open');
}

async function shareSheet(items) {
  close();
  const total = items.reduce((sum, i) => sum + (i.size || 0), 0);
  const heading = h('h2', { id: 'save-title' }, `Preparing ${plural(items.length, 'file')}…`,
    total ? h('span', { class: 'size' }, formatBytes(total)) : null);
  const bar = h('div', { class: 'save-progress' }, h('span'));
  const note = h('p', {}, 'One moment: loading them onto your phone.');
  const cancel = h('button', { type: 'button', class: 'button secondary', onclick: close }, 'Cancel');
  const go = h('button', { type: 'button', class: 'button', disabled: true }, h('span', { html: icons.download }), 'Save to Photos');
  sheet = h('div', {
    class: 'zip-sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'save-title',
    onclick: (e) => { if (e.target === sheet) close(); },
  }, h('div', { class: 'zip-sheet' }, heading, bar, note, h('div', { class: 'zip-buttons' }, cancel, go)));
  document.body.append(sheet);
  document.body.classList.add('help-open');

  aborter = new AbortController();
  const { signal } = aborter;
  const files = [];
  let loaded = 0;
  try {
    for (const item of items) {
      const res = await fetch(item.downloadHref, { signal, credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      files.push(new File([blob], item.name, { type: typeOf(item.name) }));
      loaded += item.size || blob.size;
      bar.firstChild.style.width = `${Math.min(100, (100 * loaded) / (total || 1))}%`;
    }
  } catch (e) {
    if (signal.aborted) return; // cancelled
    close();
    showToast('Couldn’t load them all. Downloading them one by one instead.');
    downloadOneByOne(items);
    return;
  }
  if (!sheet || !navigator.canShare({ files })) {
    close();
    downloadOneByOne(items);
    return;
  }

  heading.replaceChildren(`${plural(items.length, 'file')} ready`, total ? h('span', { class: 'size' }, formatBytes(total)) : null);
  bar.remove();
  note.replaceChildren('Tap Save to Photos, then choose ',
    h('strong', {}, items.some((i) => typeOf(i.name).startsWith('video/')) ? 'Save Items' : 'Save Images'),
    ' (it may say how many).');
  go.disabled = false;
  go.focus({ preventScroll: true });
  go.onclick = async () => {
    try {
      await navigator.share({ files });
      close();
    } catch (e) {
      if (e.name === 'AbortError') return; // she closed the share sheet: leave ours open to try again
      close();
      downloadOneByOne(items);
    }
  };
}
