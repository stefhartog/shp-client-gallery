# SHP publisher

Puts every live FileBrowser share's **previews** and **"Download zip" zips** on Cloudflare R2, so
galleries load and download from `dl.stefhartog.com` instead of the home connection (phases 1
and 2 of `R2-DELIVERY-PLAN.md`). It runs on Unraid as a small container, every few minutes.

The gallery reads `https://dl.stefhartog.com/<shareHash>/manifest.json`. If it's there, previews of
unchanged files come from R2, and so does "Download all" once the share's zips are up; for
everything else, the gallery uses FileBrowser as before.

## Previews

Made by the publisher itself from each photo's original (Pillow), tuned by eye on a phone
(2026-12-02, with a quality test page comparing sizes, compression and sharpening):

| R2 name | Use | Long edge | Sharpening (unsharp mask after resize) | JPEG |
|---|---|---|---|---|
| `grid` | the grid, album tiles | 640 px | low: 0.6 px, 60%, threshold 2 | quality 75, 4:2:0, progressive, sRGB kept |
| `view` | the lightbox | 1600 px | standard: 0.8 px, 100%, threshold 2 | same |

Resized with Lanczos after turning the photo upright (EXIF orientation); about 42 KB and 185 KB
for a 4096 px export. FileBrowser's own previews (640 and 1024 px, quality 75, no sharpening, no
colour profile) are softer, especially the lightbox's on a phone screen. **Videos** (and photos
Pillow can't read, such as HEIC) still get FileBrowser's stills, stored under the same names.

`PREVIEW_VERSION` in `publish.py` says which kind a share has. Raising it (after changing
`PREVIEWS`) makes the next runs remake every share's previews once; the old ones are deleted and
purged once the new manifest is up. The first version (until 2026-12-02) copied FileBrowser's
previews as `large` and `xlarge`; the gallery still reads those from manifests that list them.

## Date taken

The publisher also reads when each photo was taken (from the first 256 KB of the file) and puts it in
the manifest as `"taken": {"/Album/SHP00001.jpg": "2026-11-26T23:27:10.123"}`; the gallery sorts by
it. Photos without a date (stripped on export), videos and portfolios are left out. Shares that were
on R2 before this get their dates on the next run, without remaking anything
(log: `read the date taken of 707 photos`, `manifest updated`).

## Zips

- **One zip per folder, holding only that folder's own files**, so every file is stored once.
  "Download all" in a folder gives its zip plus those of every folder below it: one zip is a
  plain download, several open a short "Which album?" list (on a computer also "All, one after
  another").
- Uncompressed (photos and videos don't compress), and **never split** by default, however big:
  one album, one file. Keep videos in their own subfolder so photo albums stay small. On phones
  the gallery explains what to do with a zip, and warns from 1 GB that it's best on a computer.
- Paths inside start with the share's folder name (`2026_05_26_Blaze/Jeans/SHP09115.jpg`), so
  unpacking any set of them rebuilds the same folders. The download is named
  `2026_05_26_Blaze - Jeans.zip`, or `… (part 1 of 4).zip`.
- Built from the originals through FileBrowser's public share API (no extra disk mount), one
  part at a time in `WORK_DIR`, then uploaded and deleted.
- A folder's zip is only rebuilt when **its own** files change (or a new `ZIP_PART_GB` splits it
  differently); each version gets a new URL, so a
  stale cached copy is never served. While any zip of a share is being rebuilt, the gallery uses
  FileBrowser's zip.

## The website

The portfolio share with a `page.md` at the top is the website (`docs/WEBSITE.md`). After its previews,
the publisher also writes `website/site.json` (all its pages in one file) and `website/previews/…`, copied
within R2. The website on Cloudflare uses only those. `website/share/…` has the wide picture per page for when its link is shared. It reads the texts, covers and order on every run
and only writes when something changed (`website: updated (6 pages, 16 photos; 2 photos copied, 0
removed)`). Portfolios and the website go before client galleries, so a big shoot doesn't hold them up
unless it's already uploading. If the share is gone, the last version stays up.

It also stays up, for the whole site, while FileBrowser can't read one of the `page.md` files as text
(damaged, or not saved as UTF-8). The log names the file: `website: not updated (FileBrowser can't read
/Portfolio/page.md as text; …)`. Save it again as plain text (UTF-8) and the next run picks it up.

## What gets published

A share is published when **all** of these hold:

- it's a folder share (not a single file);
- no password, and downloads allowed;
- not expired;
- FileBrowser's own random hash (no custom alias);

So everything currently shared with clients is on R2, however old the shoot. A share stays there
exactly as long as its link works: lengthen the expiry in FileBrowser and it stays longer. A share
that never expires stays on R2 until you delete it (or give it a password or an expiry).

**Portfolio shares** (made with "Portfolio link" in admin mode, recognised by the title
`SHP - Portfolio`) are published although their downloads are off: previews only, never zips. Their
originals are read through FileBrowser's preview address, because it refuses the normal download.
The title is in `PORTFOLIO_TITLE` here and in the gallery's `config.js`; keep them the same.

A **new** link is published on the next run: you make it after the export. **Changes** to a share
that's already on R2 wait until the folder has been quiet for `SETTLE_MINUTES` (newest file date or
the newest time a folder in the share was created or changed), so an export into a live gallery
isn't copied halfway. Portfolios and the website wait only 10 seconds (`PORTFOLIO_SETTLE_SECONDS` in
`publish.py`): they're edited by hand and have no zips. Meanwhile clients keep seeing the current version. Zips are per folder, so
edits saved into their own folder (say `Edited`) only rebuild that folder's small zip.

When a share stops qualifying (deleted, expired, password added, …), the publisher removes it from
R2 on the next run, manifest first, and purges its URLs from Cloudflare's cache.

## Settings

All settings are environment variables. Secrets live **only** on the server.

| Variable | Example | What it is |
|---|---|---|
| `FB_URL` | `http://filebrowser:80` | FileBrowser as seen from this container (same Docker network) |
| `FB_TOKEN` | | FileBrowser API token; only used to read the share list |
| `R2_ENDPOINT` | `https://<accountid>.r2.cloudflarestorage.com` | R2's S3 endpoint |
| `R2_KEY_ID`, `R2_SECRET` | | R2 token, Object Read & Write on `shp-delivery` only |
| `R2_BUCKET` | `shp-delivery` | |
| `R2_PUBLIC_BASE` | `https://dl.stefhartog.com` | |
| `CF_ZONE_ID`, `CF_API_TOKEN` | | Zone ID of stefhartog.com and the Cache Purge token |
| `SETTLE_MINUTES` | `10` | Changes to a published share wait for this much quiet first |
| `INTERVAL_SECONDS` | `300` | Time between runs |
| `PARALLEL_UPLOADS` | `4` | Previews copied at the same time |
| `ZIPS` | `on` | `off` publishes previews only (and removes zips already on R2) |
| `ZIP_PART_GB` | `0` | `0` = never split. A number, e.g. `2`, splits a folder's zip into parts of at most that many GB |
| `UPLOAD_KBPS` | `0` | Upload cap for zips in kilobits per second, e.g. `20000` ≈ 20 Mbit/s; `0` = no cap |
| `WORK_DIR` | `/data/work` | Where a zip is built before upload; needs room for the biggest album (e.g. 12 GB for a video folder) |

## Install on Unraid

1. **Copy the files:** put `publish.py`, `requirements.txt` and `Dockerfile` in
   `/mnt/user/appdata/shp-publisher/src/`.
2. **Build the image and make the data folder writable** (Unraid terminal). The image holds only
   Python, boto3 and Pillow; the container reads `publish.py` from `src/` (mounted in step 4), so code
   updates need no rebuild. The container runs as user 99:100 (`nobody:users`), so it can't write
   to a folder Docker created as root:
   ```
   docker build -t shp-publisher /mnt/user/appdata/shp-publisher/src
   mkdir -p /mnt/user/appdata/shp-publisher/data
   chown -R 99:100 /mnt/user/appdata/shp-publisher/data
   ```
3. **Try it without writing anything** (fill in the values; `--rm` removes the container after):
   ```
   docker run --rm --network proxynet \
     -e FB_URL=http://filebrowser:80 -e FB_TOKEN=... \
     -e R2_ENDPOINT=... -e R2_KEY_ID=... -e R2_SECRET=... \
     -v /mnt/user/appdata/shp-publisher/src:/app/src:ro \
     -v /mnt/user/appdata/shp-publisher/data:/data \
     shp-publisher python /app/src/publish.py --dry-run
   ```
   It logs which shares it would publish. Check that `FB_URL` matches your FileBrowser
   container's name and port on `proxynet`.
4. **Add the container** (Docker → Add Container):
   - Repository: `shp-publisher` (the local image from step 2)
   - Network: `proxynet`
   - Path: container `/app/src` → host `/mnt/user/appdata/shp-publisher/src`, **Read Only**
     (the code)
   - Path: container `/data` → host `/mnt/user/appdata/shp-publisher/data`
   - One variable per setting from the table above.
   - It runs on its own from then on; the log (container → Logs) shows one line per action.

## Updating

Copy the new `publish.py` to `src/` and **restart** the container (Docker tab → shp-publisher →
Restart, or `docker restart shp-publisher`). That's all: the container runs the `publish.py` in
`src/`. A restart in the middle of an upload is fine; the next run does that share again (the
leftover parts of the interrupted upload are cleared by R2's lifecycle rule).

Only when `requirements.txt` or the `Dockerfile` changes: build again (step 2) and **recreate** the
container (Edit → Apply, no changes needed), since a restart keeps the old image.

**2026-12-02: Pillow added** (own previews). This update needs the rebuild and recreate: copy
`publish.py` and `requirements.txt` to `src/`, build again (step 2), then Edit → Apply. The first
runs remake every live share's previews from the originals (reading each original once; a
1500-photo shoot is about 1.2 GB from the NAS and a few minutes of work), while the galleries keep
working with the old previews.

**Moving from the old setup** (code built into the image, before 2026-12-01): copy all three files
to `src/`, build again (step 2), then Edit the container, add the `/app/src` path from step 4
(Read Only) and Apply. Check: `docker exec shp-publisher ls /app/src` lists `publish.py`, and
each run ends with a `run done: …` line.

## Checks

- Log: `publishing /ShpResults/... (N files)`, `making previews of N files`, a progress line about
  once a minute (`300 of 1925 previews made`), `removing N old-style previews` (once per share
  after a `PREVIEW_VERSION` change), `building N zips`, one line per zip
  (`zip 2026_05_26_Blaze - Jeans.zip: 7 files, 12 MB, in 0:03`), then `done in m:ss`. Every run ends
  with `run done: N shares on R2, N published, N removed`, so a quiet log still shows it's alive.
- Each manifest carries the share link's expiry (`"expire"`, Unix seconds, `0` = never) for the
  gallery's "Expires in N days" line. Change the expiry in FileBrowser and the next run rewrites
  just the manifest (`<hash>: expiry now 2027-03-01 21:07 UTC`); nothing is copied again.
- Each manifest with zips also has `"zipChecks"`: per zipped folder `"<files>-<checksum>"`
  (`folder_check()`; the gallery's `folderCheck()` in `public/js/api.js` must stay identical). The
  gallery uses the R2 zips only if they still match the folders, so they're safe even while this
  container is stopped. Manifests from before this were updated once (`<hash>: manifest updated`).
- Removals run **before** uploads, so a deleted share (or one that got a password) leaves R2 on
  the next run, even while a big new share is still uploading.
- `https://dl.stefhartog.com/<shareHash>/manifest.json` opens and lists the files.
- In the gallery (browser developer tools → Network), grid images come from `dl.stefhartog.com`.
- Remove the share in FileBrowser: within one run the manifest is gone (404) and the log says
  `unpublishing`.

## Files

- `publish.py`: the whole job (standard library + `boto3` + `Pillow`).
- `models_site.py` is **not** in this folder: it belongs to the separate project `shp-models` (a website for models)
  and comes from `E:\Code\shp-models\publisher\`. On the server it must sit next to `publish.py` in `src/`. A
  portfolio link on a folder named `Website_Models` then goes to `models/` on R2. Without the file, only that
  site isn't updated (the log says so); the galleries and the website go on as usual.
- `state.json` (in `/data`): what's on R2 per share. Safe to delete: the next run then copies
  everything again.
