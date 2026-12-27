// The website: a portfolio (view-only share) whose top folder has a page.md. Its subfolders become
// cards on the landing page; a page.md in a subfolder gives that page its text. See docs/WEBSITE.md.
// A portfolio without page.md at the top stays a plain portfolio: none of this is used.
// On its own address the website runs on Cloudflare; that difference is all in api.js and router.js.
import { h, icons } from './dom.js';
import { getListing, getPage, getOrder } from './api.js';
import { parsePage, renderText } from './page.js';
import { sortByName } from './order.js';
import { applyOrder } from './arrange.js';
import { splitFolderName } from './names.js';
import { folderHref, navigate } from './router.js';

const FILE = 'page.md';
const homes = new Map(); // hash -> promise of the landing page's text
const menus = new Map(); // hash -> promise of the menu: [{ title, path }]

async function readPage(hash, folderPath) {
  const text = await getPage(hash, folderPath);
  return text === null ? null : parsePage(text);
}

const hasPage = (listing) => (listing.files || []).some((f) => f.name.toLowerCase() === FILE);
const hasContent = (listing) => (listing.folders || []).some((f) => !f.hidden)
  || (listing.files || []).some((f) => !f.hidden && /^(image|video)\//.test(f.type || ''));

// The subfolders' texts: Map of name -> { page, empty }.
async function readCards(hash, path, listing) {
  const cards = new Map();
  await Promise.all((listing.folders || []).filter((f) => !f.hidden).map(async (f) => {
    try {
      const sub = await getListing(hash, `${path}${f.name}/`);
      cards.set(f.name, {
        page: hasPage(sub) ? await readPage(hash, `${path}${f.name}/`) : null,
        empty: !hasContent(sub),
      });
    } catch { /* drawn as an ordinary album */ }
  }));
  return cards;
}

/**
 * The subfolders by kind of card, in the order they're shown: { wide, albums, texts }. Wide cards are
 * trips (a "When" line) and other pages with photos or subfolders, such as the portfolio. A card whose
 * "Until" date has passed, or that says "Hidden: yes", is left out. folders: by name, or as Stef
 * arranged them (arranged true); wide cards he didn't arrange go by date, the nearest trip first and
 * pages without a date last.
 */
export function sortCards(folders, cards, arranged) {
  const pageOf = (f) => cards.get(f.name)?.page;
  const shown = folders.filter((f) => !pageOf(f)?.isOver && !pageOf(f)?.isHidden);
  const isWide = (f) => !!pageOf(f)?.isTrip || (!!pageOf(f) && !cards.get(f.name).empty);
  const isText = (f) => !isWide(f) && !!pageOf(f);
  const day = (f) => Number(pageOf(f).until || 8.64e15); // no date: last
  const wide = shown.filter(isWide);
  return {
    wide: arranged ? wide : wide.sort((a, b) => day(a) - day(b)),
    albums: shown.filter((f) => !isWide(f) && !isText(f)),
    texts: shown.filter(isText),
  };
}

// The menu: the same pages as the cards on the landing page, in the same order.
function menuOf(listing, cards, order) {
  const folders = applyOrder((listing.folders || []).filter((f) => !f.hidden).sort(sortByName), order?.albums);
  const { wide, albums, texts } = sortCards(folders, cards, !!order?.albums?.length);
  return [...wide, ...albums, ...texts].map((f) => ({
    title: cards.get(f.name)?.page?.title || splitFolderName(f.name).title, path: `/${f.name}/`,
  }));
}

async function readMenu(hash) {
  const [listing, order] = await Promise.all([getListing(hash, '/'), getOrder(hash, '/')]);
  return menuOf(listing, await readCards(hash, '/', listing), order);
}

/**
 * What the website needs to draw this folder, or null when the portfolio isn't a website:
 * { home: the landing page's text, page: this folder's (or null), cards: Map of subfolder name ->
 *   { page, empty }, menu: promise of [{ title, path }] }.
 */
export async function loadSite(hash, path, listing, order) {
  const isHome = path === '/';
  if (isHome || !homes.has(hash)) homes.set(hash, readPage(hash, '/'));
  const home = await homes.get(hash);
  if (!home) {
    homes.delete(hash); // maybe just a bad connection: look again next time
    return null;
  }
  const [cards, page] = await Promise.all([
    readCards(hash, path, listing),
    isHome ? home : hasPage(listing) ? readPage(hash, path) : null,
  ]);
  if (isHome) menus.set(hash, Promise.resolve(menuOf(listing, cards, order)));
  else if (!menus.has(hash)) {
    // Opened on an inner page: the menu is read on the side, the page doesn't wait for it.
    menus.set(hash, readMenu(hash).catch(() => { menus.delete(hash); return []; }));
  }
  return { home, page, cards, menu: menus.get(hash) };
}

// ---- The menu in the top bar ------------------------------------------------------------------

let closeSiteMenu = () => {};

/** Puts the menu button in the top bar, for the page at path. */
export function showSiteMenu({ hash, path, menu }) {
  closeSiteMenu();
  document.querySelector('.site-menu')?.remove();
  const list = h('nav', { class: 'site-menu-list', id: 'site-menu', 'aria-label': 'Pages', hidden: true });
  const button = h('button', {
    type: 'button', class: 'site-menu-button', 'aria-label': 'Menu', 'aria-expanded': 'false', 'aria-controls': 'site-menu',
  }, h('span', { class: 'icon-off', html: icons.menu }), h('span', { class: 'icon-on', html: icons.close }));
  const root = h('div', { class: 'site-menu' }, button, list);

  const onPointer = (e) => { if (!root.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { close(); button.focus(); } };
  function close() {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onPointer);
    document.removeEventListener('keydown', onKey);
  }
  closeSiteMenu = close;

  const link = (title, to) => {
    const href = folderHref(hash, to);
    const here = to === '/' ? path === '/' : path.startsWith(to);
    return h('a', {
      href, 'aria-current': here ? 'page' : null,
      onclick: (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // allow "open in new tab"
        e.preventDefault();
        close();
        if (to === path) window.scrollTo({ top: 0, behavior: 'smooth' });
        else navigate(href);
      },
    }, title);
  };
  button.addEventListener('click', async () => {
    if (!list.hidden) { close(); return; }
    list.replaceChildren(link('Home', '/'));
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    list.append(...(await menu).map((entry) => link(entry.title, entry.path)));
  });
  document.querySelector('.topbar').append(root);
}

// "stefhartog" or a full address -> the address; null for anything else.
function profile(site, value) {
  if (!value) return null;
  if (/^https:\/\//.test(value)) return value;
  return /^@?[\w.-]+$/.test(value) ? `https://www.${site}.com/${value.replace(/^@/, '')}` : null;
}

const outside = (href, cls, icon, label) =>
  h('a', { class: cls, href, target: '_blank', rel: 'noopener' }, h('span', { html: icon }), label);

// A wide card, with its cover: a trip (with its dates) or another page with photos, such as the portfolio.
// cover(): makes the picture.
export const wideCard = ({ link, cover, title, page }) => link({ class: 'trip-card' }, cover(),
  h('span', { class: 'trip-text' },
    page.isTrip ? h('span', { class: 'trip-when' }, page.facts.find(([key]) => key.toLowerCase() === 'when')[1]) : null,
    h('span', { class: 'trip-title' }, title),
    page.settings.summary ? h('span', { class: 'trip-summary' }, page.settings.summary) : null));

// A page without photos, such as the rates: a line of text with an arrow.
export const textCard = ({ link, title, page }) => link({ class: 'text-card' },
  h('span', {},
    h('span', { class: 'text-card-title' }, title),
    page.settings.summary ? h('span', { class: 'text-card-summary' }, page.settings.summary) : null),
  h('span', { class: 'text-card-arrow', html: icons.next }));

// The top of the landing page.
export const homeIntro = (home) => h('section', { class: 'site-intro' },
  home.title ? h('h1', {}, home.title) : null, siteText(home.body, home));

// The top of a page with a text: title, facts and picture. cover: element or null.
export function pageIntro({ page, title, cover }) {
  return h('section', { class: 'page-intro' },
    h('h1', {}, title),
    page.settings.summary ? h('p', { class: 'page-summary' }, page.settings.summary) : null,
    page.isOver ? h('p', { class: 'page-over' }, page.isTrip ? 'This trip is over.' : 'This is over.') : null,
    page.facts.length ? h('dl', { class: 'facts' }, page.facts.map(([key, value]) =>
      h('div', {}, h('dt', {}, key), h('dd', {}, value)))) : null,
    cover ? h('div', { class: 'page-cover' }, cover) : null);
}

// The videos of a page, right under its title: players in the page itself, not in the photo grid. Only
// the length is loaded until someone presses play.
export const pageVideos = (videos) => h('section', { class: 'page-videos' }, videos.map((v) => h('video', {
  src: v.streamSrc, poster: v.lightboxSrc, controls: true, playsinline: true, preload: 'metadata', controlslist: 'nodownload',
})));

// The button to Instagram at the very bottom ("Ask for a spot"), or null.
export function pageButton({ page, home }) {
  const instagram = profile('instagram', home.settings.instagram);
  const label = page.settings.button || (page.isTrip ? 'Ask for a spot' : null);
  return label && instagram && !page.isOver
    ? h('section', { class: 'page-section page-action' }, outside(instagram, 'button', icons.instagram, label)) : null;
}

// The buttons where a page says [instagram], [patreon] or [contact] (both). The names are in the landing
// page's page.md.
function contactButtons(home, which) {
  const wanted = (site) => (which === site || which === 'contact' ? profile(site, home.settings[site]) : null);
  const instagram = wanted('instagram');
  const patreon = wanted('patreon');
  if (!instagram && !patreon) return null;
  return h('div', { class: 'site-contact' },
    instagram ? outside(instagram, 'button', icons.instagram, 'Instagram') : null,
    patreon ? outside(patreon, instagram ? 'button secondary' : 'button', icons.patreon, 'Patreon') : null);
}

// A page's text as elements, or null when there is none.
export function siteText(text, home) {
  return renderText(text, (which) => contactButtons(home, which));
}
