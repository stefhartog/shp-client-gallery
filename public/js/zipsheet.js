// Zip downloads on phones: a short sheet that explains what a zip is and what to do after
// downloading, with this phone's own steps. Most support questions come after the download
// ("where is it?"), so the steps stay on screen once the download has started.
// On a computer there's no sheet: zips are familiar there, and the download just starts.
import { h, icons, formatBytes } from './dom.js';
import { startDownload } from './menu.js';
import { openHelp } from './help.js';
import { isTouchDevice, zipSteps } from './device.js';

const BIG = 1024 ** 3;               // from 1 GB, the sheet always shows, with a size warning
const SKIP_KEY = 'shp:zip-sheet-off'; // "Don't show this again", per phone

let sheet = null;

function close() {
  sheet?.remove();
  sheet = null;
  document.body.classList.remove('help-open');
  document.removeEventListener('keydown', onKey, true);
}

function onKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
}

/**
 * Download a zip; on phones through the sheet.
 * href: the zip's URL. size: bytes (or 0 if unknown). title: e.g. "Download zip".
 * what: "all photos of this album" / "the 12 photos you selected". tip: show "only want a few?".
 */
export function downloadZip({ href, size = 0, title = 'Download zip', what = 'everything in this album', tip = true }) {
  const big = size >= BIG;
  if (!isTouchDevice() || (!big && localStorage.getItem(SKIP_KEY))) {
    startDownload(href);
    return;
  }
  close();
  const { title: stepsTitle, steps } = zipSteps();
  const stepList = h('ol', { class: 'zip-steps' }, steps.map((t) => h('li', {}, t)));
  const stepsHead = h('h3', {}, stepsTitle);
  const intro = h('p', {}, `You’ll get one zip file: a package with ${what}.`);
  const warning = big
    ? h('p', { class: 'zip-warning' },
      h('strong', {}, `This is ${formatBytes(size)}. `),
      `That’s best on a computer with Wi-Fi. Your phone needs about ${formatBytes(size * 2)} of free space to download and unpack it. `,
      'Or open a photo or video and download it on its own.')
    : null;
  const tipEl = tip ? h('p', { class: 'zip-tip' }, 'Only want a few photos? Tap Select in the gallery instead.') : null;
  const skip = h('input', { type: 'checkbox' });
  const skipRow = big ? null : h('label', { class: 'zip-skip' }, skip, 'Don’t show this again');
  const moreHelp = h('button', { type: 'button', class: 'link-button', onclick: () => { close(); openHelp('downloading'); } }, 'More help');
  const cancel = h('button', { type: 'button', class: 'button secondary', onclick: close }, 'Cancel');
  const go = h('button', { type: 'button', class: 'button' }, h('span', { html: icons.download }), 'Download');
  const buttons = h('div', { class: 'zip-buttons' }, moreHelp, cancel, go);
  const heading = h('h2', { id: 'zip-title' }, title, size ? h('span', { class: 'size' }, formatBytes(size)) : null);

  go.addEventListener('click', () => {
    if (skip.checked) localStorage.setItem(SKIP_KEY, '1');
    startDownload(href);
    // Keep the steps on screen: this is when they're needed.
    heading.replaceChildren('Downloading…');
    intro.replaceChildren('Keep this screen open until the download has finished. Then:');
    warning?.remove();
    tipEl?.remove();
    skipRow?.remove();
    stepsHead.remove();
    cancel.remove();
    go.replaceChildren('Done');
    go.onclick = close;
  }, { once: true });

  sheet = h('div', {
    class: 'zip-sheet-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zip-title',
    onclick: (e) => { if (e.target === sheet) close(); },
  },
  h('div', { class: 'zip-sheet' }, heading, intro, warning, stepsHead, stepList, tipEl, skipRow, buttons));
  document.body.append(sheet);
  document.body.classList.add('help-open'); // no scrolling behind it
  document.addEventListener('keydown', onKey, true);
  go.focus({ preventScroll: true });
}
