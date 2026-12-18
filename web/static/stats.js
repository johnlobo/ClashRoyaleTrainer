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

  // Segundos -> "m:ss" o "h:mm:ss".
  function fmtTiempo(seg) {
    const s = Math.max(0, Math.floor(seg || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    const p = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(x)}` : `${m}:${p(x)}`;
  }

  // Sugiere la batalla de un vídeo a partir de la hora de modificación del fichero (normalmente el
  // final de la grabación) y su duración. No se sabe si battleTime marca el inicio o el final de la
  // partida, así que vale la que quede más cerca del inicio o del final del vídeo, dentro de la
  // tolerancia. Es solo una sugerencia: la persona confirma.
  function sugerirBatalla(rows, finMs, durMs, tolMs) {
    const tol = tolMs == null ? 15 * 60000 : tolMs;
    const ini = finMs - (durMs || 0);
    let mejor = null, dm = Infinity;
    for (const b of rows) {
      const t = ms(b);
      const d = Math.min(Math.abs(t - ini), Math.abs(t - finMs));
      if (d < dm) { dm = d; mejor = b; }
    }
    return dm <= tol ? mejor : null;
  }

  // "1:05" -> 65, "1:02:03" -> 3723, "65" -> 65. null si no es un tiempo válido.
  function parseTiempo(txt) {
    const p = String(txt == null ? "" : txt).trim().split(":");
    if (p.length > 3 || p.some((x) => !/^\d+$/.test(x))) return null;
    return p.reduce((a, x) => a * 60 + Number(x), 0);
  }

  // Partidas (tramos) de un vídeo: [{battle_key, inicio en segundos}] ordenadas. Un vídeo antiguo,
  // sin tramos, tiene una sola partida desde el segundo 0.
  function tramosDe(v) {
    const t = Array.isArray(v.tramos) && v.tramos.length ? v.tramos : [{ battle_key: v.battle_key, inicio: 0 }];
    return t.map((x) => ({ battle_key: x.battle_key, inicio: Number(x.inicio) || 0 })).sort((a, b) => a.inicio - b.inicio);
  }

  // Índice del tramo que se está viendo en el segundo t (tramos ya ordenados).
  function tramoActivo(tramos, t) {
    let activo = 0;
    tramos.forEach((x, i) => { if (x.inicio <= t) activo = i; });
    return activo;
  }

  // Cuántos marcadores caen dentro del tramo i.
  function marcasEnTramo(marcadores, tramos, i) {
    const ini = tramos[i].inicio, fin = i + 1 < tramos.length ? tramos[i + 1].inicio : Infinity;
    return (marcadores || []).filter((m) => m.t >= ini && m.t < fin).length;
  }

  // Una fila por partida de cada vídeo, filtrada por resultado, arquetipo rival y mazo propio de SU batalla.
  // Con un filtro activo, un tramo cuya batalla no se conoce no lo cumple. `fin` es el inicio del
  // siguiente tramo o, en el último, la duración del vídeo (duracionDe(video), si se conoce).
  function filasVideos(videos, porClave, f, duracionDe) {
    const filas = [];
    for (const v of videos) {
      const ts = tramosDe(v);
      ts.forEach((t, i) => {
        const b = porClave.get(t.battle_key);
        if (f.resultado && (!b || b.resultado !== f.resultado)) return;
        if (f.arquetipo && (!b || b.arquetipo_rival !== f.arquetipo)) return;
        if (f.mazo_id && (!b || b.mazo_id !== f.mazo_id)) return;
        const fin = i + 1 < ts.length ? ts[i + 1].inicio : (duracionDe ? duracionDe(v) : null);
        filas.push({ video: v, tramo: t, i, batalla: b, fin: fin == null ? null : fin, marcas: marcasEnTramo(v.marcadores, ts, i) });
      });
    }
    return filas;
  }

  // "hace unos segundos", "hace 12 min", "hace 3 h", "hace 2 d".
  function haceTiempo(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 45) return "hace unos segundos";
    const m = Math.round(s / 60);
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
  }

  // De una lectura del recolector (ultima_pasada de /status): batallas nuevas y errores legibles.
  function resumenPasada(ultima) {
    const errores = [];
    let nuevas = 0;
    if (!ultima) return { nuevas, errores };
    if (ultima.error) errores.push(ultima.error);
    for (const [cuenta, c] of Object.entries(ultima.cuentas || {})) {
      nuevas += c.nuevas || 0;
      if (c.error) errores.push(`${cuenta}: ${c.error}`);
    }
    return { nuevas, errores };
  }

  // Métricas de elixir de un tramo [desde, hasta) del vídeo, a partir de la serie del análisis
  // ([t, yo, rival], elixir 0-10 o null). `fps`: fotogramas por segundo de la serie.
  // «Lleno» = barra a 9,5 o más: el elixir que se genera ahí se pierde.
  function metricasElixir(serie, desde, hasta, fps) {
    const fin = hasta == null ? Infinity : hasta;
    const pts = (serie || []).filter((p) => p[0] >= desde && p[0] < fin && (p[1] != null || p[2] != null));
    const media = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const yo = pts.map((p) => p[1]).filter((x) => x != null);
    const rival = pts.map((p) => p[2]).filter((x) => x != null);
    const dif = pts.filter((p) => p[1] != null && p[2] != null).map((p) => p[1] - p[2]);
    const pct = (n) => (dif.length ? Math.round((100 * n) / dif.length) : null);
    return {
      segundos: pts.length / fps,
      media_yo: media(yo), media_rival: media(rival),
      lleno_yo_s: yo.filter((x) => x >= 9.5).length / fps,
      lleno_rival_s: rival.length ? rival.filter((x) => x >= 9.5).length / fps : null,
      ventaja_media: media(dif),
      pct_ventaja: pct(dif.filter((d) => d >= 2).length),
      pct_desventaja: pct(dif.filter((d) => d <= -2).length),
    };
  }

  // Intervalo de confianza del 95 % (Wilson) de un porcentaje de victorias v/n, en 0-1.
  function wilson(v, n) {
    if (!n) return [0, 1];
    const z = 1.96, p = v / n, d = 1 + (z * z) / n;
    const c = (p + (z * z) / (2 * n)) / d, m = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
    return [Math.max(0, c - m), Math.min(1, c + m)];
  }

  // Qué se puede concluir de v victorias en n partidas:
  // "poca"  -> menos de 10 partidas: solo orientativo;
  // "dudosa"-> el intervalo incluye el 50 %: no se distingue de jugar a cara o cruz;
  // "clara" -> el intervalo queda entero por encima o por debajo del 50 %.
  function fiabilidad(v, n) {
    const [lo, hi] = wilson(v, n);
    const nivel = n < 10 ? "poca" : lo <= 0.5 && hi >= 0.5 ? "dudosa" : "clara";
    return { lo, hi, nivel };
  }

  // Prioridad de entrenamiento: arquetipos rivales ordenados por cuántas derrotas te cuestan
  // (no por su %: un 0 % en 2 partidas pesa menos que un 40 % en 15). Solo partidas con arquetipo.
  function prioridad(rows) {
    const con = rows.filter((b) => b.arquetipo_rival);
    const total = con.filter((b) => b.resultado === "derrota").length;
    const m = new Map();
    for (const b of con) {
      const e = m.get(b.arquetipo_rival) || { arquetipo: b.arquetipo_rival, partidas: 0, victorias: 0, derrotas: 0 };
      e.partidas++;
      if (b.resultado === "victoria") e.victorias++;
      if (b.resultado === "derrota") e.derrotas++;
      m.set(b.arquetipo_rival, e);
    }
    return [...m.values()].filter((e) => e.derrotas > 0)
      .map((e) => ({ ...e, cuota: total ? e.derrotas / total : 0 }))
      .sort((a, b) => b.derrotas - a.derrotas || a.victorias / a.partidas - b.victorias / b.partidas);
  }

  // Categorías de los marcadores de vídeo: qué tipo de error (o acierto) se marcó.
  const CATEGORIAS = [
    ["elixir", "Gasto de elixir"], ["defensa", "Defensa tardía o mala"], ["colocacion", "Colocación de tropas"],
    ["hechizo", "Hechizo mal usado"], ["ataque", "Ataque mal planteado"], ["ciclo", "Carta equivocada / ciclo"],
    ["acierto", "Buena jugada"], ["otro", "Otro"],
  ];

  // Marcadores de un tramo i de un vídeo ([inicio, siguiente inicio)).
  function marcasDeTramo(video, i) {
    const ts = tramosDe(video);
    const ini = ts[i].inicio, fin = i + 1 < ts.length ? ts[i + 1].inicio : Infinity;
    return (video.marcadores || []).filter((m) => m.t >= ini && m.t < fin);
  }

  // Recuento de categorías en las partidas de `filas` (salida de filasVideos), de más a menos.
  // Los marcadores sin categoría se cuentan aparte como "sin".
  function contarCategorias(filas) {
    const n = new Map();
    let total = 0;
    for (const f of filas) for (const m of marcasDeTramo(f.video, f.i)) {
      const c = m.cat || "sin";
      n.set(c, (n.get(c) || 0) + 1);
      total++;
    }
    return { total, lista: [...n.entries()].map(([cat, num]) => ({ cat, num })).sort((a, b) => b.num - a.num) };
  }

  // Elixir agregado de varias partidas (filas de filasVideos), por resultado. analisisDe(video) da el
  // análisis listo de su vídeo o null. Solo las repeticiones tienen el elixir del rival: las demás
  // cuentan en «directo» y no entran en la ventaja. Cada partida pesa igual (media de sus medias).
  function resumenElixir(filas, analisisDe) {
    const grupos = { victoria: [], derrota: [], todas: [] };
    let sinAnalizar = 0, directo = 0;
    for (const f of filas) {
      const a = analisisDe(f.video);
      if (!a || a.estado !== "listo") { sinAnalizar++; continue; }
      if (!a.repeticion) { directo++; continue; }
      const ts = tramosDe(f.video);
      const fin = f.i + 1 < ts.length ? ts[f.i + 1].inicio : null;
      const m = metricasElixir(a.serie, f.tramo.inicio, fin, a.fps || 2);
      if (m.ventaja_media == null) continue;
      grupos.todas.push(m);
      if (f.batalla && grupos[f.batalla.resultado]) grupos[f.batalla.resultado].push(m);
    }
    const media = (l, k) => (l.length ? l.reduce((x, m) => x + m[k], 0) / l.length : null);
    const resumen = (l) => ({ n: l.length, ventaja: media(l, "ventaja_media"), desventaja: media(l, "pct_desventaja"),
      ventaja_2: media(l, "pct_ventaja"), lleno_yo: media(l, "lleno_yo_s") });
    return { victoria: resumen(grupos.victoria), derrota: resumen(grupos.derrota), todas: resumen(grupos.todas), sinAnalizar, directo };
  }

  const api = { resumenElixir, CATEGORIAS, marcasDeTramo, contarCategorias, wilson, fiabilidad, prioridad, pct, esVict, clasePct, agrupar, matchups, iconoUrl, serieCopas, serieLeyendas,
                fmtTiempo, haceTiempo, resumenPasada, sugerirBatalla, parseTiempo, metricasElixir, tramosDe, tramoActivo, marcasEnTramo, filasVideos };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Stats = api;
})(typeof window !== "undefined" ? window : globalThis);
