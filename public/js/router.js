// Gallery URLs look like  /gallery/<shareHash>/<sub>/<folder>
// and map to FileBrowser paths like  "/"  or  "/sub/folder/".
import { BASE_PATH } from './config.js';

export function parseLocation() {
  const rest = location.pathname.startsWith(BASE_PATH)
    ? location.pathname.slice(BASE_PATH.length)
    : '';
  const [hash = '', ...folders] = rest.split('/').filter(Boolean).map(decodeURIComponent);
  const path = folders.length ? `/${folders.join('/')}/` : '/';
  return { hash, path };
}

export function folderHref(hash, path) {
  const folders = path.split('/').filter(Boolean).map(encodeURIComponent);
  return BASE_PATH + [encodeURIComponent(hash), ...folders].join('/');
}

export function parentPath(path) {
  const parts = path.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join('/')}/` : '/';
}

export function navigate(href) {
  // Remember where the page was scrolled, so Back can return there (main.js).
  history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
  history.pushState({}, '', href);
  window.dispatchEvent(new Event('gallery:navigate'));
}
