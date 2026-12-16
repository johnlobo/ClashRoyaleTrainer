"""Recolector: una pasada completa sobre las cuentas configuradas.

Descarga perfil y battlelog de cada cuenta, los normaliza y los guarda en la app
'crtrainer' de LoboBase (PocketBase) con la cuenta de servicio. Las batallas ya
existentes se omiten gracias al índice único. Pensado para ejecutarse cada
30-60 minutos (el historial de la API es corto).

Variables de entorno:
  CR_API_TOKEN       token de la API de Clash Royale (clave ligada a la IP del VPS)
  PB_URL             URL de la app (por defecto la de crtrainer)
  COLECTOR_EMAIL     cuenta de servicio 'colectores'
  COLECTOR_PASSWORD
  CR_ACCOUNTS        etiquetas separadas por comas (por defecto las dos cuentas)
"""

import datetime
import logging
import os
import sys

from cr import cr_api
from cr.parse import parse_battle, parse_profile
from cr.pb import PocketBase, PBError

DEFAULT_PB_URL = "https://crtrainer.apps.vps1.digitalpartners.es"
DEFAULT_ACCOUNTS = "#JJVPYYU,#R9JYY2GR"

log = logging.getLogger("colector")


def _accounts():
    raw = os.environ.get("CR_ACCOUNTS", DEFAULT_ACCOUNTS)
    return [t.strip() for t in raw.split(",") if t.strip()]


def collect_account(pb, tag):
    """Procesa una cuenta. Devuelve (creadas, duplicadas)."""
    perfil = cr_api.get_player(tag)
    pb.create_profile(parse_profile(perfil))

    batallas = cr_api.get_battlelog(tag)
    creadas = duplicadas = 0
    for b in batallas:
        estado = pb.create_battle(parse_battle(b, perfil.get("tag", tag)))
        if estado == "creada":
            creadas += 1
        else:
            duplicadas += 1
    log.info("%s: %d batallas nuevas, %d ya estaban", tag, creadas, duplicadas)
    return creadas, duplicadas


def run():
    """Una pasada completa. Devuelve un resumen para /status y para main().

    {"inicio", "fin", "ok", "error", "cuentas": {tag: {"nuevas", "duplicadas", "error"}}}
    """
    resumen = {"inicio": _ahora(), "fin": None, "ok": False, "error": None, "cuentas": {}}

    pb_url = os.environ.get("PB_URL", DEFAULT_PB_URL)
    email = os.environ.get("COLECTOR_EMAIL")
    password = os.environ.get("COLECTOR_PASSWORD")
    if not email or not password:
        resumen["error"] = "Faltan COLECTOR_EMAIL o COLECTOR_PASSWORD"
        log.error("%s", resumen["error"])
        resumen["fin"] = _ahora()
        return resumen

    pb = PocketBase(pb_url)
    try:
        pb.login_colector(email, password)
    except PBError as e:
        resumen["error"] = str(e)
        log.error("%s", e)
        resumen["fin"] = _ahora()
        return resumen

    for tag in _accounts():
        cuenta = {"nuevas": 0, "duplicadas": 0, "error": None}
        try:
            cuenta["nuevas"], cuenta["duplicadas"] = collect_account(pb, tag)
        except (cr_api.CRError, PBError) as e:
            # Un fallo en una cuenta no impide las demás; se reintenta en la
            # siguiente pasada. No se pierden datos: nada se borra.
            cuenta["error"] = str(e)
            log.error("Cuenta %s: %s", tag, e)
        resumen["cuentas"][tag] = cuenta

    resumen["ok"] = all(c["error"] is None for c in resumen["cuentas"].values())
    resumen["fin"] = _ahora()
    log.info("Pasada completa: %d batallas nuevas en total",
             sum(c["nuevas"] for c in resumen["cuentas"].values()))
    return resumen


def _ahora():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    r = run()
    if r["error"]:
        return 2
    return 0 if r["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
