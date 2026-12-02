// The website: a portfolio (view-only share) whose top folder has a page.md. Its subfolders become
// cards on the landing page; a page.md in a subfolder gives that page its text. See docs/WEBSITE.md.
// A portfolio without page.md at the top stays a plain portfolio: none of this is used.
import { h, icons } from './dom.js';
import { getListing, getText } from './api.js';
import { parsePage, renderText } from './page.js';

const FILE = 'page.md';
const rootPages = new Map(); // hash -> promise of the top folder's page

async function readPage(hash, folderPath) {
  const text = await getText(hash, folderPath + FILE);
  return text === null ? null : parsePage(text);
}

const hasPage = (listing) => (listing.files || []).some((f) => f.name.toLowerCase() === FILE);
const hasContent = (listing) => (listing.folders || []).some((f) => !f.hidden)
  || (listing.files || []).some((f) => !f.hidden && /^(image|video)\//.test(f.type || ''));

/**
 * What the website needs to draw this folder, or null when the portfolio isn't a website:
 * { home: the landing page's text, page: this folder's (or null), cards: Map of subfolder name ->
 *   { page, empty } }.
 */
export async function loadSite(hash, path, listing) {
  if (path === '/' || !rootPages.has(hash)) rootPages.set(hash, readPage(hash, '/'));
  const home = await rootPages.get(hash);
  if (!home) {
    rootPages.delete(hash); // maybe just a bad connection: look again next time
    return null;
  }
  const cards = new Map();
  const [page] = await Promise.all([
    path === '/' ? home : hasPage(listing) ? readPage(hash, path) : null,
    ...(listing.folders || []).filter((f) => !f.hidden).map(async (f) => {
      try {
        const sub = await getListing(hash, `${path}${f.name}/`);
        cards.set(f.name, {
          page: hasPage(sub) ? await readPage(hash, `${path}${f.name}/`) : null,
          empty: !hasContent(sub),
        });
      } catch { /* drawn as an ordinary album */ }
    }),
  ]);
  return { home, page, cards };
}

// "stefhartog" or a full address -> the address; null for anything else.
function profile(site, value) {
  if (!value) return null;
  if (/^https:\/\//.test(value)) return value;
  return /^@?[\w.-]+$/.test(value) ? `https://www.${site}.com/${value.replace(/^@/, '')}` : null;
}

const outside = (href, cls, icon, label) =>
  h('a', { class: cls, href, target: '_blank', rel: 'noopener' }, h('span', { html: icon }), label);

// A trip: wide, with its cover and dates. cover(): makes the picture.
export const tripCard = ({ link, cover, title, page }) => link({ class: 'trip-card' }, cover(),
  h('span', { class: 'trip-text' },
    h('span', { class: 'trip-when' }, page.facts.find(([key]) => key.toLowerCase() === 'when')[1]),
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

// The top of a page with a text: picture, title, facts and button. cover: element or null.
export function pageIntro({ page, home, title, cover }) {
  const instagram = profile('instagram', home.settings.instagram);
  const label = page.settings.button || (page.isTrip ? 'Ask for a spot' : null);
  return h('section', { class: `page-intro${cover ? ' has-cover' : ''}` },
    cover ? h('div', { class: 'page-cover' }, cover) : null,
    h('div', {},
      h('h1', {}, title),
      page.settings.summary ? h('p', { class: 'page-summary' }, page.settings.summary) : null,
      page.facts.length ? h('dl', { class: 'facts' }, page.facts.map(([key, value]) =>
        h('div', {}, h('dt', {}, key), h('dd', {}, value)))) : null,
      page.isOver ? h('p', { class: 'page-over' }, page.isTrip ? 'This trip is over.' : 'This is over.')
        : label && instagram ? outside(instagram, 'button', icons.instagram, label) : null));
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
