"""Servidor único: sirve el panel web y ejecuta el recolector en segundo plano.

Un solo proceso, un solo contenedor:
  - Flask sirve los ficheros estáticos de web/static y expone /config.json y /healthz.
  - Un hilo ejecuta cr.collect cada CR_INTERVAL_MIN minutos.

El panel lee los datos desde el navegador con el login de LoboBase (Rauthy), por eso
el servidor no necesita leer la base de datos ni conocer las credenciales del usuario.
PB_URL se expone al navegador en /config.json (no es secreto).
"""

import logging
import os
import threading
import time

from flask import Flask, jsonify, send_from_directory

from cr import collect, cr_api
from web import videos

STATIC = os.path.join(os.path.dirname(__file__), "static")
PB_URL = os.environ.get("PB_URL", collect.DEFAULT_PB_URL)
INTERVAL_MIN = int(os.environ.get("CR_INTERVAL_MIN", "45"))

log = logging.getLogger("web")
app = Flask(__name__, static_folder=None)
videos.init_app(app)     # biblioteca de vídeos (fase 2)

# Catálogo de cartas (iconos) para el panel: se pide a la API una vez y se cachea.
CARTAS_TTL = 24 * 3600      # el catálogo casi no cambia
CARTAS_REINTENTO = 300      # si la API falla teniendo caché, no insistir en cada petición
CARTAS = {"datos": None, "hasta": 0.0}
_cartas_lock = threading.Lock()
ICONOS = "https://api-assets.clashroyale.com/"

# Resumen de la última pasada del recolector (en memoria; se pierde al reiniciar).
ESTADO = {"ultima": None, "arranque": None}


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
    })


@app.route("/<path:path>")
def static_files(path):
    return send_from_directory(STATIC, path)


def collector_loop():
    """Ejecuta una pasada al arrancar y luego cada INTERVAL_MIN minutos.

    Un fallo en una pasada no detiene el bucle: se registra y se reintenta.
    """
    while True:
        try:
            ESTADO["ultima"] = collect.run()
        except Exception as e:  # nunca debe tumbar el hilo
            log.exception("Fallo inesperado en la pasada del recolector: %s", e)
            ESTADO["ultima"] = {"inicio": collect._ahora(), "fin": collect._ahora(),
                                "ok": False, "error": "Fallo inesperado: %s" % type(e).__name__,
                                "cuentas": {}}
        time.sleep(INTERVAL_MIN * 60)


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
    videos.iniciar()
    port = int(os.environ.get("PORT", "8080"))
    app.run(host="0.0.0.0", port=port, threaded=True)
