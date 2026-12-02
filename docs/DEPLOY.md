# Deploying

```
client ──https──▶ Nginx Proxy Manager (router box)
                    files.stefhartog.com
                      /gallery/*  ──▶ 192.168.1.80:8087  shp-gallery container (Unraid, serves public/)
                      everything else ──▶ FileBrowser (Unraid)
```

The gallery is static files, served by a tiny `nginx:alpine` container on Unraid. Nginx Proxy
Manager (NPM), which runs on the router box, forwards `/gallery/` on the FileBrowser domain to it.
So the gallery and FileBrowser share one domain, which the gallery needs (same-origin API calls,
and the password cookie).

## 1. Put the files on Unraid

Over the network: `\\192.168.1.80\appdata` (sign in with your Unraid user). Create:

```
appdata/shp-gallery/
├── nginx.conf     ← copy of deploy/nginx.conf
└── site/          ← everything INSIDE public/ (index.html sits directly in site/)
```

Any share works if `appdata` isn't exported; use that path in step 2 instead.

## 2. Add the container on Unraid

Docker → **Add Container**:

| Field | Value |
|---|---|
| Name | `shp-gallery` |
| Repository | `nginx:alpine` |
| Network Type | `Bridge` |
| Port (Add another Path, Port… → Port) | Container `80` → Host `8087` (any free port; 8085 is taken by the PDF editor) |
| Path | Container `/usr/share/nginx/html/gallery` → Host `/mnt/user/appdata/shp-gallery/site/`, **Read Only** |
| Path | Container `/etc/nginx/conf.d/default.conf` → Host `/mnt/user/appdata/shp-gallery/nginx.conf`, **Read Only** |

Apply. Check from your PC: `http://192.168.1.80:8087/gallery/` should show the gallery's
"No gallery selected" page. (Real galleries only work through the domain, step 3.)

## 3. Add the location in Nginx Proxy Manager (router box)

NPM → Hosts → Proxy Hosts → `files.stefhartog.com` → Edit → **Custom Locations** → Add location:

| Field | Value |
|---|---|
| Define location | `/gallery` |
| Scheme | `http` |
| Forward Hostname / IP | `192.168.1.80` |
| Forward Port | `8087` |

Save. Leave the Advanced field of the location empty.

**Turn off "Cache Assets"** on this proxy host (Details tab). With it on, NPM sends every
`.js`/`.css`/`.svg`/`.png` request to FileBrowser before `/gallery` is even considered, so the
gallery page loads without its scripts and styles. FileBrowser sets its own cache headers, so
nothing is lost. (Alternative if you want to keep it: drop the Custom Location and put
`location ^~ /gallery { proxy_pass http://192.168.1.80:8087; }` in the host's Advanced tab;
`^~` wins over NPM's asset rule.)

## 4. Send FileBrowser's share links to the gallery (optional)

So the link FileBrowser gives you (`/public/share/<hash>`) opens the gallery. NPM →
`files.stefhartog.com` → Edit → **Advanced** tab → paste (below anything already there) → Save:

```nginx
# FileBrowser share links open the gallery: /public/share/<hash>[/<folder>] -> /gallery/<hash>[/<folder>]
# Add ?original=1 to a share link to get FileBrowser's own share page (needed for upload shares).
location ~ ^/public/share/(?<shp_hash>[A-Za-z0-9_-]+)(?<shp_rest>/.*)?$ {
    if ($arg_original = "") {
        return 302 /gallery/$shp_hash$shp_rest;
    }
    include conf.d/include/proxy.conf;
}
```

`proxy.conf` is NPM's own include that forwards to the host's normal target (FileBrowser), so
`?original=1` behaves exactly like before. The gallery itself never uses `/public/share/`.

## 4a. Keep full files private on view-only shares (optional, not in use)

Stef decided on 2026-12-02 not to bother: the files on FileBrowser are already downsized exports
meant for the public (4096 px; the real originals are ~8000 px and aren't here). Kept in case that
ever changes.

FileBrowser refuses downloads on a share with downloads off, but its preview address still gives
the full original with `size=original` (docs/API.md, "Gotcha"). The gallery only ever asks for
`small`, `large` and `xlarge`, so the proxy can refuse everything else. NPM →
`files.stefhartog.com` → Edit → **Advanced** tab → paste (below anything already there) → Save:

```nginx
# Previews: only the three preview sizes, never the original.
set $shp_preview "";
if ($uri ~* "^/public/api/resources/preview") { set $shp_preview "preview"; }
if ($args ~* "(^|&)size=(?!(small|large|xlarge)(&|$))") { set $shp_preview "${shp_preview}-no"; }
if ($args ~* "(^|&)[^=&]*%[^=&]*(=|&|$)") { set $shp_preview "${shp_preview}-no"; }
if ($shp_preview ~ "^preview-no") { return 403; }
```

The publisher talks to FileBrowser directly (`http://filebrowser:80`), not through this proxy, so
it can still read the originals to make its previews. Check, with a portfolio link's hash and one
of its photos: `…/public/api/resources/preview?hash=<hash>&path=/<photo>&size=original` gives 403,
and the gallery still shows its photos. FileBrowser's own pages (`?original=1`) may show a smaller
picture.

**Videos** have no smaller version: playing one always streams the original file. Only put videos
in a portfolio that may be copied.

## 4b. Cache previews in Cloudflare (optional, recommended)

Public traffic to `files.stefhartog.com` goes through Cloudflare. By default Cloudflare passes
every preview through to the home server (`cf-cache-status: DYNAMIC`), because FileBrowser marks
them `Cache-Control: private`. One Cache Rule keeps repeat views off the home upload.

Cloudflare dashboard → `stefhartog.com` → **Caching → Cache Rules → Create rule**:

- **Rule name:** `Gallery previews`
- **When incoming requests match…** → **Edit expression**:
  ```
  (http.request.uri.path eq "/public/api/resources/preview" and http.request.uri.query contains "v=" and not http.request.uri.query contains "private=1")
  ```
- **Cache eligibility:** Eligible for cache
- **Edge TTL:** *Ignore cache-control header and use this TTL* → **30 days**
  - If offered, **Status code TTL**: range `400`–`599` → **No cache**, so a failed preview is
    never kept.
- **Browser TTL:** leave as is (respect origin)
- **Cache key:** leave the defaults. The **query string must stay in the key** (it holds the share
  hash, the path, the size and the version), so don't turn on "Ignore query string".
- Deploy.

Why this is safe:

- The gallery adds `v=<version>` to every preview URL (from the file's `modified` date). A
  re-exported photo gets a new URL, so no one sees an old cached preview.
- **Password shares** add `private=1`, and the rule above never caches those: a cached copy would
  be served to anyone with the URL, password or not. Without the password, FileBrowser answers
  401, which Cloudflare doesn't cache, so nothing leaks.
- Admin mode uses `/api/...`, which the rule doesn't match.
- Only the gallery's own preview URLs are cached: they're the ones with `v=`. FileBrowser's own
  share pages (e.g. with `?original=1`) ask without it and are never cached, so a password
  share opened there can't end up in the cache either. (`=` inside a file name is encoded as
  `%3D`, so a name can't fake `v=`.)

Check (from outside your home network, e.g. a phone on mobile data, or from this PC with
`curl --resolve files.stefhartog.com:443:<a Cloudflare IP>`): load a gallery twice; the second
time a preview's response headers show `cf-cache-status: HIT`.

## 4b-2. Let browsers pick up gallery updates (Cloudflare, needed)

The gallery's container tells browsers to check every file for a new version (`Cache-Control:
no-cache`). Cloudflare's standard setting replaces that with "keep 4 hours" for scripts and styles
(found 2026-12-02), so after an update a visitor can have old and new files mixed, and the gallery may
not open. Cloudflare dashboard → `stefhartog.com` → **Caching → Cache Rules → Create rule**:

- **Rule name:** `Gallery files always fresh`
- **Edit expression:**
  ```
  (http.host eq "files.stefhartog.com" and starts_with(http.request.uri.path, "/gallery/"))
  ```
- **Cache eligibility:** Eligible for cache
- **Edge TTL:** *Use cache-control header if present, bypass cache if not*
- **Browser TTL:** *Respect origin TTL*

Check, on mobile data or through Cloudflare's address: `/gallery/js/main.js` must answer with
`Cache-Control: no-cache`, not `max-age=14400`. (Checked on 2026-12-02: works.) Cloudflare may
warn that the DNS record isn't proxied; choose "Ignore and deploy rule anyway".

## 4c. "Back soon" page for when the server is down (Cloudflare Worker)

`deploy/offline-worker.js` is a small script that runs on Cloudflare, in front of the gallery. While
the server answers it changes nothing. If it doesn't (or takes over 8 seconds), visitors get a page in
the gallery's style that opens the gallery by itself once the server is back. Free plan: 100,000
requests a day; opening a gallery takes about 30.

Cloudflare dashboard (names of menus may differ a little):

1. **Workers & Pages → Create application → Start with Hello World!** Name it `shp-back-soon`, **Deploy**.
2. **Edit code**: select everything in the editor, replace it with the whole of
   `deploy/offline-worker.js`, **Deploy**. The preview next to the editor stays empty or shows an error:
   there is no server behind it. That's fine.
3. The Worker's **Settings → Domains & Routes → Add → Route** (not "Custom domain": that
   would replace the whole `files.stefhartog.com`, FileBrowser included):
   - Zone: `stefhartog.com`
   - Route: `files.stefhartog.com/gallery*` (no `https://`, and the `*` at the end)
   - Failure mode: **Fail open**. Then, over the daily limit, visitors go straight to the server.

**Test it** with your phone on mobile data (Wi-Fi off: at home you go straight to the server and never
see Cloudflare). Open a gallery: it works as usual. Stop the `shp-gallery` container on Unraid and
refresh: the page appears. Start the container: within half a minute the gallery opens by itself. (Tested
like this on 2026-12-02: works.)

To switch it off, delete the route. If only FileBrowser is down, the gallery itself shows the same
words (`handleError` in `public/js/main.js`).

## 5. Check

- `https://files.stefhartog.com/gallery/<shareHash>` shows the gallery.
- `https://files.stefhartog.com/public/share/<shareHash>` redirects to it (if step 4 is set up).
- `https://files.stefhartog.com/public/share/<shareHash>?original=1` shows FileBrowser's page.
- FileBrowser itself works as before.

If the gallery page loads but stays empty or says "Something went wrong": the address must be the
FileBrowser domain, not `:8087`. If NPM shows a 502: the router can't reach `192.168.1.80:8087`
(container not running, or a different port).

## Updating

Copy the contents of `public/` over `appdata/shp-gallery/site/` again. No restart needed: all
files are served with `Cache-Control: no-cache` (browsers check for a newer version on each visit),
so clients get the new version on their next visit without clearing their cache.

If you change `deploy/nginx.conf`: copy it to `appdata/shp-gallery/nginx.conf` and restart the
`shp-gallery` container.
