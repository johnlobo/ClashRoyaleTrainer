"""Arquetipo de un mazo a partir de su carta clave (win condition).

La API de Clash Royale no da arquetipos: se deducen con una heurística simple.
Se recorre una lista de cartas clave por prioridad y se devuelve la primera que
esté en el mazo. Es deliberadamente sencillo; afinarlo es cuestión de ampliar
WIN_CONDITIONS, no de cambiar la lógica.

Trabaja con *ids* de carta (estables entre idiomas), no con nombres. Todos los
ids de abajo están confirmados en respuestas reales de api.clashroyale.com/v1;
añade más a medida que aparezcan en los datos, no de memoria.
"""

# (id de carta, etiqueta). Orden = prioridad: la primera carta presente gana.
# Asedio > beatdown pesado > puente/bridge spam > ciclo > trampa (bait).
WIN_CONDITIONS = [
    (27000008, "X-Bow"),            # asedio
    (26000009, "Golem"),            # beatdown
    (26000029, "Sabueso Laval"),    # beatdown aéreo
    (26000020, "Esqueleto Gigante"),
    (26000055, "Megacaballero"),
    (26000024, "Gigante Real"),
    (26000003, "Gigante"),
    (26000047, "Reclutas Reales"),
    (26000051, "Jinete del Ariete"),  # Ram Rider
    (26000036, "Ariete de Batalla"),  # Battle Ram
    (26000059, "Cerdos Reales"),      # Royal Hogs
    (26000021, "Montapuercos"),       # Hog cycle
    (26000006, "Globo"),
    (28000010, "Cementerio"),         # Graveyard
    (26000032, "Minero"),
    (26000058, "Rompemuros"),         # Wall Breakers
    (27000013, "Taladro Goblin"),     # Goblin Drill
    (28000004, "Barril Goblin"),      # bait
    (26000028, "Tres Mosqueteros"),
    (26000004, "P.E.K.K.A"),
    (26000043, "Bárbaros de Élite"),
]

UNKNOWN = "Otro"


def _card_ids(cards):
    """Conjunto de ids de carta de una lista de cartas (crudas o normalizadas)."""
    return {c["id"] for c in (cards or []) if c.get("id") is not None}


def archetype(cards):
    """Etiqueta de arquetipo de un mazo de 8 cartas.

    Para mazos que no son de 8 cartas (duelos multimazo) devuelve "": ahí el
    concepto de un único arquetipo no aplica, y las estadísticas por carta/mazo
    los excluyen.
    """
    cards = cards or []
    if len(cards) != 8:
        return ""
    ids = _card_ids(cards)
    for cid, label in WIN_CONDITIONS:
        if cid in ids:
            return label
    return UNKNOWN
