// "How this gallery works": a help panel that opens from the logo.
//
// The pictures are built from the gallery's own buttons (same CSS classes), so they always look
// like the real thing, plus a few simple gesture icons. The download section is left out on
// shares where downloads are switched off.
import { CONFIG } from './config.js';
import { h, icons, formatBytes } from './dom.js';
import { isTouchDevice, platform, zipSteps } from './device.js';

let context = { canDownload: true, inShare: false };

/** Called by the folder view so the help matches the share on screen. */
export function setHelpContext(next) {
  context = { ...context, ...next };
}

// ---- Small pictures ------------------------------------------------------------------------

// Gesture icons: a finger dot with what it does.
const gesture = {
  tap: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="24" cy="24" r="6" fill="currentColor" stroke="none"/><circle cx="24" cy="24" r="13" opacity=".45"/><circle cx="24" cy="24" r="20" opacity=".2"/></svg>',
  swipe: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="31" cy="24" r="6" fill="currentColor" stroke="none"/><path d="M22 24H6m5-5-5 5 5 5" /></svg>',
  pinch: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="17" cy="31" r="5" fill="currentColor" stroke="none"/><circle cx="31" cy="17" r="5" fill="currentColor" stroke="none"/><path d="M11 37l-5 5m0-6v6h6M37 11l5-5m-6 0h6v6"/></svg>',
  hold: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="24" cy="24" r="6" fill="currentColor" stroke="none"/><path d="M24 7a17 17 0 1 1-17 17" opacity=".6"/><path d="M24 7a17 17 0 0 0-12 5" stroke-dasharray="2 4" opacity=".35"/></svg>',
  swipeDown: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="15" r="6" fill="currentColor" stroke="none"/><path d="M24 24v16m-5-5 5 5 5-5"/></svg>',
};

const pic = (...children) => h('div', { class: 'help-pic', 'aria-hidden': 'true' }, ...children);
const gest = (name, label) => h('div', { class: 'help-gesture' }, h('span', { html: gesture[name] }), h('span', {}, label));

// Look-alikes of the real buttons (same classes as in the gallery and the viewer).
const btnSelect = () => h('span', { class: 'button secondary' }, 'Select');
const btnDownloadAll = () => h('span', { class: 'button' }, h('span', { html: icons.download }), 'Download zip');
const btnDownload = () => h('span', { class: 'button' }, h('span', { html: icons.download }), 'Download');
const btnFlagText = () => h('span', { class: 'button secondary' }, h('span', { html: icons.flag }), 'Flag');
const round = (icon, extra = '') => h('span', { class: `icon-button ${extra}`, html: icon });

function viewerBar() {
  return h('div', { class: 'help-viewerbar' },
    h('span', { class: 'help-muted' }, '3 / 24 · SHP04752.JPG'),
    h('span', { class: 'help-row' },
      round(icons.close),
      round(icons.flag),
      context.canDownload ? round(icons.download, 'help-light') : null));
}

function selectingBar() {
  return h('div', { class: 'help-row' },
    round(icons.close),
    h('span', { class: 'help-muted' }, '3 selected'),
    btnFlagText(),
    context.canDownload ? btnDownload() : null);
}

function tilesPic() {
  // Three mini tiles: one selected, one flagged, one plain.
  const tile = (cls, inner) => h('span', { class: `help-tile ${cls}` }, inner);
  return h('div', { class: 'help-row' },
    tile('', null),
    tile('is-flagged', h('span', { class: 'flag-mini', html: icons.flagFilled })),
    tile('is-selected', h('span', { class: 'check-mini', html: icons.check })));
}

// What to do with a zip: this phone's steps, or a computer's.
function zipHelp() {
  if (!isTouchDevice()) {
    return [h('h3', {}, 'Unpacking a zip file'),
      steps('On a computer, double-click the zip file (in your Downloads folder) to unpack it.',
        'On iPhone: open it in the Files app and tap it. On Android: open it in the Files app and choose Extract.')];
  }
  const { title, steps: list } = zipSteps();
  return [h('h3', {}, title.replace(/:$/, '')), h('ol', { class: 'help-steps' }, list.map((t) => h('li', {}, t)))];
}

// ---- The panel -------------------------------------------------------------------------------

function section(title, intro, ...rest) {
  // id "downloading" etc., so openHelp('downloading') can jump straight to it.
  return h('section', { class: 'help-section', id: `help-${title.split(' ')[0].toLowerCase()}` },
    h('h2', {}, title),
    intro ? h('p', {}, intro) : null,
    ...rest);
}

const steps = (...items) => h('ul', { class: 'help-steps' }, items.filter(Boolean).map((t) => h('li', {}, t)));

function content() {
  const who = CONFIG.photographerName;
  return [
    section('Browsing', null,
      pic(gest('tap', 'Tap')),
      steps(
        'Tap an album to open it. Use your phone’s back button or gesture (or the browser’s back button) to go back.',
        'Tap any photo or video to see it full screen.')),

    section('Viewing photos', null,
      pic(gest('swipe', 'Swipe'), gest('pinch', 'Pinch'), gest('swipeDown', 'Swipe down')),
      steps(
        'Swipe left or right for the next or previous photo. On a computer: the arrow keys.',
        'Pinch or double-tap to zoom in.',
        'Swipe down, tap ✕ or use your phone’s back button to close.',
        'Videos play right there; tap to pause.'),
      pic(viewerBar()),
      h('p', { class: 'help-caption' }, 'At the top: the photo number and file name, then close, flag'
        + (context.canDownload ? ' and download.' : '.'))),

    context.canDownload && section('Downloading', 'Downloads are the full-resolution originals.',
      h('h3', {}, 'One photo'),
      steps('Open it and tap the download button at the top right.',
        'Or press and hold it in the overview, then tap Download at the top. On a computer: right-click it and choose Download original.'),
      h('h3', {}, 'Several photos'),
      pic(btnSelect()),
      steps('Tap Select at the top, tap the photos you want, then tap Download (it shows how many).',
        'Quicker for a whole run: press and hold a photo, then drag up or down without letting go. Then tap Download.',
        `Up to ${formatBytes(CONFIG.selectionMaxBytes)} at a time: the counter at the top shows how much you’ve picked.`,
        platform() === 'ios'
          ? 'Your iPhone loads them, then tap Save to Photos and choose Save Images: they go straight into Photos.'
          : 'They download as separate photos, no zip file.'),
      h('h3', {}, 'Everything'),
      pic(btnDownloadAll()),
      steps('Download zip gives you everything in this album as one zip file: a package with all the photos.',
        'In a gallery with several albums the button says Download zips: you choose which album to download. Or press and hold an album (right-click on a computer) and tap Download … as zip.',
        'Large downloads (videos especially) are best on a computer with Wi-Fi.'),
      zipHelp(),
      platform() !== 'android' && h('p', { class: 'help-tip' },
        h('strong', {}, 'On iPhone: '),
        `photos and selections go straight into Photos: tap Save to Photos, then Save Image(s). Zip files and big videos (over ${formatBytes(CONFIG.selectionMaxBytes)}) go to the Files app (Downloads); open a video there, tap Share and choose Save Video.`)),

    section('Flagging photos for editing',
      `Let ${who} know exactly which photos you’d like edited, without screenshots.`,
      pic(round(icons.flag), round(icons.flagFilled, 'help-flagged')),
      steps(
        'In the full-screen view, tap the flag (or press F on a computer). Tap it again to unflag.',
        'Several at once: tap Select, tap the photos, then tap Flag. Or press and hold a photo, drag over the others, then tap Flag.'),
      pic(selectingBar()),
      pic(tilesPic()),
      steps(
        'Flagged photos get a small grey flag in the overview.',
        `Under the album title, tap “flagged” to see only your flagged photos. When you’re happy, tap Send to ${who}: your phone’s share menu opens with the list of file names (on a computer the list is copied, ready to paste into an email).`,
        'Your flags are kept on this phone or computer only.')),

    section('Press and hold', 'Press and hold a photo in the overview: it gets selected, and Flag and Download appear at the top.',
      pic(selectingBar()),
      steps('Keep holding and drag up or down to select a whole run of photos.',
        'Tap photos to add or remove them, then tap Flag or Download.',
        'Tap ✕ at the top to stop selecting.',
        'On a computer: right-click a photo for a quick menu. While selecting, Shift-click selects everything between two photos.')),
  ].filter(Boolean);
}

let panel = null;
let lastFocus = null;
let closedByHistory = false;

function onKey(e) {
  if (e.key === 'Escape') closeHelp();
}

function onPopState() {
  closedByHistory = true;
  closeHelp();
}

/** sectionId: optional, e.g. 'downloading', to open the help at that section. */
export function openHelp(sectionId) {
  if (panel) return;
  lastFocus = document.activeElement;
  const closeBtn = h('button', { type: 'button', class: 'icon-button help-close', 'aria-label': 'Close help', html: icons.close, onclick: () => closeHelp() });
  panel = h('div', {
    class: 'help',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'help-title',
    // A click on the dimmed backdrop (outside the sheet, on a computer) closes it.
    onclick: (e) => { if (e.target === panel) closeHelp(); },
  },
  h('div', { class: 'help-sheet' },
    h('header', { class: 'help-head' },
      h('span', { class: 'brand', 'aria-hidden': 'true' }),
      h('h1', { id: 'help-title' }, 'How this gallery works'),
      closeBtn),
    h('div', { class: 'help-body' }, content(),
      h('p', { class: 'help-foot' }, `Questions? Just ask ${CONFIG.photographerName}.`))));
  document.body.append(panel);
  document.body.classList.add('help-open'); // stops the gallery behind it from scrolling
  document.addEventListener('keydown', onKey);
  // The phone's back button closes the help, not the gallery.
  closedByHistory = false;
  history.pushState({ help: true }, '');
  window.addEventListener('popstate', onPopState);
  closeBtn.focus({ preventScroll: true });
  if (typeof sectionId === 'string') panel.querySelector(`#help-${sectionId}`)?.scrollIntoView();
}

export function closeHelp() {
  if (!panel) return;
  panel.remove();
  panel = null;
  document.body.classList.remove('help-open');
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('popstate', onPopState);
  if (!closedByHistory && history.state?.help) history.back();
  lastFocus?.focus?.({ preventScroll: true });
}
