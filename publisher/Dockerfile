# SHP publisher: copies recent shares' previews (and later zips) to Cloudflare R2.
# Build on Unraid:  docker build -t shp-publisher /mnt/user/appdata/shp-publisher/src
FROM python:3.12-alpine
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY publish.py .
# Runs forever; one pass every INTERVAL_SECONDS (default 300). State lives in /data.
VOLUME /data
ENV STATE_FILE=/data/state.json PYTHONUNBUFFERED=1
# Unraid's appdata belongs to nobody:users (99:100).
USER 99:100
CMD ["python", "publish.py", "--loop"]
