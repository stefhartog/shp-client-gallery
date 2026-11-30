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
