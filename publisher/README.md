# SHP publisher

Copies recent FileBrowser shares' **previews** to Cloudflare R2, so galleries load from
`dl.stefhartog.com` instead of the home connection (phase 1 of `R2-DELIVERY-PLAN.md`; zips follow
in phase 2). It runs on Unraid as a small container, every 5 minutes.

The gallery reads `https://dl.stefhartog.com/<shareHash>/manifest.json`. If it's there, previews of
unchanged files come from R2; for everything else, the gallery uses FileBrowser as before.

## What gets published

A share is published when **all** of these hold:

- it's a folder share (not a single file);
- no password, and downloads allowed;
- not expired;
- FileBrowser's own random hash (no custom alias);
- its latest activity is less than `PUBLISH_MAX_AGE_DAYS` ago (a recent export). Latest activity
  is the newest file date **or** the newest time a folder in the share was created or changed, so
  an old shoot copied in today (files keep their original dates) still counts as recent;
- its latest activity is more than `SETTLE_MINUTES` ago (the export or copy has finished).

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
| `PUBLISH_MAX_AGE_DAYS` | `30` | Only shares with activity (file or folder change) newer than this |
| `SETTLE_MINUTES` | `10` | Wait this long after the latest activity before publishing |
| `INTERVAL_SECONDS` | `300` | Time between runs |
| `PARALLEL_UPLOADS` | `4` | Previews copied at the same time |

## Install on Unraid

1. **Copy the files:** put `publish.py`, `requirements.txt` and `Dockerfile` in
   `/mnt/user/appdata/shp-publisher/src/`.
2. **Build the image and make the data folder writable** (Unraid terminal). The container runs
   as user 99:100 (`nobody:users`), so it can't write to a folder Docker created as root:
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
     -v /mnt/user/appdata/shp-publisher/data:/data \
     shp-publisher python publish.py --dry-run
   ```
   It logs which shares it would publish. Check that `FB_URL` matches your FileBrowser
   container's name and port on `proxynet`.
4. **Add the container** (Docker → Add Container):
   - Repository: `shp-publisher` (the local image from step 2)
   - Network: `proxynet`
   - Path: container `/data` → host `/mnt/user/appdata/shp-publisher/data`
   - One variable per setting from the table above.
   - It runs on its own from then on; the log (container → Logs) shows one line per action.

## Updating

Copy the new `publish.py` to `src/`, build again (step 2), then **recreate** the container:
Docker tab → shp-publisher → Edit → Apply (no changes needed). A plain restart keeps running the
old image. Check: `docker exec shp-publisher grep -c "run done" /app/publish.py` prints `1`, and
each run ends with a `run done: …` line.

## Checks

- Log: `publishing /ShpResults/... (N files)`, `copying previews of N files`, a progress line about
  once a minute (`300 of 1925 files copied`), then `done, N files copied in m:ss`. Every run ends
  with `run done: N shares on R2, N published, N removed`, so a quiet log still shows it's alive.
- Removals run **before** uploads, so a deleted share (or one that got a password) leaves R2 on
  the next run, even while a big new share is still uploading.
- `https://dl.stefhartog.com/<shareHash>/manifest.json` opens and lists the files.
- In the gallery (browser developer tools → Network), grid images come from `dl.stefhartog.com`.
- Remove the share in FileBrowser: within one run the manifest is gone (404) and the log says
  `unpublishing`.

## Files

- `publish.py`: the whole job (standard library + `boto3`).
- `state.json` (in `/data`): what's on R2 per share. Safe to delete: the next run then copies
  everything again.
