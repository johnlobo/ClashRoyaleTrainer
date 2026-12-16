"""Cliente mínimo de la API oficial de Clash Royale.

Solo biblioteca estándar. El token se lee de CR_API_TOKEN; nunca se registra.
Confirmado contra api.clashroyale.com/v1 el 2026-12-15:
  GET /players/%23TAG            -> perfil
  GET /players/%23TAG/battlelog  -> últimas ~30 batallas
  GET /cards                     -> catálogo de cartas (id, nombre, iconUrls)
La etiqueta (#TAG) se codifica como %23TAG. La clave va ligada a una IP.
"""

import json
import os
import urllib.parse
import urllib.request

BASE = "https://api.clashroyale.com/v1"


class CRError(Exception):
    pass


def _token():
    t = os.environ.get("CR_API_TOKEN", "")
    if not t:
        raise CRError("CR_API_TOKEN no está definida en el entorno")
    return t


def _get(path, timeout=30):
    url = BASE + path
    req = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + _token(),
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        # No se incluye el cuerpo por si trae detalles; se da el código y la ruta.
        raise CRError("HTTP %s al pedir %s" % (e.code, path)) from None
    except urllib.error.URLError as e:
        raise CRError("Sin conexión con la API de Clash Royale: %s" % e.reason) from None


def _tag_path(tag):
    # "#JJVPYYU" o "JJVPYYU" -> "%23JJVPYYU"
    tag = tag.strip()
    if not tag.startswith("#"):
        tag = "#" + tag
    return urllib.parse.quote(tag, safe="")


def get_player(tag):
    return _get("/players/" + _tag_path(tag))


def get_battlelog(tag):
    return _get("/players/" + _tag_path(tag) + "/battlelog")


def get_cards():
    return _get("/cards")
