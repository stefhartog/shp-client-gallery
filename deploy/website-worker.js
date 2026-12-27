// Cloudflare Worker: the website, running entirely on Cloudflare (docs/WEBSITE.md, "On Cloudflare").
//
// It serves the same files as the gallery (public/), with three differences:
//   - every page gets index.html marked as the website, so the scripts read the pages from site.json
//     and the addresses are short (/Beach instead of /gallery/<hash>/Beach);
//   - every page has its own title, text and picture for when its link is shared. WhatsApp, Instagram
//     and search engines don't wait for the scripts, so those have to be in the page itself;
//   - /site.json is what the publisher made of the Website folder.
// Scripts, styles and pictures in public/ are served by Cloudflare without running this code. Nothing
// here asks the server at home for anything, and it has no access to clients' files.
//
// Settings are in wrangler.jsonc. Cloudflare puts a new version live when main changes on GitHub.

import { parsePage } from '../public/js/page.js';
import { splitFolderName } from '../public/js/names.js';

const NAME = 'Stef Hartog Photography'; // brandName in public/js/config.js
const LOGO = '/assets/share-logo.png'; // goes with the home page and pages without photos
const STATIC = /^\/(assets|css|js|vendor)\//;

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    // One address for everything: www and http lead to https://<SITE_HOST>.
    const { SITE_HOST } = env;
    if (SITE_HOST && (url.hostname === `www.${SITE_HOST}` || (url.hostname === SITE_HOST && url.protocol === 'http:'))) {
      return redirect(`https://${SITE_HOST}${url.pathname}${url.search}`);
    }
    if (url.pathname === '/site.json') return siteJson(request, env);
    if (STATIC.test(url.pathname)) return env.ASSETS.fetch(request);
    return page(url, env);
  },
};

// Permanent for Google, but browsers ask again: a page can come to live somewhere else.
function redirect(address) {
  return new Response(null, { status: 301, headers: { Location: address, 'Cache-Control': 'no-cache' } });
}

async function siteJson(request, env) {
  const headers = { 'User-Agent': 'shp-website' }; // Cloudflare can refuse requests without one
  const known = request.headers.get('If-None-Match'); // a refresh then only costs a "not changed"
  if (known) headers['If-None-Match'] = known;
  const found = await fetch(env.SITE_JSON, { headers });
  if (!found.ok && found.status !== 304) return new Response('Not available', { status: 503 });
  const answer = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
  const etag = found.headers.get('ETag');
  if (etag) answer.set('ETag', etag);
  return new Response(found.status === 304 ? null : found.body, { status: found.status, headers: answer });
}

// What the publisher made, for the tags below. null when it can't be read: the page then goes out
// without them, and the scripts in it deal with the rest.
async function readSite(env) {
  try {
    const found = await fetch(env.SITE_JSON, {
      headers: { 'User-Agent': 'shp-website' }, signal: AbortSignal.timeout(2000),
    });
    return found.ok ? await found.json() : null;
  } catch {
    return null;
  }
}

function pathOf(url) {
  try {
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    return parts.length ? `/${parts.join('/')}/` : '/';
  } catch {
    return url.pathname; // not a proper address
  }
}

// The page an address without one should lead to: what replaced a page of the old website, the same
// name with other capitals, or a folder of that name that was moved into another (Beach into
// Portfolio), if there's only one. null if there's nothing like it.
function movedTo(path, site, env) {
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const old = Object.keys(env.OLD_PAGES || {}).find((name) => same(`${name}/`, path));
  const wanted = old ? `${env.OLD_PAGES[old]}/`.replace('//', '/') : path;
  const names = Object.keys(site.folders);
  const exact = names.find((name) => same(name, wanted));
  if (exact || wanted === '/') return exact || null;
  const last = (name) => name.split('/').at(-2);
  const elsewhere = names.filter((name) => name !== '/' && same(last(name), last(wanted)));
  return elsewhere.length === 1 ? elsewhere[0] : null;
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// { title, tags } of a page. The title is the one the scripts give it too (setTitle in views.js).
function describe(path, folder, url, env) {
  const parsed = parsePage(folder.page || '');
  const name = path === '/' ? null : parsed.title || splitFolderName(path.split('/').at(-2)).title;
  const title = name ? `${name} · ${NAME}` : NAME;
  const when = parsed.isTrip && parsed.facts.find(([key]) => key.toLowerCase() === 'when')[1];
  const firstLine = path === '/' ? parsed.body.split('\n').find((line) => /^[A-Za-z]/.test(line.trim())) : null;
  const text = [when, parsed.settings.summary || firstLine].filter(Boolean).join(' · ');
  const tags = {
    'og:type': 'website', 'og:site_name': NAME, 'og:title': title, 'og:url': url.origin + url.pathname,
    ...(text ? { 'og:description': text, description: text } : {}),
    'og:image': folder.share ? new URL(folder.share, env.SITE_JSON).href : url.origin + LOGO,
    'og:image:width': '1200', 'og:image:height': '630', 'twitter:card': 'summary_large_image',
  };
  return {
    title,
    tags: Object.entries(tags).map(([key, value]) =>
      `<meta ${key.startsWith('og:') ? 'property' : 'name'}="${key}" content="${escape(value)}">`).join('\n  '),
  };
}

// A page with "Hidden: yes", or one inside it.
const isHidden = (path, site) => Object.entries(site?.folders || {}).some(([name, folder]) =>
  name !== '/' && path.startsWith(name) && parsePage(folder.page || '').isHidden);

async function page(url, env) {
  const path = pathOf(url);
  const [index, site] = await Promise.all([env.ASSETS.fetch(new URL('/', url)), readSite(env)]);
  if (!index.ok) return index;
  const folder = site?.folders[path];
  const moved = site && !folder && movedTo(path, site, env);
  if (moved) {
    const address = moved.split('/').map(encodeURIComponent).join('/').replace(/(.)\/$/, '$1');
    return redirect(url.origin + address + url.search);
  }
  const rewriter = new HTMLRewriter()
    .on('html', { element(el) { el.setAttribute('data-website', ''); } })
    .on('base', { element(el) { el.setAttribute('href', '/'); } });
  if (folder) {
    const { title, tags } = describe(path, folder, url, env);
    rewriter.on('title', { element(el) { el.setInnerContent(title); el.after(`\n  ${tags}`, { html: true }); } });
  }
  // Search engines are only welcome at the real address, not at the test address, and not on hidden pages.
  if (env.SITE_HOST && url.hostname === env.SITE_HOST && !isHidden(path, site)) {
    rewriter.on('meta[name="robots"]', { element(el) { el.remove(); } });
  }
  return rewriter.transform(new Response(index.body, {
    status: site && !folder ? 404 : 200, // the scripts show "This page isn't here anymore"
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  }));
}
