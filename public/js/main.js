// Entry point: read the URL, load the share, pick the right screen.
import { getShareInfo, getListing, getPassword, setPassword, clearPassword, isAdmin } from './api.js';
import { CONFIG } from './config.js';
import { parseLocation } from './router.js';
import { showLoading, showFolder, showPassword, showMessage } from './views.js';
import { openHelp } from './help.js';

const shareInfoCache = new Map(); // hash → share info (it doesn't change while browsing)
const rootNames = new Map();      // hash → name of the share's top folder
let rendered = { hash: null, path: null };
let renderId = 0;                 // ignores answers to requests the user has already moved on from

async function render() {
  const { hash, path } = parseLocation();
  const id = ++renderId;
  const stale = () => id !== renderId;

  if (!hash) {
    showMessage({
      title: 'No gallery selected',
      text: 'Please open the full link you received. It looks like files.stefhartog.com/gallery/…',
    });
    rendered = { hash, path };
    return;
  }

  // Only show the skeleton when changing folder, not on a password retry.
  if (rendered.hash !== hash || rendered.path !== path) showLoading();

  try {
    // Admin mode has no share: Stef can always download, and there's no password.
    if (isAdmin(hash)) shareInfoCache.set(hash, { disableDownload: false, hasPassword: false });
    if (!shareInfoCache.has(hash)) shareInfoCache.set(hash, await getShareInfo(hash));
    const info = shareInfoCache.get(hash);
    if (stale()) return;

    // Password shares: just try. A client who already unlocked it (FileBrowser's cookie) gets in
    // straight away; otherwise the 401 brings up the password screen (see handleError).
    const listing = await getListing(hash, path);
    if (stale()) return;
    if (path === '/') rootNames.set(hash, isAdmin(hash) ? CONFIG.adminRootName : listing.name);
    if (isAdmin(hash) && path === '/') listing.name = CONFIG.adminRootName;

    showFolder({ hash, path, listing, info, rootName: rootNames.get(hash) });
    rendered = { hash, path };
    window.scrollTo(0, 0);
  } catch (err) {
    if (stale()) return;
    rendered = { hash, path };
    handleError(err, hash, path);
  }
}

function unlock(hash, password) {
  setPassword(hash, password);
  render(); // a wrong password comes back as a 401, and handleError says so
}

function handleError(err, hash, path) {
  if (isAdmin(hash) && (err.status === 401 || err.status === 403)) {
    // Admin mode runs on Stef's FileBrowser login; log in there and come back.
    showMessage({
      title: 'Log in to FileBrowser',
      text: 'Admin mode uses your FileBrowser login. Log in there in this browser, then come back to this page.',
      link: { href: '/login', label: 'Open FileBrowser' },
      retry: () => render(),
    });
  } else if (err.status === 401) {
    // The share needs a password and the one we have is missing or wrong (both look the same).
    const hadPassword = !!getPassword(hash);
    clearPassword(hash);
    showPassword({ wrong: hadPassword, onSubmit: (pw) => unlock(hash, pw) });
  } else if (err.status === 404 && (path === '/' || !shareInfoCache.has(hash))) {
    // FileBrowser answers the same for an expired share and a link that never existed.
    showMessage({
      title: 'This link has expired',
      text: 'This gallery is no longer available, or the link isn’t quite right. Please contact Stef for a new link.',
    });
  } else if (err.status === 404) {
    showMessage({ title: 'Folder not found', text: 'This folder may have been moved or renamed.' });
  } else if (err.status === 403) {
    showMessage({ title: 'No access', text: 'This gallery can’t be opened right now. Please contact Stef.' });
  } else {
    showMessage({
      title: 'Something went wrong',
      text: err.status === 0
        ? 'The connection seems to have dropped. Check your signal and try again.'
        : 'The gallery could not be loaded. Please try again in a moment.',
      retry: () => render(),
    });
  }
}

// Back/forward buttons. The lightbox adds its own history entry with the same URL; leaving it
// must not reload the folder, so only re-render when the location actually changed.
window.addEventListener('popstate', () => {
  const { hash, path } = parseLocation();
  if (hash !== rendered.hash || path !== rendered.path) render();
});
window.addEventListener('gallery:navigate', () => render());

// Soft save protection: no right-click menu on photos. A nudge towards the download button, which
// gives the client the original instead of a preview. Not real protection.
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.tile, .album, .pswp')) e.preventDefault();
});

// The logo opens "How this gallery works".
document.querySelector('.topbar .brand')?.addEventListener('click', openHelp);

render();
