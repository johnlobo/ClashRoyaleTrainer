"""Análisis de elixir de un vídeo de partida (fase 2b, primera entrega).

Lee de cada fotograma (2 por segundo) la barra de elixir de los dos jugadores. En una repetición
del juego se ven las dos: arriba la del rival y abajo la tuya; en una grabación en directo solo
la tuya. El resultado es una serie [t, yo, rival] (elixir 0-10, o null si no se ve) que se guarda
junto al vídeo como <id>.analisis.json. Las métricas por partida las calcula el navegador, que es
quien conoce los tramos de cada partida dentro del vídeo.

Calibración: posiciones medidas en una repetición y en grabaciones en directo de Android a 864x1920
(tu barra está en distinto sitio en cada una). Se aplican a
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

VERSION = 2          # 2: calibración propia para grabaciones en directo (la 1 las leía mal)
FPS = 2
# Vídeo de referencia escalado: 432x960 (la mitad de 864x1920). Se extraen franjas de 3 filas a
# todo lo ancho: arriba la barra del rival (solo existe en repeticiones) y abajo la tuya.
ANCHO, ALTO = 432, 960
FILA_RIVAL, FILA_YO = 65, 941     # filas centrales: 61-73 y 934-949 en los dos tipos de vídeo
ALTO_FRANJA = 3
# Tramo horizontal de cada barra [x0, x1): la tuya cambia de sitio entre repetición y directo
# (en directo la gota con el número va a su izquierda).
BARRA_RIVAL = (40, 418)
BARRA_YO = {"repeticion": (40, 418), "directo": (119, 416)}
# Gota con el número de elixir, a la izquierda de cada barra: está siempre en pantalla durante la
# partida, así que «gota sin relleno» es 0 de elixir y «ni gota ni relleno» es otra pantalla.
GOTA_RIVAL = (18, 34)
GOTA_YO = {"repeticion": (18, 34), "directo": (95, 115)}
PROPORCION = ALTO / ANCHO
TOLERANCIA = 0.015   # 864x1920, 1080x2400, 720x1600 (20:9) sí; 1080x2340 (19,5:9) no


def es_magenta(r, g, b):
    return r > 190 and b > 190 and g < 200


# Fracción mínima de columnas magenta entre el inicio de la barra del rival y su final. Solo se exige
# arriba: ahí, en una partida en directo, está el nombre del rival en letras rosas. Tu barra no tiene
# texto encima y en directo lleva separadores entre unidades, así que no llegaría a este umbral.
CONTINUIDAD_RIVAL = 0.8


def leer_barra(franja, x0, x1, continuidad=0.0):
    """Elixir (0-10) de una franja de ALTO_FRANJA filas RGB de ANCHO píxeles, mirando [x0, x1),
    o None si no hay barra.

    Toma la columna magenta más a la derecha (presente en la mayoría de filas). Con `continuidad`,
    además exige que esa fracción de columnas desde x0 hasta ella sea magenta: así unas letras
    rosas no se confunden con una barra.
    """
    columnas = []
    for x in range(x0, x1):
        n = 0
        for f in range(ALTO_FRANJA):
            i = (f * ANCHO + x) * 3
            if es_magenta(franja[i], franja[i + 1], franja[i + 2]):
                n += 1
        columnas.append(n * 2 > ALTO_FRANJA)
    if not any(columnas):
        return None
    ultimo = max(i for i, c in enumerate(columnas) if c)
    if continuidad and sum(columnas[:ultimo + 1]) < continuidad * (ultimo + 1):
        return None
    return round(min(10.0, 10.0 * (ultimo + 1) / (x1 - x0)), 1)


def hay_gota(franja, x0, x1):
    """¿Hay magenta en la mayoría de columnas de [x0, x1)? (la gota del número de elixir)"""
    n = 0
    for x in range(x0, x1):
        filas = sum(1 for f in range(ALTO_FRANJA)
                    if es_magenta(*franja[(f * ANCHO + x) * 3:(f * ANCHO + x) * 3 + 3]))
        if filas * 2 > ALTO_FRANJA:
            n += 1
    return n * 2 > (x1 - x0)


def con_cero(valor, franja, gota):
    return 0.0 if valor is None and hay_gota(franja, *gota) else valor


def leer_fotogramas(datos):
    """Bytes rgb24 de ffmpeg (cada fotograma: franja del rival encima de la tuya) -> (serie, repeticion).

    Primero decide para todo el vídeo si es una repetición (se ve la barra del rival en la mayoría
    de fotogramas) y con eso elige dónde está tu barra.
    """
    tam = ANCHO * ALTO_FRANJA * 3
    frames = [(datos[k * 2 * tam:k * 2 * tam + tam], datos[k * 2 * tam + tam:(k + 1) * 2 * tam])
              for k in range(len(datos) // (2 * tam))]
    rivales = [leer_barra(arriba, *BARRA_RIVAL, continuidad=CONTINUIDAD_RIVAL) for arriba, _ in frames]
    yo_rep = [leer_barra(abajo, *BARRA_YO["repeticion"]) for _, abajo in frames]
    repeticion = es_repeticion([[0, y, r] for y, r in zip(yo_rep, rivales)])
    modo = "repeticion" if repeticion else "directo"
    yo = yo_rep if repeticion else [leer_barra(abajo, *BARRA_YO["directo"]) for _, abajo in frames]
    yo = [con_cero(v, abajo, GOTA_YO[modo]) for v, (_, abajo) in zip(yo, frames)]
    if repeticion:
        rivales = [con_cero(v, arriba, GOTA_RIVAL) for v, (arriba, _) in zip(rivales, frames)]
    else:
        rivales = [None] * len(frames)
    serie = [[round(k / FPS, 2), yo[k], rivales[k]] for k in range(len(frames))]
    return serie, repeticion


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
    """Ejecuta ffmpeg y devuelve los bytes de las franjas (rival y tuya, apiladas) a todo lo ancho."""
    y_r = FILA_RIVAL - ALTO_FRANJA // 2
    y_y = FILA_YO - ALTO_FRANJA // 2
    filtro = ("[0:v]fps=%d,scale=%d:%d,split[a][b];"
              "[a]crop=%d:%d:0:%d[r];[b]crop=%d:%d:0:%d[y];[r][y]vstack,format=rgb24"
              % (FPS, ANCHO, ALTO, ANCHO, ALTO_FRANJA, y_r, ANCHO, ALTO_FRANJA, y_y))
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
        serie, repeticion = leer_fotogramas(extraer(ruta))
        if not any(s[1] is not None for s in serie):
            raise RuntimeError("No se encontró la barra de elixir en el vídeo. ¿Es una partida "
                               "grabada en vertical, sin recortar?")
        resultado = {"version": VERSION, "estado": "listo", "error": None, "fps": FPS,
                     "repeticion": repeticion, "serie": serie}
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
