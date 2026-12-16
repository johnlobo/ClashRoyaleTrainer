// Funciones puras de agregación del panel. Sin DOM ni red, para poder probarlas con Node.
// En el navegador quedan en window.Stats; en Node se cargan con require().
(function (root) {
  "use strict";

  function pct(v, p) { return p ? Math.round((100 * v) / p) : 0; }
  function esVict(b) { return b.resultado === "victoria"; }
  function clasePct(p) { return p < 45 ? "lo" : p > 55 ? "hi" : ""; }

  // Agrupa [{clave, partidas, victorias}] por una función de clave.
  // La clave puede ser una lista (p. ej. las cartas de un mazo): la batalla cuenta en cada una.
  function agrupar(rows, claveFn) {
    const m = new Map();
    for (const b of rows) {
      const k = claveFn(b);
      if (k === null || k === undefined || k === "") continue;
      const keys = Array.isArray(k) ? k : [k];
      for (const kk of keys) {
        const e = m.get(kk) || { clave: kk, partidas: 0, victorias: 0 };
        e.partidas++;
        if (esVict(b)) e.victorias++;
        m.set(kk, e);
      }
    }
    return [...m.values()];
  }

  // Enfrentamientos: mi mazo (mazo_id) contra el arquetipo del rival.
  // Solo cuentan partidas de mazo único (mazo_id y arquetipo_rival no vacíos).
  // Se descartan los cruces con menos de `min` partidas; ordenados del peor al mejor %.
  function matchups(rows, min, mazoId) {
    const m = new Map();
    for (const b of rows) {
      if (!b.mazo_id || !b.arquetipo_rival) continue;
      if (mazoId && b.mazo_id !== mazoId) continue;
      const k = b.mazo_id + "|" + b.arquetipo_rival;
      const e = m.get(k) || { mazo_id: b.mazo_id, arquetipo: b.arquetipo_rival, partidas: 0, victorias: 0 };
      e.partidas++;
      if (esVict(b)) e.victorias++;
      m.set(k, e);
    }
    const ratio = (x) => x.victorias / x.partidas;
    return [...m.values()]
      .filter((x) => x.partidas >= min)
      .sort((a, b) => ratio(a) - ratio(b) || b.partidas - a.partidas);
  }

  // Icono de una carta de un mazo guardado. `mapa` es el catálogo de /cartas.json:
  // { id: {n: nombre, i: icono, e: icono de evolución, h: icono de héroe} }.
  // evolutionLevel, deducido de respuestas reales de la API: 1 = evolución, 2 = héroe
  // (si esa variante no existe para la carta, se usa el icono normal).
  function iconoUrl(carta, mapa) {
    const k = mapa && mapa[String(carta.id)];
    if (!k) return null;
    if (carta.evolucion === 1 && k.e) return k.e;
    if (carta.evolucion === 2 && k.h) return k.h;
    return k.i || null;
  }

  // Evolución de copas por cuenta a partir de las batallas de escalera (tipo "trail").
  // El campo trophies del perfil de la API no sirve (marca 14000 fijo); las copas reales de
  // escalera están en startingTrophies de cada batalla. Camino de Leyendas y duelos no las traen
  // (o traen otra escala), así que no entran. Devuelve { cuenta: [{x: ms, y: copas}] } ordenado.
  const ms = (b) => Date.parse(String(b.battle_time).replace(" ", "T"));

  function serieCopas(rows) {
    const out = {};
    for (const b of rows) {
      if (b.tipo !== "trail" || b.copas_inicio == null) continue;
      (out[b.jugador] = out[b.jugador] || []).push({ x: ms(b), y: b.copas_inicio });
    }
    for (const k of Object.keys(out)) out[k].sort((a, b) => a.x - b.x);
    return out;
  }

  // Camino de Leyendas: la API no da copas absolutas (startingTrophies vacío, perfil a 0) y solo
  // informa trophyChange (+30) en las victorias. Lo único honesto es el acumulado de copas ganadas
  // dentro de las batallas recibidas, que empieza en 0. { cuenta: [{x: ms, y: acumulado}] }.
  function serieLeyendas(rows) {
    const por = {};
    for (const b of rows) if (b.tipo === "pathOfLegend") (por[b.jugador] = por[b.jugador] || []).push(b);
    const out = {};
    for (const [cuenta, lista] of Object.entries(por)) {
      lista.sort((a, b) => ms(a) - ms(b));
      let acum = 0;
      out[cuenta] = lista.map((b) => { acum += b.cambio_copas || 0; return { x: ms(b), y: acum }; });
    }
    return out;
  }

  const api = { pct, esVict, clasePct, agrupar, matchups, iconoUrl, serieCopas, serieLeyendas };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Stats = api;
})(typeof window !== "undefined" ? window : globalThis);
