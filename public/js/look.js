// Which look a link has: 'gallery' (clients), 'portfolio' or 'site'. They differ in logo size and page
// width, and it's only known once FileBrowser has answered. So it's remembered on the device, and the
// small script in index.html applies it before anything is drawn: a refresh then doesn't jump.
// Without a remembered look (first visit) the page stays dark until it's known (look-unknown).
const key = (hash) => `shp-look-${hash}`; // also in index.html

export function setLook(hash, look) {
  document.body.classList.toggle('is-portfolio', look !== 'gallery');
  document.body.classList.toggle('is-site', look === 'site');
  showPage();
  try { localStorage.setItem(key(hash), look); } catch { /* private mode: as on a first visit */ }
}

/** Shows the page even if its look isn't known (messages, the password screen). */
export function showPage() {
  document.body.classList.remove('look-unknown');
}
