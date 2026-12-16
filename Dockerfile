FROM python:3.12-slim

# ffmpeg: convierte los vídeos de partidas subidos a MP4/H.264 (biblioteca de vídeos, fase 2)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV PYTHONUNBUFFERED=1 PORT=8080 VIDEOS_DIR=/data/videos

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY cr/ ./cr/
COPY web/ ./web/

# Usuario sin privilegios
RUN useradd -r -u 10001 app && mkdir -p /data/videos && chown -R app:app /app /data
USER app

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz',timeout=4).status==200 else 1)"

CMD ["python", "-m", "web.server"]
