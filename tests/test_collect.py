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
