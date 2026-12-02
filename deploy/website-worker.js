// Cloudflare Worker: the website, running entirely on Cloudflare (docs/WEBSITE.md, "On Cloudflare").
//
// It serves the same files as the gallery (public/), with two differences:
//   - every page gets index.html marked as the website, so the scripts read the pages from site.json
//     and the addresses are short (/Beach instead of /gallery/<hash>/Beach);
//   - /site.json is what the publisher made of the Website folder.
// Scripts, styles and pictures in public/ are served by Cloudflare without running this code. Nothing
// here asks the server at home for anything, and it has no access to clients' files.
//
// Settings are in wrangler.jsonc. Cloudflare puts a new version live when main changes on GitHub.

const STATIC = /^\/(assets|css|js|vendor)\//;

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    if (url.pathname === '/site.json') return siteJson(request, env);
    if (STATIC.test(url.pathname)) return env.ASSETS.fetch(request);
    return page(url, env);
  },
};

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

async function page(url, env) {
  const index = await env.ASSETS.fetch(new URL('/', url));
  if (!index.ok) return index;
  const rewriter = new HTMLRewriter()
    .on('html', { element(el) { el.setAttribute('data-website', ''); } })
    .on('base', { element(el) { el.setAttribute('href', '/'); } });
  // Search engines are only welcome at the real address, not at the test address.
  if (env.SITE_HOST && url.hostname === env.SITE_HOST) {
    rewriter.on('meta[name="robots"]', { element(el) { el.remove(); } });
  }
  return rewriter.transform(new Response(index.body, {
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
