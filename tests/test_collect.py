"""Tests del recolector, del cliente de PocketBase y de /status.

Todo con respuestas simuladas: no tocan la red ni la base de datos real.
"""

import json
import os

import pytest

from cr import collect, cr_api
from cr.pb import PocketBase, PBError

FIX = os.path.join(os.path.dirname(__file__), "fixtures")


def _load(name):
    with open(os.path.join(FIX, name), encoding="utf-8") as f:
        return json.load(f)


class FakePB:
    """PocketBase de mentira con la misma semántica de duplicados (battle_key única)."""
    claves = set()
    perfiles = []

    def __init__(self, url):
        pass

    def login_colector(self, email, password):
        return "token"

    def create_battle(self, fila):
        if fila["battle_key"] in FakePB.claves:
            return "duplicada"
        FakePB.claves.add(fila["battle_key"])
        return "creada"

    def create_profile(self, fila):
        FakePB.perfiles.append(fila)
        return "creada"


@pytest.fixture
def entorno(monkeypatch):
    FakePB.claves = set()
    FakePB.perfiles = []
    monkeypatch.setattr(collect, "PocketBase", FakePB)
    monkeypatch.setenv("COLECTOR_EMAIL", "c@example.test")
    monkeypatch.setenv("COLECTOR_PASSWORD", "x")
    monkeypatch.setenv("CR_ACCOUNTS", "#AAA00001")
    monkeypatch.setattr(cr_api, "get_player", lambda tag: _load("profile_sample.json"))
    monkeypatch.setattr(cr_api, "get_battlelog", lambda tag: _load("battlelog_sample.json"))


# --- run() ----------------------------------------------------------------

def test_run_guarda_y_la_segunda_pasada_no_duplica(entorno):
    n = len(_load("battlelog_sample.json"))
    r1 = collect.run()
    assert r1["ok"] and r1["error"] is None
    assert r1["cuentas"]["#AAA00001"] == {"nuevas": n, "duplicadas": 0, "error": None}

    r2 = collect.run()
    assert r2["ok"]
    assert r2["cuentas"]["#AAA00001"] == {"nuevas": 0, "duplicadas": n, "error": None}
    assert len(FakePB.claves) == n          # nada duplicado en la "base de datos"
    assert len(FakePB.perfiles) == 2        # una foto de perfil por pasada


def test_run_un_fallo_en_una_cuenta_no_para_las_demas(entorno, monkeypatch):
    monkeypatch.setenv("CR_ACCOUNTS", "#MALA,#AAA00001")

    def get_player(tag):
        if tag == "#MALA":
            raise cr_api.CRError("HTTP 404 al pedir /players/%23MALA")
        return _load("profile_sample.json")

    monkeypatch.setattr(cr_api, "get_player", get_player)
    r = collect.run()
    assert r["ok"] is False
    assert "404" in r["cuentas"]["#MALA"]["error"]
    assert r["cuentas"]["#AAA00001"]["error"] is None
    assert r["cuentas"]["#AAA00001"]["nuevas"] > 0   # la buena se procesó igualmente


def test_run_sin_credenciales_no_revienta(entorno, monkeypatch):
    monkeypatch.delenv("COLECTOR_PASSWORD")
    r = collect.run()
    assert r["ok"] is False and "COLECTOR" in r["error"]
    assert FakePB.claves == set()


def test_run_login_fallido(entorno, monkeypatch):
    def mal_login(self, email, password):
        raise PBError("Login de colector fallido (HTTP 400)")

    monkeypatch.setattr(FakePB, "login_colector", mal_login)
    r = collect.run()
    assert r["ok"] is False and "Login" in r["error"]


def test_resumen_no_contiene_credenciales(entorno, monkeypatch):
    monkeypatch.setenv("CR_API_TOKEN", "TOKEN-SECRETO-123")
    monkeypatch.setenv("COLECTOR_PASSWORD", "PASSWORD-SECRETA-456")
    texto = json.dumps(collect.run())
    assert "TOKEN-SECRETO-123" not in texto
    assert "PASSWORD-SECRETA-456" not in texto


# --- cliente PocketBase: reconocimiento estricto del duplicado -------------

def _pb_con_respuesta(monkeypatch, code, data):
    pb = PocketBase("https://pb.example.test")
    monkeypatch.setattr(pb, "_request", lambda *a, **k: (code, data))
    return pb


def test_create_battle_creada(monkeypatch):
    assert _pb_con_respuesta(monkeypatch, 200, {"id": "x"}).create_battle({}) == "creada"


def test_create_battle_duplicada_solo_si_battle_key_no_unica(monkeypatch):
    data = {"data": {"battle_key": {"code": "validation_not_unique"}}}
    assert _pb_con_respuesta(monkeypatch, 400, data).create_battle({}) == "duplicada"


def test_create_battle_otro_400_es_error(monkeypatch):
    # Un 400 por otro motivo (p. ej. campo obligatorio) NO debe tomarse por duplicado.
    data = {"message": "Failed", "data": {"resultado": {"code": "validation_required"}}}
    with pytest.raises(PBError):
        _pb_con_respuesta(monkeypatch, 400, data).create_battle({})


def test_create_battle_403_es_error(monkeypatch):
    with pytest.raises(PBError):
        _pb_con_respuesta(monkeypatch, 403, {"message": "forbidden"}).create_battle({})


# --- /status --------------------------------------------------------------

def test_status(entorno):
    from web import server

    cliente = server.app.test_client()
    server.ESTADO.update({"ultima": None, "arranque": None})
    r = cliente.get("/status").get_json()
    assert r["sana"] is False and r["ultima_pasada"] is None

    server.ESTADO["arranque"] = "2026-12-16T10:00:00Z"
    server.ESTADO["ultima"] = collect.run()
    r = cliente.get("/status").get_json()
    assert r["sana"] is True and r["recolector_activo"] is True
    assert r["ultima_pasada"]["cuentas"]["#AAA00001"]["nuevas"] > 0


# --- /cartas.json (catálogo de iconos) --------------------------------------

CATALOGO = {"items": [
    {"id": 26000017, "name": "Wizard", "iconUrls": {
        "medium": "https://api-assets.clashroyale.com/cards/300/a.png",
        "evolutionMedium": "https://api-assets.clashroyale.com/cardevolutions/300/a.png",
        "heroMedium": "https://evil.example.test/x.png"}},          # URL ajena: se descarta
    {"id": 26000000, "name": "Knight", "iconUrls": {"medium": "https://api-assets.clashroyale.com/cards/300/k.png"}},
]}


@pytest.fixture
def cartas_server(monkeypatch):
    from web import server
    server.CARTAS.update({"datos": None, "hasta": 0.0})
    llamadas = []

    def get_cards():
        llamadas.append(1)
        return CATALOGO

    monkeypatch.setattr(cr_api, "get_cards", get_cards)
    return server, server.app.test_client(), llamadas


def test_cartas_json_compacto_y_solo_iconos_de_supercell(cartas_server):
    _, cliente, _ = cartas_server
    d = cliente.get("/cartas.json").get_json()
    assert d["26000017"]["n"] == "Wizard"
    assert d["26000017"]["e"].endswith("cardevolutions/300/a.png")
    assert d["26000017"]["h"] is None          # URL fuera de api-assets.clashroyale.com
    assert d["26000000"]["e"] is None and d["26000000"]["i"].endswith("k.png")


def test_cartas_json_se_cachea(cartas_server):
    _, cliente, llamadas = cartas_server
    cliente.get("/cartas.json"); cliente.get("/cartas.json"); cliente.get("/cartas.json")
    assert len(llamadas) == 1


def test_cartas_json_sin_cache_y_api_caida_da_502_vacio(cartas_server, monkeypatch):
    server, cliente, _ = cartas_server

    def falla():
        raise cr_api.CRError("HTTP 503 al pedir /cards")

    monkeypatch.setattr(cr_api, "get_cards", falla)
    r = cliente.get("/cartas.json")
    assert r.status_code == 502 and r.get_json() == {}


def test_cartas_json_con_cache_y_api_caida_sirve_la_copia_antigua(cartas_server, monkeypatch):
    server, cliente, _ = cartas_server
    assert cliente.get("/cartas.json").status_code == 200
    server.CARTAS["hasta"] = 0.0               # caducada
    monkeypatch.setattr(cr_api, "get_cards",
                        lambda: (_ for _ in ()).throw(cr_api.CRError("caída")))
    r = cliente.get("/cartas.json")
    assert r.status_code == 200 and "26000017" in r.get_json()


# --- lectura manual (POST /api/recolectar) ----------------------------------

@pytest.fixture
def lector(monkeypatch):
    import time as _t
    from web import server
    server.ESTADO.update({"ultima": None, "arranque": "2026-12-17T10:00:00Z", "en_curso": False,
                          "pendiente": False, "pasadas": 0, "proxima": None, "fin_epoch": 0.0})
    server.DESPERTAR.clear()
    server._PARAR.clear()
    monkeypatch.setattr(server, "COOLDOWN_S", 30)
    return server, server.app.test_client(), _t


def test_recolectar_pide_una_lectura_y_despierta_al_bucle(lector):
    server, cliente, _ = lector
    r = cliente.post("/api/recolectar")
    assert r.status_code == 202 and r.get_json() == {"ya_en_curso": False}
    assert server.DESPERTAR.is_set() and server.ESTADO["pendiente"]
    assert cliente.get("/status").get_json()["en_curso"] is True


def test_recolectar_no_encola_dos_veces_ni_durante_una_lectura(lector):
    server, cliente, _ = lector
    cliente.post("/api/recolectar")
    assert cliente.post("/api/recolectar").get_json() == {"ya_en_curso": True}     # ya pedida
    server.ESTADO.update(pendiente=False, en_curso=True)
    server.DESPERTAR.clear()
    r = cliente.post("/api/recolectar")
    assert r.status_code == 202 and r.get_json() == {"ya_en_curso": True}          # leyendo ahora
    assert not server.DESPERTAR.is_set()


def test_recolectar_respeta_el_enfriamiento(lector):
    server, cliente, t = lector
    server.ESTADO["fin_epoch"] = t.time()                                          # acaba de leer
    r = cliente.post("/api/recolectar")
    assert r.status_code == 429 and 1 <= r.get_json()["reintentar_en"] <= 30
    assert int(r.headers["Retry-After"]) == r.get_json()["reintentar_en"]
    assert not server.DESPERTAR.is_set()
    server.ESTADO["fin_epoch"] = t.time() - 60                                     # ya pasó
    assert cliente.post("/api/recolectar").status_code == 202


def test_recolectar_sin_recolector_activo_da_409(lector):
    server, cliente, _ = lector
    server.ESTADO["arranque"] = None
    assert cliente.post("/api/recolectar").status_code == 409


def test_recolectar_rechaza_otros_origenes(lector):
    server, cliente, _ = lector
    assert cliente.post("/api/recolectar", headers={"Origin": "https://evil.example"}).status_code == 403
    assert cliente.post("/api/recolectar", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert not server.DESPERTAR.is_set()
    assert cliente.post("/api/recolectar", headers={"Origin": "http://localhost"}).status_code == 202


def test_pasada_registra_el_resultado(lector, monkeypatch):
    server, _, t = lector
    resumen = {"inicio": "a", "fin": "b", "ok": True, "error": None, "cuentas": {"#X": {"nuevas": 2, "duplicadas": 28, "error": None}}}
    monkeypatch.setattr(server.collect, "run", lambda: resumen)
    server._pasada()
    e = server.ESTADO
    assert e["ultima"] is resumen and e["pasadas"] == 1 and not e["en_curso"] and not e["pendiente"]
    assert abs(e["fin_epoch"] - t.time()) < 5 and e["proxima"].endswith("Z")


def test_pasada_con_fallo_inesperado_no_revienta(lector, monkeypatch):
    server, cliente, _ = lector

    def falla():
        raise RuntimeError("boom")

    monkeypatch.setattr(server.collect, "run", falla)
    server._pasada()
    d = cliente.get("/status").get_json()
    assert d["sana"] is False and "RuntimeError" in d["ultima_pasada"]["error"] and d["en_curso"] is False
    assert "boom" not in str(d)                                                     # no se filtra el detalle


def test_el_bucle_lee_al_arrancar_y_se_despierta_con_una_peticion(lector, monkeypatch):
    import threading
    server, cliente, t = lector
    llamadas = []
    monkeypatch.setattr(server.collect, "run", lambda: llamadas.append(1) or {"ok": True, "cuentas": {}})
    monkeypatch.setattr(server, "INTERVAL_MIN", 999)          # sin la petición, no habría 2.ª lectura en horas
    monkeypatch.setattr(server, "COOLDOWN_S", 0)
    hilo = threading.Thread(target=server.collector_loop, daemon=True)
    hilo.start()

    def espera(cond):
        fin = t.time() + 3
        while t.time() < fin and not cond():
            t.sleep(0.02)
        return cond()

    assert espera(lambda: server.ESTADO["pasadas"] == 1)       # lectura inicial
    assert cliente.post("/api/recolectar").status_code == 202
    assert espera(lambda: server.ESTADO["pasadas"] == 2)       # despertada por la petición
    assert len(llamadas) == 2 and not server.ESTADO["pendiente"]
    server._PARAR.set(); server.DESPERTAR.set(); hilo.join(2)
    assert not hilo.is_alive()
