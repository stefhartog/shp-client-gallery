// Entry point: read the URL, load the share, pick the right screen.
import { getShareInfo, getListing, getOrder, getPassword, setPassword, clearPassword, isAdmin, isPortfolio, markPrivate, loadDelivery, adminLogin } from './api.js';
import { CONFIG, IS_WEBSITE } from './config.js';
import { parseLocation, folderHref, navigate } from './router.js';
import { showLoading, showFolder, showPassword, showMessage, showAdminLogin } from './views.js';
import { openHelp } from './help.js';
import { showWelcome } from './welcome.js';
import { loadSite } from './site.js';
import { setLook, showPage } from './look.js';

const shareInfoCache = new Map(); // hash → share info (it doesn't change while browsing)
const rootNames = new Map();      // hash → name of the share's top folder
let rendered = { hash: null, path: null };
let renderId = 0;                 // ignores answers to requests the user has already moved on from

// Back/forward should return to where the folder was scrolled; the gallery does that itself
// (the browser can't: the page is drawn after the folder has loaded).
history.scrollRestoration = 'manual';

// Scroll to y once the page is tall enough. Photo rows are added as their previews load, so a
// deep position may only exist after a moment. Gives up after a few seconds, or as soon as the
// visitor scrolls themselves.
function restoreScroll(y) {
  if (!y) { window.scrollTo(0, 0); return; }
  const until = Date.now() + 4000;
  let userScrolled = false;
  const stop = () => { userScrolled = true; };
  window.addEventListener('wheel', stop, { once: true, passive: true });
  window.addEventListener('touchstart', stop, { once: true, passive: true });
  const attempt = () => {
    if (userScrolled) return;
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 2 && Date.now() < until) requestAnimationFrame(attempt);
  };
  attempt();
}

async function render({ restore = false } = {}) {
  const { hash, path } = parseLocation();
  const id = ++renderId;
  const stale = () => id !== renderId;

  if (!hash) {
    showPage();
    showMessage({
      title: 'No gallery selected',
      text: 'Please open the full link you received. It looks like files.stefhartog.com/gallery/…',
    });
    rendered = { hash, path };
    return;
  }

  // Only show the skeleton when changing folder, not on a password retry.
  if (rendered.hash !== hash || rendered.path !== path) showLoading();

  // Fast delivery manifest (R2), fetched alongside; it gives up after a moment on its own.
  const delivery = loadDelivery(hash);
  delivery.catch(() => {}); // the website's can fail; whatever went wrong then shows up below

  try {
    // Admin mode has no share: Stef can always download, and there's no password.
    if (isAdmin(hash)) shareInfoCache.set(hash, { disableDownload: false, hasPassword: false });
    if (!shareInfoCache.has(hash)) shareInfoCache.set(hash, await getShareInfo(hash));
    const info = shareInfoCache.get(hash);
    setUpLogo(isPortfolio(info));
    if (info.hasPassword) markPrivate(hash); // its previews must stay out of Cloudflare's cache
    if (stale()) return;
    if (!isPortfolio(info)) setLook(hash, 'gallery'); // a portfolio may be a website: known below

    // Password shares: just try. A client who already unlocked it (FileBrowser's cookie) gets in
    // straight away; otherwise the 401 brings up the password screen (see handleError).
    // The folder's own order, if it has one, comes along at the same time.
    const [listing, order] = await Promise.all([getListing(hash, path), getOrder(hash, path)]);
    if (stale()) return;
    if (path === '/') rootNames.set(hash, isAdmin(hash) ? CONFIG.adminRootName : listing.name);
    if (isAdmin(hash) && path === '/') listing.name = CONFIG.adminRootName;

    // A portfolio with a page.md at the top is a website: its texts and cards.
    const site = isPortfolio(info) ? await loadSite(hash, path, listing, order) : null;
    if (stale()) return;

    await delivery; // previews come from R2 if this share is published
    if (stale()) return;

    if (isPortfolio(info)) setLook(hash, site ? 'site' : 'portfolio');
    showFolder({ hash, path, listing, info, order, site, rootName: rootNames.get(hash) });
    rendered = { hash, path };
    if (!isAdmin(hash) && !isPortfolio(info)) showWelcome(); // first visit on this device only
    restoreScroll(restore ? history.state?.scrollY : 0);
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
  showPage();
  if (isAdmin(hash) && (err.status === 401 || err.status === 403)) {
    // Admin mode runs on Stef's FileBrowser login: log in right here, then show the same page.
    showAdminLogin({
      onSubmit: async (password) => {
        try {
          await adminLogin(password);
        } catch (e) {
          throw e.status === 401 || e.status === 403 ? 'That password didn’t work. Please try again.'
            : e.status === 0 ? 'No connection. Please try again.'
              : `FileBrowser said: ${e.message}`;
        }
        render();
      },
    });
  } else if (err.status === 401) {
    // The share needs a password and the one we have is missing or wrong (both look the same).
    const hadPassword = !!getPassword(hash);
    clearPassword(hash);
    showPassword({ wrong: hadPassword, onSubmit: (pw) => unlock(hash, pw) });
  } else if (err.status === 404 && IS_WEBSITE) {
    // An old link to a trip that's over, or a typo.
    showMessage({
      title: 'This page isn’t here anymore',
      text: 'It may have moved, or the trip it was about is over.',
      link: { href: folderHref(hash, '/'), label: 'Go to the home page' },
    });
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
  } else if (err.status >= 502) {
    // The gallery is up but FileBrowser isn't. Same words as the page Cloudflare shows when the
    // whole server is down (deploy/offline-worker.js), and it keeps trying too.
    showMessage({
      title: 'We’ll be right back',
      text: 'The photos are safe, they’re just offline for a moment. This page opens by itself as soon as they’re back.',
      retry: () => render(),
    });
    const id = renderId;
    setTimeout(() => { if (id === renderId) render(); }, 30_000);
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
  if (hash !== rendered.hash || path !== rendered.path) render({ restore: true });
});
window.addEventListener('gallery:navigate', () => render());

// Soft save protection: no right-click menu on photos. A nudge towards the download button, which
// gives the client the original instead of a preview. Not real protection.
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.tile, .album, .pswp')) e.preventDefault();
});

// The browser's own dragging of photos and links, which on an iPhone takes over when a finger stays
// down: the hold and drag that selects photos (grid.js) would stop.
document.addEventListener('dragstart', (e) => {
  const el = e.target.nodeType === Node.ELEMENT_NODE ? e.target : e.target.parentElement;
  if (el?.closest('.tile, .album, .pswp')) e.preventDefault();
});

// iPhone Safari can still pinch-zoom a page despite touch-action; its own gesture events stop it.
// The lightbox is left alone: PhotoSwipe does its own zooming there.
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, (e) => {
    if (!e.target.closest?.('.pswp')) e.preventDefault();
  }, { passive: false });
}

// The logo opens "How this gallery works". On a portfolio it's the site's home button instead.
const logo = document.querySelector('.topbar .brand');
let logoGoesHome = false;
function setUpLogo(portfolio) {
  logoGoesHome = portfolio;
  if (!portfolio) return;
  logo.title = 'Home';
  logo.setAttribute('aria-label', 'Home');
}
logo.addEventListener('click', () => {
  if (!logoGoesHome) { openHelp(); return; }
  const { hash, path } = parseLocation();
  if (path === '/') window.scrollTo({ top: 0, behavior: 'smooth' });
  else navigate(folderHref(hash, '/'));
});

render();
