"""Biblioteca de vídeos de partidas (fase 2, primera entrega).

El navegador sube aquí el vídeo; se convierte a MP4/H.264 (reproducible en cualquier navegador, con
saltos rápidos) y se sirve con soporte de Range. Los ficheros viven en VIDEOS_DIR, un volumen del
contenedor. Los datos de cada vídeo (batalla enlazada, marcadores, notas) viven en PocketBase, en la
colección 'videos'. Aquí solo se guarda, junto al vídeo, un JSON con el estado de la conversión.

Acceso: el de toda la web (Authelia). Además, las peticiones que modifican algo exigen que el Origin
sea el propio sitio, para que otra web no pueda subir o borrar vídeos usando tu sesión.
"""

import json
import logging
import os
import queue
import re
import subprocess
import threading
import uuid
from urllib.parse import urlparse

from flask import Blueprint, abort, jsonify, request, send_from_directory

log = logging.getLogger("videos")
bp = Blueprint("videos", __name__)

EXTENSIONES = {".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi"}
ID_RE = re.compile(r"^[0-9a-f]{32}$")
COLA = queue.Queue()          # trabajos de uno en uno: id (convertir) o ("analizar", id)
_iniciado = False
PARAR = object()              # trabajo especial: el hilo termina (apagado ordenado y tests)


def dir_videos():
    return os.environ.get("VIDEOS_DIR", "/data/videos")


def _bin(nombre):
    return os.environ.get(nombre.upper(), nombre)


def _ruta(vid, sufijo):
    return os.path.join(dir_videos(), vid + sufijo)


# --- estado de cada vídeo (JSON junto al fichero) ---------------------------

def _meta(vid):
    try:
        with open(_ruta(vid, ".json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _guardar_meta(vid, meta):
    tmp = _ruta(vid, ".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f)
    os.replace(tmp, _ruta(vid, ".json"))


def _publica(meta):
    """Lo que ve el navegador: sin rutas ni detalles internos."""
    return {k: meta.get(k) for k in ("id", "nombre", "estado", "tamano", "duracion", "modo", "error")}


def _borrar_ficheros(vid):
    d = dir_videos()
    for nombre in os.listdir(d) if os.path.isdir(d) else []:
        if nombre.startswith(vid + "."):
            try:
                os.remove(os.path.join(d, nombre))
            except OSError:
                pass


# --- ffmpeg -----------------------------------------------------------------

def ejecutar(cmd, timeout):
    """Ejecuta un comando y devuelve su salida. Punto de sustitución en los tests."""
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        raise RuntimeError("ffmpeg no está instalado en el servidor") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError("La conversión tardó demasiado") from None
    if r.returncode != 0:
        ultima = (r.stderr.strip().splitlines() or ["sin detalles"])[-1]
        raise RuntimeError("ffmpeg falló: " + ultima[:200])
    return r.stdout


def sondear(ruta):
    """Duración y códecs del fichero, con ffprobe."""
    salida = ejecutar([_bin("ffprobe"), "-v", "error", "-show_entries",
                       "format=duration:stream=codec_type,codec_name,pix_fmt",
                       "-of", "json", ruta], 60)
    datos = json.loads(salida or "{}")
    flujos = datos.get("streams", [])
    v = next((s for s in flujos if s.get("codec_type") == "video"), None)
    a = next((s for s in flujos if s.get("codec_type") == "audio"), None)
    if not v:
        raise RuntimeError("El fichero no contiene vídeo")
    duracion = float((datos.get("format") or {}).get("duration") or 0) or None
    return {"duracion": duracion, "vcodec": v.get("codec_name"), "pix_fmt": v.get("pix_fmt"),
            "acodec": a.get("codec_name") if a else None}


def procesar(vid):
    """Convierte el original a MP4 reproducible. Si ya es H.264/AAC en yuv420p solo lo reempaqueta
    (con la información de salto al principio); si no, lo recodifica."""
    meta = _meta(vid)
    if not meta or meta.get("estado") != "procesando":
        return
    origen = _ruta(vid, ".orig" + meta["ext"])
    destino, tmp = _ruta(vid, ".mp4"), _ruta(vid, ".tmp.mp4")
    try:
        info = sondear(origen)
        copiar = (info["vcodec"] == "h264" and info["pix_fmt"] == "yuv420p"
                  and info["acodec"] in (None, "aac"))
        codec = (["-c", "copy"] if copiar else
                 ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
                  "-c:a", "aac", "-b:a", "128k", "-threads", "2"])
        ejecutar([_bin("ffmpeg"), "-y", "-v", "error", "-i", origen, "-map", "0:v:0", "-map", "0:a:0?"]
                 + codec + ["-movflags", "+faststart", tmp], 3600)
        if _meta(vid) is None:            # lo borraron mientras se convertía
            _borrar_ficheros(vid)
            return
        os.replace(tmp, destino)
        os.remove(origen)
        meta.update(estado="listo", duracion=info["duracion"], tamano=os.path.getsize(destino),
                    modo="copia" if copiar else "recodificado", error=None)
    except (RuntimeError, OSError, ValueError) as e:
        log.error("Vídeo %s: %s", vid, e)
        _borrar_ficheros(vid)             # no dejar originales inservibles ocupando disco
        meta.update(estado="error", error=str(e)[:300])
        _guardar_meta(vid, meta)
        return
    _guardar_meta(vid, meta)
    # Recién convertido: se analiza el elixir sin que haya que pedirlo (va detrás en la misma cola).
    from web import analisis   # importación diferida: analisis importa este módulo
    analisis.pedir(vid)


def reanudar():
    """Al arrancar: retoma las conversiones que quedaron a medias por un reinicio."""
    d = dir_videos()
    if not os.path.isdir(d):
        return
    for nombre in sorted(os.listdir(d)):
        vid = nombre[:-5]
        if not nombre.endswith(".json") or not ID_RE.match(vid):
            continue
        meta = _meta(vid)
        if not meta or meta.get("estado") != "procesando":
            continue
        if os.path.exists(_ruta(vid, ".orig" + meta.get("ext", ""))):
            COLA.put(vid)
        else:
            meta.update(estado="error", error="Subida interrumpida")
            _guardar_meta(vid, meta)


def _bucle():
    while True:
        trabajo = COLA.get()
        if trabajo is PARAR:
            return
        try:
            if isinstance(trabajo, tuple) and trabajo[0] == "analizar":
                from web import analisis   # importación diferida: analisis importa este módulo
                analisis.analizar(trabajo[1])
            else:
                procesar(trabajo)
        except Exception:  # nunca debe tumbar el hilo
            log.exception("Fallo inesperado en el trabajo %s", trabajo)


def iniciar():
    """Arranca el hilo que convierte vídeos (uno a la vez, para no saturar la CPU)."""
    global _iniciado
    if _iniciado:
        return
    _iniciado = True
    reanudar()
    threading.Thread(target=_bucle, name="videos", daemon=True).start()


# --- rutas ------------------------------------------------------------------

def origen_ok():
    """Una web ajena no debe poder usar tu sesión para subir o borrar."""
    origen = request.headers.get("Origin")
    if origen:
        return urlparse(origen).netloc == request.host
    return request.headers.get("Sec-Fetch-Site", "same-origin") != "cross-site"


def _meta_o_404(vid):
    meta = _meta(vid) if ID_RE.match(vid) else None
    if not meta:
        abort(404)
    return meta


@bp.route("/api/videos", methods=["POST"])
def subir():
    if not origen_ok():
        abort(403)
    f = request.files.get("video")
    if not f or not f.filename:
        return jsonify(error="Falta el fichero de vídeo"), 400
    ext = os.path.splitext(f.filename)[1].lower()
    if ext not in EXTENSIONES:
        return jsonify(error="Formato no admitido (usa " + ", ".join(sorted(EXTENSIONES)) + ")"), 400
    vid = uuid.uuid4().hex
    origen = _ruta(vid, ".orig" + ext)
    try:
        os.makedirs(dir_videos(), exist_ok=True)
        f.save(origen)
        meta = {"id": vid, "nombre": os.path.basename(f.filename)[:200], "ext": ext,
                "estado": "procesando", "tamano": os.path.getsize(origen),
                "duracion": None, "modo": None, "error": None}
        _guardar_meta(vid, meta)
    except OSError as e:
        log.error("No se pudo guardar el vídeo: %s", e)
        _borrar_ficheros(vid)
        return jsonify(error="No se pudo guardar el vídeo en el servidor"), 507
    COLA.put(vid)
    return jsonify(_publica(meta)), 202


@bp.route("/api/videos/<vid>")
def estado(vid):
    return jsonify(_publica(_meta_o_404(vid)))


@bp.route("/api/videos/<vid>", methods=["DELETE"])
def borrar(vid):
    if not origen_ok():
        abort(403)
    _meta_o_404(vid)
    _borrar_ficheros(vid)
    return "", 204


@bp.route("/videos/<vid>.mp4")
def ver(vid):
    meta = _meta_o_404(vid)
    if meta.get("estado") != "listo":
        abort(404)
    resp = send_from_directory(dir_videos(), vid + ".mp4", mimetype="video/mp4", conditional=True)
    resp.headers["Cache-Control"] = "private, max-age=3600"
    return resp


@bp.app_errorhandler(413)
def demasiado_grande(_e):
    return jsonify(error="El vídeo supera el tamaño máximo permitido"), 413


def init_app(app):
    mb = int(os.environ.get("MAX_VIDEO_MB", "1024"))
    app.config["MAX_CONTENT_LENGTH"] = mb * 1024 * 1024
    app.register_blueprint(bp)
