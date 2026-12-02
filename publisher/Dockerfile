# SHP publisher: copies live shares' previews and zips to Cloudflare R2.
# Build on Unraid:  docker build -t shp-publisher /mnt/user/appdata/shp-publisher/src
#
# The image holds only Python, boto3 and Pillow. The code itself is NOT copied in: the container reads
# publish.py from the mounted folder /app/src (host: /mnt/user/appdata/shp-publisher/src, read
# only). So an update is "copy publish.py, restart the container"; rebuild only when
# requirements.txt changes.
FROM python:3.12-alpine
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm /tmp/requirements.txt
WORKDIR /app/src
# Runs forever; one pass every INTERVAL_SECONDS (default 300). State lives in /data.
VOLUME /data
ENV STATE_FILE=/data/state.json PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
# Unraid's appdata belongs to nobody:users (99:100).
USER 99:100
CMD ["python", "/app/src/publish.py", "--loop"]
