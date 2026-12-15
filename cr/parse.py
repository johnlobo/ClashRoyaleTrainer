"""Parseo y normalización de batallas y perfiles de la API de Clash Royale.

Funciones puras, sin red ni dependencias: así se prueban con fixtures reales.
Estructura de la respuesta confirmada con llamadas reales a
api.clashroyale.com/v1 el 2026-12-15.
"""

import datetime
import hashlib

from cr.archetypes import archetype


def now_pb():
    """Hora actual en UTC con el formato que guarda PocketBase."""
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%fZ")


# --- utilidades de tiempo -------------------------------------------------

def parse_battle_time(bt):
    """'20261215T125932.027Z' -> '2026-12-15 12:59:32.027Z' (lo que guarda PocketBase).

    No hace conversión de zona: la API da UTC y así se almacena.
    """
    if not bt or "T" not in bt:
        raise ValueError("battleTime inesperado: %r" % (bt,))
    fecha, resto = bt.split("T", 1)
    fecha = "%s-%s-%s" % (fecha[0:4], fecha[4:6], fecha[6:8])
    hora = "%s:%s:%s" % (resto[0:2], resto[2:4], resto[4:6])
    ms = ""
    if "." in resto:
        ms = "." + resto.split(".", 1)[1].rstrip("Z")
    return "%s %s%sZ" % (fecha, hora, ms)


# --- clave única ----------------------------------------------------------

def _all_tags(battle):
    tags = []
    for side in ("team", "opponent"):
        for p in battle.get(side, []):
            if p.get("tag"):
                tags.append(p["tag"])
    return tags


def battle_key(battle):
    """Clave única y estable de una batalla: hora + etiquetas de los jugadores.

    Las etiquetas se ordenan, así que la misma batalla vista desde dos cuentas
    (si se enfrentan entre sí) produce la misma clave y no se duplica. La clave
    es un hash corto para que sea manejable como texto indexado.
    """
    raw = battle.get("battleTime", "") + "|" + "|".join(sorted(_all_tags(battle)))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


# --- cartas y mazo --------------------------------------------------------

def normalize_cards(cards):
    """Lista de cartas -> lista compacta con nivel y evolución."""
    out = []
    for c in cards or []:
        out.append({
            "id": c.get("id"),
            "nombre": c.get("name"),
            "nivel": c.get("level"),
            "nivel_max": c.get("maxLevel"),
            "evolucion": c.get("evolutionLevel", 0) or 0,
            "evolucion_max": c.get("maxEvolutionLevel", 0) or 0,
            "estrella": c.get("starLevel", 0) or 0,
            "elixir": c.get("elixirCost"),
            "rareza": c.get("rarity"),
        })
    return out


def deck_id(cards):
    """Identificador estable de un mazo de 8 cartas: ids ordenados, hasheados.

    Para mazos que no son de 8 cartas (duelos multimazo) devuelve "": no se
    agrupan por mazo. Ignora nivel y evolución: el mazo es la selección de cartas.
    """
    ids = sorted(c["id"] for c in (cards or []) if c.get("id") is not None)
    if len(ids) != 8:
        return ""
    raw = ",".join(str(i) for i in ids)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


# --- resultado ------------------------------------------------------------

def result(my_crowns, opp_crowns):
    if my_crowns > opp_crowns:
        return "victoria"
    if my_crowns < opp_crowns:
        return "derrota"
    return "empate"


# --- batalla completa -----------------------------------------------------

def _find_side(battle, my_tag):
    """Devuelve (mi_lado, lado_rival) localizando mi etiqueta.

    En el battlelog de una cuenta, esa cuenta está siempre en 'team'; aun así se
    localiza por etiqueta para ser robusto. Si no aparece, se asume team=yo.
    """
    for mine, other in (("team", "opponent"), ("opponent", "team")):
        if any(p.get("tag") == my_tag for p in battle.get(mine, [])):
            return battle[mine], battle[other]
    return battle.get("team", []), battle.get("opponent", [])


def parse_battle(battle, my_tag):
    """Batalla cruda + mi etiqueta -> fila normalizada para la colección 'batallas'.

    Guarda también el JSON crudo completo en 'crudo'.
    """
    me_side, opp_side = _find_side(battle, my_tag)
    if not me_side or not opp_side:
        raise ValueError("batalla sin team/opponent utilizables")

    # En 1v1 el jugador soy yo; en 2v2 me identifico por etiqueta dentro del lado.
    me = next((p for p in me_side if p.get("tag") == my_tag), me_side[0])
    opp = opp_side[0]

    my_cards = me.get("cards", [])
    opp_cards = opp.get("cards", [])
    n = len(my_cards)

    my_crowns = me.get("crowns", 0)
    opp_crowns = opp.get("crowns", 0)

    return {
        "battle_key": battle_key(battle),
        "battle_time": parse_battle_time(battle.get("battleTime")),
        "jugador": me.get("tag"),
        "jugador_nombre": me.get("name"),
        "tipo": battle.get("type"),
        "modo": (battle.get("gameMode") or {}).get("name"),
        "resultado": result(my_crowns, opp_crowns),
        "coronas": my_crowns,
        "coronas_rival": opp_crowns,
        "copas_inicio": me.get("startingTrophies"),
        "cambio_copas": me.get("trophyChange"),
        "rival": opp.get("tag"),
        "rival_nombre": opp.get("name"),
        "rival_clan": (opp.get("clan") or {}).get("name"),
        "mazo": normalize_cards(my_cards),
        "mazo_rival": normalize_cards(opp_cards),
        "mazo_id": deck_id(my_cards),
        "arquetipo": archetype(my_cards),
        "arquetipo_rival": archetype(opp_cards),
        "n_cartas": n,
        "crudo": battle,
    }


def parse_profile(profile, capturado=None):
    """Perfil crudo -> fila para la colección 'perfiles' (una foto en el tiempo).

    'capturado' es la hora de la captura; si no se da, se usa la actual (UTC).
    """
    liga = profile.get("leagueStatistics") or {}
    actual = liga.get("currentSeason") or {}
    pol = profile.get("currentPathOfLegendSeasonResult") or {}
    return {
        "jugador": profile.get("tag"),
        "nombre": profile.get("name"),
        "capturado": capturado or now_pb(),
        "copas": profile.get("trophies"),
        "mejor_copas": profile.get("bestTrophies") or actual.get("bestTrophies"),
        "victorias": profile.get("wins"),
        "derrotas": profile.get("losses"),
        "partidas": profile.get("battleCount"),
        "nivel": profile.get("expLevel"),
        "pol_liga": pol.get("leagueNumber"),
        "pol_trofeos": pol.get("trophies"),
        "crudo": profile,
    }
