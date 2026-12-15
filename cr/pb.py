"""Cliente mínimo de PocketBase para el recolector (solo biblioteca estándar).

Se autentica con la cuenta de servicio 'colectores' y crea registros. No usa el
superusuario: las reglas de la colección siguen aplicándose. Un intento de crear
una batalla ya existente (índice único sobre battle_key) se reconoce y se ignora.
"""

import json
import urllib.error
import urllib.request


class PBError(Exception):
    pass


class PocketBase:
    def __init__(self, base_url, timeout=30):
        self.base = base_url.rstrip("/")
        self.timeout = timeout
        self.token = None

    def _request(self, method, path, body=None, auth=True):
        url = self.base + path
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if auth and self.token:
            headers["Authorization"] = self.token
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                payload = json.loads(e.read().decode("utf-8"))
            except Exception:
                payload = {}
            return e.code, payload
        except urllib.error.URLError as e:
            raise PBError("Sin conexión con PocketBase: %s" % e.reason) from None

    def login_colector(self, email, password):
        code, data = self._request(
            "POST", "/api/collections/colectores/auth-with-password",
            {"identity": email, "password": password}, auth=False)
        if code != 200 or "token" not in data:
            raise PBError("Login de colector fallido (HTTP %s)" % code)
        self.token = data["token"]
        return self.token

    def create_battle(self, fila):
        """Crea una batalla. Devuelve 'creada', 'duplicada' o lanza PBError.

        El duplicado se reconoce de forma estricta: HTTP 400 con
        data.battle_key.code == 'validation_not_unique'. Cualquier otro 400 es error.
        """
        code, data = self._request("POST", "/api/collections/batallas/records", fila)
        if code == 200:
            return "creada"
        if code == 400:
            campo = (data.get("data") or {}).get("battle_key") or {}
            if campo.get("code") == "validation_not_unique":
                return "duplicada"
        raise PBError("No se pudo crear la batalla (HTTP %s): %s"
                      % (code, data.get("message", "")))

    def create_profile(self, fila):
        code, data = self._request("POST", "/api/collections/perfiles/records", fila)
        if code == 200:
            return "creada"
        raise PBError("No se pudo guardar el perfil (HTTP %s): %s"
                      % (code, data.get("message", "")))
