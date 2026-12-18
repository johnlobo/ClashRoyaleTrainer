"""Análisis de elixir de un vídeo de partida (fase 2b, primera entrega).

Lee de cada fotograma (2 por segundo) la barra de elixir de los dos jugadores. En una repetición
del juego se ven las dos: arriba la del rival y abajo la tuya; en una grabación en directo solo
la tuya. El resultado es una serie [t, yo, rival] (elixir 0-10, o null si no se ve) que se guarda
junto al vídeo como <id>.analisis.json. Las métricas por partida las calcula el navegador, que es
quien conoce los tramos de cada partida dentro del vídeo.

Calibración: posiciones medidas en una repetición grabada en Android a 864x1920. Se aplican a
cualquier vídeo con la misma proporción (escalándolo a 432x960); otras proporciones se rechazan
con un mensaje claro en vez de dar números inventados.

Sin numpy: ffmpeg recorta solo tres filas de cada barra y Python cuenta píxeles.
"""

import json
import logging
import os

from flask import Blueprint, abort, jsonify

from web import videos

log = logging.getLogger("analisis")
bp = Blueprint("analisis", __name__)

VERSION = 1
FPS = 2
# Vídeo de referencia escalado: 432x960 (la mitad de 864x1920).
ANCHO, ALTO = 432, 960
X0, X1 = 40, 418                  # extremos de las barras (80 y 835 en 864x1920)
FILAS = {"rival": 65, "yo": 939}  # fila central de cada barra (130 y 1878)
ALTO_FRANJA = 3
PROPORCION = ALTO / ANCHO
TOLERANCIA = 0.015   # 864x1920, 1080x2400, 720x1600 (20:9) sí; 1080x2340 (19,5:9) no


def es_magenta(r, g, b):
    return r > 190 and b > 190 and g < 200


def leer_barra(franja, ancho):
    """Elixir (0-10) de una franja de ALTO_FRANJA filas RGB, o None si no hay barra.

    Toma el píxel magenta más a la derecha presente en la mayoría de las filas.
    """
    ultimo = -1
    for x in range(ancho):
        n = 0
        for f in range(ALTO_FRANJA):
            i = (f * ancho + x) * 3
            if es_magenta(franja[i], franja[i + 1], franja[i + 2]):
                n += 1
        if n * 2 > ALTO_FRANJA:
            ultimo = x
    if ultimo < 0:
        return None
    return round(min(10.0, 10.0 * (ultimo + 1) / ancho), 1)


def leer_fotogramas(datos):
    """Bytes rgb24 de ffmpeg (cada fotograma: franja del rival encima de la tuya) -> serie."""
    ancho = X1 - X0
    tam = ancho * ALTO_FRANJA * 3
    serie = []
    for k in range(len(datos) // (2 * tam)):
        base = k * 2 * tam
        rival = leer_barra(datos[base:base + tam], ancho)
        yo = leer_barra(datos[base + tam:base + 2 * tam], ancho)
        serie.append([round(k / FPS, 2), yo, rival])
    return serie


def comprobar_proporcion(ancho, alto):
    if not ancho or not alto:
        raise RuntimeError("No se pudo leer el tamaño del vídeo")
    p = alto / ancho
    if abs(p - PROPORCION) / PROPORCION > TOLERANCIA:
        raise RuntimeError(
            "Este vídeo es de %dx%d. El análisis solo está calibrado para pantallas con la "
            "proporción de tu móvil (864x1920, vertical)." % (ancho, alto))


def es_repeticion(serie):
    """En una repetición se ve la barra del rival en la mayoría de fotogramas con partida."""
    con_partida = [s for s in serie if s[1] is not None or s[2] is not None]
    if not con_partida:
        return False
    return sum(1 for s in con_partida if s[2] is not None) >= 0.5 * len(con_partida)


def tamano(ruta):
    salida = videos.ejecutar([videos._bin("ffprobe"), "-v", "error", "-select_streams", "v:0",
                              "-show_entries", "stream=width,height", "-of", "json", ruta], 60)
    s = (json.loads(salida or "{}").get("streams") or [{}])[0]
    return s.get("width"), s.get("height")


def extraer(ruta):
    """Ejecuta ffmpeg y devuelve los bytes de las franjas (rival y tuya, apiladas)."""
    ancho = X1 - X0
    y_r = FILAS["rival"] - ALTO_FRANJA // 2
    y_y = FILAS["yo"] - ALTO_FRANJA // 2
    filtro = ("[0:v]fps=%d,scale=%d:%d,split[a][b];"
              "[a]crop=%d:%d:%d:%d[r];[b]crop=%d:%d:%d:%d[y];[r][y]vstack,format=rgb24"
              % (FPS, ANCHO, ALTO, ancho, ALTO_FRANJA, X0, y_r, ancho, ALTO_FRANJA, X0, y_y))
    return ejecutar_binario([videos._bin("ffmpeg"), "-v", "error", "-i", ruta, "-filter_complex",
                             filtro, "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], 1800)


def ejecutar_binario(cmd, timeout):
    """Como videos.ejecutar pero devolviendo bytes. Punto de sustitución en los tests."""
    import subprocess
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=timeout)
    except FileNotFoundError:
        raise RuntimeError("ffmpeg no está instalado en el servidor") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError("El análisis tardó demasiado") from None
    if r.returncode != 0:
        ultima = (r.stderr.decode("utf-8", "replace").strip().splitlines() or ["sin detalles"])[-1]
        raise RuntimeError("ffmpeg falló: " + ultima[:200])
    return r.stdout


# --- estado en disco ----------------------------------------------------------------

def _ruta(vid):
    return videos._ruta(vid, ".analisis.json")


def leer(vid):
    try:
        with open(_ruta(vid), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _guardar(vid, datos):
    tmp = _ruta(vid) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(datos, f, separators=(",", ":"))
    os.replace(tmp, _ruta(vid))


def analizar(vid):
    meta = videos._meta(vid)
    if not meta or meta.get("estado") != "listo":
        return
    ruta = videos._ruta(vid, ".mp4")
    try:
        ancho, alto = tamano(ruta)
        comprobar_proporcion(ancho, alto)
        serie = leer_fotogramas(extraer(ruta))
        if not any(s[1] is not None for s in serie):
            raise RuntimeError("No se encontró la barra de elixir en el vídeo. ¿Es una partida "
                               "grabada en vertical, sin recortar?")
        resultado = {"version": VERSION, "estado": "listo", "error": None, "fps": FPS,
                     "repeticion": es_repeticion(serie), "serie": serie}
    except (RuntimeError, OSError, ValueError) as e:
        log.error("Análisis de %s: %s", vid, e)
        resultado = {"version": VERSION, "estado": "error", "error": str(e)[:300]}
    if videos._meta(vid) is None:          # lo borraron mientras se analizaba
        try:
            os.remove(_ruta(vid))
        except OSError:
            pass
        return
    _guardar(vid, resultado)


def reanudar():
    """Al arrancar: un análisis que quedó a medias por un reinicio se marca como error."""
    d = videos.dir_videos()
    if not os.path.isdir(d):
        return
    for nombre in os.listdir(d):
        if nombre.endswith(".analisis.json"):
            vid = nombre[: -len(".analisis.json")]
            a = leer(vid)
            if a and a.get("estado") == "procesando":
                _guardar(vid, {"version": VERSION, "estado": "error",
                               "error": "Interrumpido por un reinicio; vuelve a lanzarlo."})


# --- rutas --------------------------------------------------------------------------

@bp.route("/api/videos/<vid>/analisis")
def ver(vid):
    videos._meta_o_404(vid)
    a = leer(vid)
    if a is None:
        return jsonify(estado="sin_analizar")     # estado normal, no un error
    return jsonify(a)


def pedir(vid):
    """Encola el análisis de un vídeo listo (si no está ya en marcha). Devuelve False si ya lo estaba."""
    a = leer(vid)
    if a and a.get("estado") == "procesando":
        return False
    _guardar(vid, {"version": VERSION, "estado": "procesando", "error": None})
    videos.COLA.put(("analizar", vid))
    return True


@bp.route("/api/videos/<vid>/analisis", methods=["POST"])
def lanzar(vid):
    if not videos.origen_ok():
        abort(403)
    meta = videos._meta_o_404(vid)
    if meta.get("estado") != "listo":
        return jsonify(error="El vídeo aún no está listo"), 409
    pedir(vid)
    return jsonify(estado="procesando"), 202
