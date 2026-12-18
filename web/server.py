"""Servidor único: sirve el panel web y ejecuta el recolector en segundo plano.

Un solo proceso, un solo contenedor:
  - Flask sirve los ficheros estáticos de web/static y expone /config.json y /healthz.
  - Un hilo ejecuta cr.collect cada CR_INTERVAL_MIN minutos, o antes si se pide desde la web
    (POST /api/recolectar despierta a ese mismo hilo: nunca hay dos lecturas a la vez).

El panel lee los datos desde el navegador con el login de LoboBase (Rauthy), por eso
el servidor no necesita leer la base de datos ni conocer las credenciales del usuario.
PB_URL se expone al navegador en /config.json (no es secreto).
"""

import logging
import math
import os
import threading
import time

from flask import Flask, abort, jsonify, send_from_directory

from cr import collect, cr_api
from web import analisis, videos

STATIC = os.path.join(os.path.dirname(__file__), "static")
PB_URL = os.environ.get("PB_URL", collect.DEFAULT_PB_URL)
INTERVAL_MIN = int(os.environ.get("CR_INTERVAL_MIN", "45"))
COOLDOWN_S = int(os.environ.get("CR_COOLDOWN_S", "30"))   # mínimo entre el final de una lectura y una petición manual

log = logging.getLogger("web")
app = Flask(__name__, static_folder=None)
videos.init_app(app)     # biblioteca de vídeos (fase 2)
app.register_blueprint(analisis.bp)   # análisis de elixir (fase 2b)

# Catálogo de cartas (iconos) para el panel: se pide a la API una vez y se cachea.
CARTAS_TTL = 24 * 3600      # el catálogo casi no cambia
CARTAS_REINTENTO = 300      # si la API falla teniendo caché, no insistir en cada petición
CARTAS = {"datos": None, "hasta": 0.0}
_cartas_lock = threading.Lock()
ICONOS = "https://api-assets.clashroyale.com/"

# Estado del recolector (en memoria; se pierde al reiniciar).
ESTADO = {"ultima": None, "arranque": None, "en_curso": False, "pendiente": False,
          "pasadas": 0, "proxima": None, "fin_epoch": 0.0}
_estado_lock = threading.Lock()
DESPERTAR = threading.Event()    # una petición manual despierta al bucle antes de que toque
_PARAR = threading.Event()       # solo para los tests


@app.route("/")
def index():
    return send_from_directory(STATIC, "index.html")


@app.route("/config.json")
def config():
    # Datos públicos que el navegador necesita para hablar con PocketBase.
    return jsonify({"pbUrl": PB_URL})


@app.route("/healthz")
def healthz():
    return "ok", 200


def _cartas_compactas():
    """Catálogo mínimo por id: n=nombre, i=icono, e=icono de evolución, h=icono de héroe."""
    def url(u):
        return u if isinstance(u, str) and u.startswith(ICONOS) else None

    out = {}
    for c in cr_api.get_cards().get("items", []):
        iconos = c.get("iconUrls") or {}
        out[str(c["id"])] = {"n": c.get("name"), "i": url(iconos.get("medium")),
                             "e": url(iconos.get("evolutionMedium")),
                             "h": url(iconos.get("heroMedium"))}
    return out


@app.route("/cartas.json")
def cartas():
    ahora = time.time()
    with _cartas_lock:
        if CARTAS["datos"] is None or ahora > CARTAS["hasta"]:
            try:
                CARTAS["datos"] = _cartas_compactas()
                CARTAS["hasta"] = ahora + CARTAS_TTL
            except cr_api.CRError as e:
                log.error("No se pudo obtener el catálogo de cartas: %s", e)
                if CARTAS["datos"] is None:
                    return jsonify({}), 502     # el panel cae a nombres sin icono
                CARTAS["hasta"] = ahora + CARTAS_REINTENTO   # sirve la copia antigua
        datos = CARTAS["datos"]
    resp = jsonify(datos)
    resp.headers["Cache-Control"] = "private, max-age=3600"
    return resp


@app.route("/status")
def status():
    """Estado del recolector: última pasada y resultado por cuenta.

    No expone credenciales ni datos de batallas; solo contadores y mensajes de error.
    """
    ultima = ESTADO["ultima"]
    return jsonify({
        "intervalo_min": INTERVAL_MIN,
        "recolector_activo": ESTADO["arranque"] is not None,
        "arranque": ESTADO["arranque"],
        "ultima_pasada": ultima,
        "sana": bool(ultima and ultima["ok"]),
        "en_curso": ESTADO["en_curso"] or ESTADO["pendiente"],
        "pasadas": ESTADO["pasadas"],                 # sube en 1 al terminar cada lectura
        "proxima_pasada": ESTADO["proxima"],
    })


@app.route("/api/recolectar", methods=["POST"])
def recolectar():
    """Pide una lectura de batallas ya, sin esperar al ciclo. Devuelve 202 enseguida: el trabajo
    lo hace el hilo del recolector y el estado se consulta en /status."""
    if not videos.origen_ok():
        abort(403)
    if ESTADO["arranque"] is None:
        return jsonify(error="El recolector no está activo en este servidor"), 409
    with _estado_lock:
        if ESTADO["en_curso"] or ESTADO["pendiente"]:
            return jsonify(ya_en_curso=True), 202
        espera = COOLDOWN_S - (time.time() - ESTADO["fin_epoch"])
        if espera > 0:
            n = math.ceil(espera)
            resp = jsonify(error="Se acaba de leer; espera %d s para volver a pedirlo." % n, reintentar_en=n)
            resp.status_code = 429
            resp.headers["Retry-After"] = str(n)
            return resp
        ESTADO["pendiente"] = True
        DESPERTAR.set()
    return jsonify(ya_en_curso=False), 202


@app.route("/<path:path>")
def static_files(path):
    return send_from_directory(STATIC, path)


def _pasada():
    """Una lectura completa, registrando su resultado en ESTADO."""
    with _estado_lock:
        ESTADO["en_curso"], ESTADO["pendiente"] = True, False
        DESPERTAR.clear()
    try:
        resumen = collect.run()
    except Exception as e:  # nunca debe tumbar el hilo
        log.exception("Fallo inesperado en la pasada del recolector: %s", e)
        resumen = {"inicio": collect._ahora(), "fin": collect._ahora(), "ok": False,
                   "error": "Fallo inesperado: %s" % type(e).__name__, "cuentas": {}}
    ahora = time.time()
    with _estado_lock:
        ESTADO.update(ultima=resumen, en_curso=False, pasadas=ESTADO["pasadas"] + 1, fin_epoch=ahora,
                      proxima=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ahora + INTERVAL_MIN * 60)))


def collector_loop():
    """Lee al arrancar y después cada INTERVAL_MIN minutos, o antes si se pide desde la web.

    Un fallo en una pasada no detiene el bucle: se registra y se reintenta.
    """
    primera = True
    while not _PARAR.is_set():
        if not primera:
            DESPERTAR.wait(INTERVAL_MIN * 60)
            if _PARAR.is_set():
                break
        primera = False
        _pasada()


def start_collector():
    if os.environ.get("CR_DISABLE_COLLECTOR") == "1":
        log.info("Recolector deshabilitado (CR_DISABLE_COLLECTOR=1)")
        return
    ESTADO["arranque"] = collect._ahora()
    t = threading.Thread(target=collector_loop, name="colector", daemon=True)
    t.start()
    log.info("Recolector en marcha, cada %d min", INTERVAL_MIN)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    start_collector()
    analisis.reanudar()
    videos.iniciar()
    port = int(os.environ.get("PORT", "8080"))
    app.run(host="0.0.0.0", port=port, threaded=True)
