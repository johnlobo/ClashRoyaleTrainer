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


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    pb_url = os.environ.get("PB_URL", DEFAULT_PB_URL)
    email = os.environ.get("COLECTOR_EMAIL")
    password = os.environ.get("COLECTOR_PASSWORD")
    if not email or not password:
        log.error("Faltan COLECTOR_EMAIL o COLECTOR_PASSWORD")
        return 2

    pb = PocketBase(pb_url)
    try:
        pb.login_colector(email, password)
    except PBError as e:
        log.error("%s", e)
        return 2

    total_nuevas = 0
    fallo = False
    for tag in _accounts():
        try:
            creadas, _ = collect_account(pb, tag)
            total_nuevas += creadas
        except (cr_api.CRError, PBError) as e:
            # Un fallo en una cuenta no debe impedir las demás; se reintenta
            # en la siguiente pasada. No se pierden datos: nada se borra.
            log.error("Cuenta %s: %s", tag, e)
            fallo = True

    log.info("Pasada completa: %d batallas nuevas en total", total_nuevas)
    return 1 if fallo else 0


if __name__ == "__main__":
    sys.exit(main())
