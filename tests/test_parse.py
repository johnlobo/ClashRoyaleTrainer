"""Tests de parseo, clave única, deduplicación y arquetipos.

Usan fixtures anonimizadas de respuestas reales de la API (tests/fixtures/).
No tocan la red ni la base de datos.
"""

import json
import os

import pytest

from cr.parse import (
    battle_key,
    deck_id,
    normalize_cards,
    parse_battle,
    parse_battle_time,
    parse_profile,
    result,
)
from cr.archetypes import archetype

FIX = os.path.join(os.path.dirname(__file__), "fixtures")
MY_TAGS = {"#AAA00001", "#AAA00002"}  # etiquetas de "mis" cuentas en las fixtures


@pytest.fixture
def battlelog():
    with open(os.path.join(FIX, "battlelog_sample.json"), encoding="utf-8") as f:
        return json.load(f)


@pytest.fixture
def profile():
    with open(os.path.join(FIX, "profile_sample.json"), encoding="utf-8") as f:
        return json.load(f)


def _my_tag(battle):
    for p in battle["team"]:
        if p["tag"] in MY_TAGS:
            return p["tag"]
    return battle["team"][0]["tag"]


# --- battleTime -----------------------------------------------------------

def test_parse_battle_time_con_milisegundos():
    assert parse_battle_time("20261215T125932.027Z") == "2026-12-15 12:59:32.027Z"


def test_parse_battle_time_sin_milisegundos():
    assert parse_battle_time("20261215T125932Z") == "2026-12-15 12:59:32Z"


def test_parse_battle_time_invalido():
    with pytest.raises(ValueError):
        parse_battle_time("no-es-una-fecha")


# --- resultado ------------------------------------------------------------

def test_result():
    assert result(3, 0) == "victoria"
    assert result(0, 1) == "derrota"
    assert result(1, 1) == "empate"


# --- clave única y deduplicación -----------------------------------------

def test_battle_key_estable(battlelog):
    # La misma batalla produce siempre la misma clave.
    b = battlelog[0]
    assert battle_key(b) == battle_key(b)


def test_battle_key_distinta_por_batalla(battlelog):
    claves = [battle_key(b) for b in battlelog]
    assert len(set(claves)) == len(claves), "cada batalla de la muestra es única"


def test_battle_key_independiente_del_orden_de_lados():
    # La misma batalla vista desde las dos cuentas (team/opponent intercambiados)
    # debe dar la MISMA clave, para no duplicarla.
    b = {
        "battleTime": "20261215T120000.000Z",
        "team": [{"tag": "#AAA00001"}],
        "opponent": [{"tag": "#RIV00001"}],
    }
    b_swap = {
        "battleTime": "20261215T120000.000Z",
        "team": [{"tag": "#RIV00001"}],
        "opponent": [{"tag": "#AAA00001"}],
    }
    assert battle_key(b) == battle_key(b_swap)


def test_battle_key_cambia_con_la_hora():
    a = {"battleTime": "20261215T120000.000Z", "team": [{"tag": "#X"}], "opponent": [{"tag": "#Y"}]}
    b = {"battleTime": "20261215T120001.000Z", "team": [{"tag": "#X"}], "opponent": [{"tag": "#Y"}]}
    assert battle_key(a) != battle_key(b)


def test_dedup_sobre_log_repetido(battlelog):
    # Simula dos descargas seguidas: el conjunto de claves no crece.
    claves = {battle_key(b) for b in battlelog}
    claves_otra_vez = {battle_key(b) for b in battlelog + battlelog}
    assert claves == claves_otra_vez


# --- mazo y cartas --------------------------------------------------------

def test_normalize_cards_conserva_nivel_y_evolucion(battlelog):
    cards = normalize_cards(battlelog[0]["team"][0]["cards"])
    assert len(cards) == 8
    c = cards[0]
    assert set(c) == {"id", "nombre", "nivel", "nivel_max", "evolucion",
                      "evolucion_max", "estrella", "elixir", "rareza"}
    assert all(isinstance(c["nivel"], int) for c in cards)


def test_deck_id_estable_e_independiente_del_orden():
    cards = [{"id": i} for i in range(8)]
    rev = list(reversed(cards))
    assert deck_id(cards) == deck_id(rev)
    assert deck_id(cards) != ""


def test_deck_id_vacio_si_no_son_8_cartas():
    assert deck_id([{"id": i} for i in range(24)]) == ""
    assert deck_id([]) == ""


# --- arquetipos -----------------------------------------------------------

def test_archetype_vacio_en_multimazo(battlelog):
    duelo = next(b for b in battlelog if len(b["team"][0]["cards"]) != 8)
    assert archetype(duelo["team"][0]["cards"]) == ""


def test_archetype_mazo_de_8_devuelve_etiqueta(battlelog):
    for b in battlelog:
        cards = b["team"][0]["cards"]
        if len(cards) == 8:
            assert archetype(cards) != ""  # o una win condition o "Otro"


def test_archetype_detecta_montapuercos():
    # Montapuercos (26000021) confirmado en datos reales.
    mazo = [{"id": 26000021}] + [{"id": i} for i in range(7)]
    assert archetype(mazo) == "Montapuercos"


# --- batalla completa -----------------------------------------------------

def test_parse_battle_campos_y_coherencia(battlelog):
    for b in battlelog:
        tag = _my_tag(b)
        fila = parse_battle(b, tag)
        assert fila["jugador"] == tag
        assert fila["resultado"] in ("victoria", "derrota", "empate")
        assert fila["battle_time"][4] == "-"  # ya formateada
        assert fila["n_cartas"] == len(b["team"][0]["cards"])
        assert fila["crudo"] is b  # guarda el crudo
        # coherencia del resultado con las coronas
        esperado = result(fila["coronas"], fila["coronas_rival"])
        assert fila["resultado"] == esperado
        # solo los mazos de 8 cartas tienen mazo_id y arquetipo
        if fila["n_cartas"] == 8:
            assert fila["mazo_id"] != ""
        else:
            assert fila["mazo_id"] == ""
            assert fila["arquetipo"] == ""


def test_parse_battle_mazo_rival_presente(battlelog):
    b = battlelog[0]
    fila = parse_battle(b, _my_tag(b))
    assert len(fila["mazo_rival"]) == len(b["opponent"][0]["cards"])


# --- perfil ---------------------------------------------------------------

def test_parse_profile(profile):
    fila = parse_profile(profile)
    assert fila["jugador"] == profile["tag"]
    assert isinstance(fila["copas"], int)
    assert fila["crudo"] is profile
