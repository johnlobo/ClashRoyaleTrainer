// Pruebas de las funciones puras del panel (web/static/stats.js). Ejecutar: node --test tests/stats.test.js
const test = require("node:test");
const assert = require("node:assert");
const { pct, agrupar, matchups, iconoUrl, clasePct } = require("../web/static/stats.js");

const b = (mazo_id, arq, res) => ({ mazo_id, arquetipo_rival: arq, resultado: res });

test("pct redondea y no divide por cero", () => {
  assert.strictEqual(pct(1, 3), 33);
  assert.strictEqual(pct(0, 0), 0);
});

test("clasePct marca malo, neutro y bueno", () => {
  assert.deepStrictEqual([clasePct(30), clasePct(50), clasePct(70)], ["lo", "", "hi"]);
});

test("agrupar cuenta una batalla en cada clave de una lista", () => {
  const rows = [{ resultado: "victoria", cs: [1, 2] }, { resultado: "derrota", cs: [2] }];
  const g = Object.fromEntries(agrupar(rows, (r) => r.cs).map((x) => [x.clave, x]));
  assert.deepStrictEqual([g[1].partidas, g[1].victorias], [1, 1]);
  assert.deepStrictEqual([g[2].partidas, g[2].victorias], [2, 1]);
});

test("matchups agrupa por mazo y arquetipo rival, del peor al mejor", () => {
  const rows = [
    b("A", "Golem", "derrota"), b("A", "Golem", "derrota"), b("A", "Golem", "victoria"),
    b("A", "Globo", "victoria"), b("A", "Globo", "victoria"),
    b("B", "Golem", "victoria"), b("B", "Golem", "victoria"),
  ];
  const m = matchups(rows, 2);
  assert.deepStrictEqual(m.map((x) => [x.mazo_id, x.arquetipo, x.partidas, x.victorias]), [
    ["A", "Golem", 3, 1],
    ["A", "Globo", 2, 2],
    ["B", "Golem", 2, 2],
  ]);
});

test("matchups descarta cruces con menos partidas que el mínimo", () => {
  const rows = [b("A", "Golem", "derrota"), b("A", "Globo", "derrota"), b("A", "Globo", "derrota")];
  assert.deepStrictEqual(matchups(rows, 2).map((x) => x.arquetipo), ["Globo"]);
  assert.strictEqual(matchups(rows, 1).length, 2);
});

test("matchups filtra por mazo", () => {
  const rows = [b("A", "Golem", "derrota"), b("B", "Golem", "victoria")];
  const m = matchups(rows, 1, "B");
  assert.deepStrictEqual(m.map((x) => x.mazo_id), ["B"]);
});

test("matchups ignora partidas sin mazo único o sin arquetipo rival (duelos multimazo)", () => {
  const rows = [b("", "Golem", "victoria"), b("A", "", "victoria"), { mazo_id: "A", resultado: "victoria" }];
  assert.deepStrictEqual(matchups(rows, 1), []);
});

test("matchups desempata por más partidas y compara el ratio exacto", () => {
  // 1/3 (33,3 %) debe ir antes que 2/6 (33,3 %) con más partidas primero; y 33 % antes que 34 %.
  const rows = [
    ...Array(1).fill(b("A", "X", "victoria")), ...Array(2).fill(b("A", "X", "derrota")),
    ...Array(2).fill(b("A", "Y", "victoria")), ...Array(4).fill(b("A", "Y", "derrota")),
  ];
  assert.deepStrictEqual(matchups(rows, 1).map((x) => x.arquetipo), ["Y", "X"]);
});

const mapa = { 7: { n: "Wizard", i: "base", e: "evo", h: "hero" }, 8: { n: "Knight", i: "base8", e: null, h: null } };

test("iconoUrl: 1 = evolución, 2 = héroe, otro = icono normal", () => {
  assert.strictEqual(iconoUrl({ id: 7, evolucion: 1 }, mapa), "evo");
  assert.strictEqual(iconoUrl({ id: 7, evolucion: 2 }, mapa), "hero");
  assert.strictEqual(iconoUrl({ id: 7, evolucion: 0 }, mapa), "base");
});

test("iconoUrl: sin variante cae al icono normal; sin catálogo devuelve null", () => {
  assert.strictEqual(iconoUrl({ id: 8, evolucion: 1 }, mapa), "base8");
  assert.strictEqual(iconoUrl({ id: 99, evolucion: 0 }, mapa), null);
  assert.strictEqual(iconoUrl({ id: 7, evolucion: 0 }, {}), null);
  assert.strictEqual(iconoUrl({ id: 7, evolucion: 0 }, undefined), null);
});

const { serieCopas } = require("../web/static/stats.js");

test("serieCopas: solo escalera con copas, agrupada por cuenta y ordenada por hora", () => {
  const rows = [
    { jugador: "A", tipo: "trail", copas_inicio: 14100, battle_time: "2026-12-15 12:00:00.000Z" },
    { jugador: "A", tipo: "trail", copas_inicio: 14070, battle_time: "2026-12-15 11:00:00.000Z" },
    { jugador: "A", tipo: "riverRaceDuel", copas_inicio: 14000, battle_time: "2026-12-15 11:30:00.000Z" },
    { jugador: "B", tipo: "pathOfLegend", copas_inicio: null, battle_time: "2026-12-15 11:00:00.000Z" },
    { jugador: "B", tipo: "trail", copas_inicio: null, battle_time: "2026-12-15 11:05:00.000Z" },
  ];
  const s = serieCopas(rows);
  assert.deepStrictEqual(Object.keys(s), ["A"]);                 // B no tiene copas de escalera
  assert.deepStrictEqual(s.A.map((p) => p.y), [14070, 14100]);   // ordenada por hora
  assert.strictEqual(s.A[0].x, Date.parse("2026-12-15T11:00:00.000Z"));
});

test("serieCopas: sin batallas devuelve objeto vacío", () => {
  assert.deepStrictEqual(serieCopas([]), {});
});

const { serieLeyendas } = require("../web/static/stats.js");

test("serieLeyendas: acumula cambio_copas (las derrotas sin dato suman 0) y ordena por hora", () => {
  const pol = (hora, cambio) => ({ jugador: "R", tipo: "pathOfLegend", cambio_copas: cambio, battle_time: hora });
  const rows = [
    pol("2026-12-12 07:10:00.000Z", 30),
    pol("2026-12-12 07:00:00.000Z", null),            // derrota: la API no informa cambio
    pol("2026-12-12 07:20:00.000Z", 30),
    { jugador: "J", tipo: "trail", cambio_copas: 30, battle_time: "2026-12-12 07:00:00.000Z" },
  ];
  const s = serieLeyendas(rows);
  assert.deepStrictEqual(Object.keys(s), ["R"]);                  // la escalera no entra
  assert.deepStrictEqual(s.R.map((p) => p.y), [0, 30, 60]);
  assert.ok(s.R[0].x < s.R[1].x && s.R[1].x < s.R[2].x);
});

test("serieLeyendas: sin partidas de Camino de Leyendas devuelve objeto vacío", () => {
  assert.deepStrictEqual(serieLeyendas([{ jugador: "J", tipo: "trail" }]), {});
});

const { fmtTiempo, sugerirBatalla, filtrarVideos } = require("../web/static/stats.js");

test("fmtTiempo: m:ss y h:mm:ss", () => {
  assert.deepStrictEqual([fmtTiempo(0), fmtTiempo(65), fmtTiempo(3599), fmtTiempo(3661)], ["0:00", "1:05", "59:59", "1:01:01"]);
  assert.strictEqual(fmtTiempo(undefined), "0:00");
  assert.strictEqual(fmtTiempo(-5), "0:00");
});

const bat = (k, hora) => ({ battle_key: k, battle_time: hora });
const MIN = 60000;

test("sugerirBatalla: elige la más cercana al inicio o al final del vídeo", () => {
  const rows = [bat("a", "2026-12-16 10:00:00.000Z"), bat("b", "2026-12-16 11:00:00.000Z")];
  const fin = Date.parse("2026-12-16T11:04:00Z");
  assert.strictEqual(sugerirBatalla(rows, fin, 5 * MIN).battle_key, "b");          // cerca del inicio del vídeo (10:59)
  assert.strictEqual(sugerirBatalla(rows, Date.parse("2026-12-16T11:02:00Z"), 0).battle_key, "b");  // sin duración
  assert.strictEqual(sugerirBatalla(rows, Date.parse("2026-12-16T10:03:30Z"), 4 * MIN).battle_key, "a");
});

test("sugerirBatalla: fuera de tolerancia o sin batallas no sugiere nada", () => {
  const rows = [bat("a", "2026-12-16 10:00:00.000Z")];
  assert.strictEqual(sugerirBatalla(rows, Date.parse("2026-12-16T18:00:00Z"), 5 * MIN), null);
  assert.strictEqual(sugerirBatalla([], Date.now(), 0), null);
  assert.strictEqual(sugerirBatalla(rows, Date.parse("2026-12-16T10:40:00Z"), 0, 60 * MIN).battle_key, "a");
});

const { parseTiempo, tramosDe, tramoActivo, marcasEnTramo, filasVideos } = require("../web/static/stats.js");

test("parseTiempo: m:ss, h:mm:ss, segundos y entradas inválidas", () => {
  assert.deepStrictEqual(["1:05", "0:00", "65", "1:02:03", " 2:30 "].map(parseTiempo), [65, 0, 65, 3723, 150]);
  assert.deepStrictEqual(["", "abc", "1:2a", "1:2:3:4", "-5", "1.5", null, undefined].map(parseTiempo), Array(8).fill(null));
});

test("tramosDe: vídeo antiguo = una partida desde el 0; los tramos se ordenan por inicio", () => {
  assert.deepStrictEqual(tramosDe({ battle_key: "k1" }), [{ battle_key: "k1", inicio: 0 }]);
  assert.deepStrictEqual(tramosDe({ battle_key: "k1", tramos: [] }), [{ battle_key: "k1", inicio: 0 }]);
  const v = { battle_key: "a", tramos: [{ battle_key: "b", inicio: 300 }, { battle_key: "a", inicio: "10" }] };
  assert.deepStrictEqual(tramosDe(v), [{ battle_key: "a", inicio: 10 }, { battle_key: "b", inicio: 300 }]);
});

test("tramoActivo: el último tramo que ya ha empezado (el primero antes de su inicio)", () => {
  const t = [{ inicio: 10 }, { inicio: 300 }, { inicio: 600 }];
  assert.deepStrictEqual([0, 9, 10, 299, 300, 599, 600, 9999].map((x) => tramoActivo(t, x)), [0, 0, 0, 0, 1, 1, 2, 2]);
});

test("marcasEnTramo: cuenta los marcadores de cada tramo", () => {
  const t = [{ inicio: 0 }, { inicio: 300 }];
  const m = [{ t: 5 }, { t: 299 }, { t: 300 }, { t: 450 }, { t: 9000 }];
  assert.deepStrictEqual([marcasEnTramo(m, t, 0), marcasEnTramo(m, t, 1)], [2, 3]);
  assert.strictEqual(marcasEnTramo(undefined, t, 0), 0);
});

test("filasVideos: una fila por partida, con fin y filtros por la batalla de cada tramo", () => {
  const porClave = new Map([
    ["k1", { resultado: "derrota", arquetipo_rival: "Golem" }],
    ["k2", { resultado: "victoria", arquetipo_rival: "Globo" }],
    ["k3", { resultado: "derrota", arquetipo_rival: "Globo" }],
  ]);
  const vids = [
    { id: 1, battle_key: "k1", tramos: [{ battle_key: "k1", inicio: 0 }, { battle_key: "k2", inicio: 280 }], marcadores: [{ t: 10 }, { t: 290 }, { t: 300 }] },
    { id: 2, battle_key: "k3" },
    { id: 3, battle_key: "?" },
  ];
  const dur = (v) => (v.id === 1 ? 586 : 120);
  const todas = filasVideos(vids, porClave, {}, dur);
  assert.deepStrictEqual(todas.map((f) => [f.video.id, f.tramo.battle_key, f.fin, f.marcas]),
    [[1, "k1", 280, 1], [1, "k2", 586, 2], [2, "k3", 120, 0], [3, "?", 120, 0]]);
  const ids = (f) => filasVideos(vids, porClave, f, dur).map((x) => x.tramo.battle_key);
  assert.deepStrictEqual(ids({ resultado: "derrota" }), ["k1", "k3"]);          // la derrota del 1.er tramo y la del vídeo 2
  assert.deepStrictEqual(ids({ resultado: "victoria" }), ["k2"]);               // la victoria está en el 2.º tramo del vídeo 1
  assert.deepStrictEqual(ids({ arquetipo: "Globo", resultado: "derrota" }), ["k3"]);
  assert.deepStrictEqual(filasVideos(vids, porClave, {}, undefined).map((f) => f.fin), [280, null, null, null]);
});

const { haceTiempo, resumenPasada } = require("../web/static/stats.js");

test("haceTiempo: segundos, minutos, horas y días", () => {
  const s = 1000, m = 60 * s, h = 60 * m;
  assert.deepStrictEqual([0, 30 * s, 2 * m, 59 * m, 90 * m, 5 * h, 47 * h, 72 * h].map(haceTiempo),
    ["hace unos segundos", "hace unos segundos", "hace 2 min", "hace 59 min", "hace 2 h", "hace 5 h", "hace 47 h", "hace 3 d"]);
  assert.strictEqual(haceTiempo(-5000), "hace unos segundos");           // reloj adelantado
});

test("resumenPasada: suma las nuevas y reúne los errores de la lectura y de cada cuenta", () => {
  assert.deepStrictEqual(resumenPasada(null), { nuevas: 0, errores: [] });
  const ok = { ok: true, error: null, cuentas: { "#A": { nuevas: 2, error: null }, "#B": { nuevas: 1, error: null } } };
  assert.deepStrictEqual(resumenPasada(ok), { nuevas: 3, errores: [] });
  const mal = { ok: false, error: null, cuentas: { "#A": { nuevas: 0, error: "HTTP 503 al pedir /players" }, "#B": { nuevas: 4, error: null } } };
  assert.deepStrictEqual(resumenPasada(mal), { nuevas: 4, errores: ["#A: HTTP 503 al pedir /players"] });
  assert.deepStrictEqual(resumenPasada({ ok: false, error: "Faltan COLECTOR_EMAIL", cuentas: {} }).errores, ["Faltan COLECTOR_EMAIL"]);
});

test("filasVideos: filtra también por el mazo propio (para enlazar desde la tabla de enfrentamientos)", () => {
  const porClave = new Map([
    ["k1", { resultado: "derrota", arquetipo_rival: "Golem", mazo_id: "M1" }],
    ["k2", { resultado: "victoria", arquetipo_rival: "Golem", mazo_id: "M2" }],
    ["k3", { resultado: "derrota", arquetipo_rival: "Globo", mazo_id: "M1" }],
  ]);
  const vids = [{ id: 1, battle_key: "k1", tramos: [{ battle_key: "k1", inicio: 0 }, { battle_key: "k2", inicio: 100 }] }, { id: 2, battle_key: "k3" }, { id: 3, battle_key: "?" }];
  const claves = (f) => filasVideos(vids, porClave, f).map((x) => x.tramo.battle_key);
  assert.deepStrictEqual(claves({ mazo_id: "M1" }), ["k1", "k3"]);
  assert.deepStrictEqual(claves({ mazo_id: "M1", arquetipo: "Golem" }), ["k1"]);          // el cruce de una fila de la tabla
  assert.deepStrictEqual(claves({ mazo_id: "M2", arquetipo: "Golem" }), ["k2"]);          // otro tramo del mismo vídeo
  assert.deepStrictEqual(claves({ mazo_id: "M1", arquetipo: "Globo", resultado: "victoria" }), []);
  assert.deepStrictEqual(claves({ mazo_id: "NO" }), []);
  assert.deepStrictEqual(claves({ arquetipo: "Golem" }).length, 2);                        // sin mazo: todos los del arquetipo
});

const { metricasElixir } = require("../web/static/stats.js");

test("metricasElixir: medias, barra llena y ventaja en un tramo", () => {
  const serie = [
    [0, null, null],          // pantalla de carga: no cuenta
    [0.5, 5, 7], [1, 9.5, 6], [1.5, 10, 10], [2, 3, 6],
    [2.5, 8, null],           // un fotograma sin la barra del rival
    [10, 1, 1],               // fuera del tramo
  ];
  const m = metricasElixir(serie, 0, 5, 2);
  assert.strictEqual(m.segundos, 2.5);                         // 5 puntos con datos / 2 fps
  assert.strictEqual(m.media_yo, (5 + 9.5 + 10 + 3 + 8) / 5);
  assert.strictEqual(m.media_rival, (7 + 6 + 10 + 6) / 4);
  assert.strictEqual(m.lleno_yo_s, 1);                         // 9.5 y 10 -> 2 fotogramas
  assert.strictEqual(m.lleno_rival_s, 0.5);
  assert.strictEqual(m.ventaja_media, (-2 + 3.5 + 0 - 3) / 4);
  assert.strictEqual(m.pct_ventaja, 25);                       // +3.5
  assert.strictEqual(m.pct_desventaja, 50);                    // -2 y -3
});

test("metricasElixir: grabación en directo (sin rival) y tramo vacío", () => {
  const solo = metricasElixir([[0, 4, null], [0.5, 6, null]], 0, null, 2);
  assert.strictEqual(solo.media_yo, 5);
  assert.deepStrictEqual([solo.media_rival, solo.lleno_rival_s, solo.ventaja_media, solo.pct_ventaja], [null, null, null, null]);
  const vacio = metricasElixir([[0, 4, 4]], 10, 20, 2);
  assert.deepStrictEqual([vacio.segundos, vacio.media_yo, vacio.ventaja_media], [0, null, null]);
});

const { wilson, fiabilidad, prioridad } = require("../web/static/stats.js");

test("wilson: valores de referencia y casos límite", () => {
  const r = (x) => x.map((y) => Math.round(y * 1000) / 1000);
  assert.deepStrictEqual(r(wilson(5, 10)), [0.237, 0.763]);       // 50 % con 10 partidas: muy ancho
  assert.deepStrictEqual(r(wilson(0, 3)), [0, 0.562]);
  assert.deepStrictEqual(r(wilson(60, 100)), [0.502, 0.691]);
  assert.deepStrictEqual(wilson(0, 0), [0, 1]);
});

test("fiabilidad: poca muestra, dudosa y clara", () => {
  assert.strictEqual(fiabilidad(5, 6).nivel, "poca");              // 83 % con 6 partidas
  assert.strictEqual(fiabilidad(6, 15).nivel, "dudosa");           // 40 % con 15: incluye el 50 %
  assert.strictEqual(fiabilidad(2, 20).nivel, "clara");            // 10 % con 20: claramente malo
  assert.strictEqual(fiabilidad(18, 20).nivel, "clara");
});

test("prioridad: ordena por derrotas, con su cuota, e ignora partidas sin arquetipo", () => {
  const b = (a, r) => ({ arquetipo_rival: a, resultado: r });
  const rows = [
    ...Array(6).fill(b("Megacaballero", "victoria")), ...Array(9).fill(b("Megacaballero", "derrota")),
    ...Array(3).fill(b("Rompemuros", "derrota")),
    ...Array(6).fill(b("Montapuercos", "victoria")), ...Array(3).fill(b("Montapuercos", "derrota")),
    ...Array(4).fill(b("Globo", "victoria")),                      // sin derrotas: no aparece
    b("", "derrota"),                                              // multimazo: no cuenta
  ];
  const p = prioridad(rows);
  assert.deepStrictEqual(p.map((x) => [x.arquetipo, x.derrotas, x.partidas]),
    [["Megacaballero", 9, 15], ["Rompemuros", 3, 3], ["Montapuercos", 3, 9]]);   // empate a 3: peor % primero
  assert.strictEqual(Math.round(p[0].cuota * 100), 60);           // 9 de 15 derrotas
});

const { CATEGORIAS, marcasDeTramo, contarCategorias } = require("../web/static/stats.js");

test("categorías: claves únicas y con etiqueta", () => {
  const claves = CATEGORIAS.map((c) => c[0]);
  assert.strictEqual(new Set(claves).size, claves.length);
  assert.ok(CATEGORIAS.every((c) => c[1]));
});

test("marcasDeTramo y contarCategorias: por partida, y solo de las partidas filtradas", () => {
  const v1 = { battle_key: "k1", tramos: [{ battle_key: "k1", inicio: 0 }, { battle_key: "k2", inicio: 100 }],
    marcadores: [{ t: 5, cat: "defensa" }, { t: 50, cat: "defensa" }, { t: 60 }, { t: 120, cat: "elixir" }] };
  const v2 = { battle_key: "k3", marcadores: [{ t: 10, cat: "elixir" }, { t: 20, cat: "defensa" }] };
  assert.deepStrictEqual(marcasDeTramo(v1, 0).map((m) => m.t), [5, 50, 60]);
  assert.deepStrictEqual(marcasDeTramo(v1, 1).map((m) => m.t), [120]);
  const porClave = new Map([["k1", { resultado: "derrota" }], ["k2", { resultado: "victoria" }], ["k3", { resultado: "derrota" }]]);
  const derrotas = filasVideos([v1, v2], porClave, { resultado: "derrota" });
  assert.deepStrictEqual(contarCategorias(derrotas), {
    total: 5, lista: [{ cat: "defensa", num: 3 }, { cat: "sin", num: 1 }, { cat: "elixir", num: 1 }],
  });
  assert.deepStrictEqual(contarCategorias([]), { total: 0, lista: [] });
});

const { resumenElixir } = require("../web/static/stats.js");

test("resumenElixir: por resultado, solo repeticiones analizadas, cada partida pesa igual", () => {
  const serieA = [[0, 6, 4], [1, 6, 4], [2, 2, 8], [3, 2, 8]];      // tramo 0-2: +2 ; tramo 2-4: -6
  const v1 = { archivo: "a", tramos: [{ battle_key: "k1", inicio: 0 }, { battle_key: "k2", inicio: 2 }] };
  const v2 = { archivo: "b", battle_key: "k3" };                       // sin analizar
  const v3 = { archivo: "c", battle_key: "k4" };                       // grabación en directo
  const an = { a: { estado: "listo", repeticion: true, fps: 1, serie: serieA }, c: { estado: "listo", repeticion: false, fps: 1, serie: [[0, 5, null]] } };
  const porClave = new Map([["k1", { resultado: "victoria" }], ["k2", { resultado: "derrota" }], ["k3", { resultado: "derrota" }], ["k4", { resultado: "derrota" }]]);
  const r = resumenElixir(filasVideos([v1, v2, v3], porClave, {}), (v) => an[v.archivo] || null);
  assert.deepStrictEqual([r.victoria.n, r.victoria.ventaja, r.victoria.desventaja], [1, 2, 0]);
  assert.deepStrictEqual([r.derrota.n, r.derrota.ventaja, r.derrota.desventaja], [1, -6, 100]);
  assert.deepStrictEqual([r.todas.n, r.todas.ventaja], [2, -2]);
  assert.deepStrictEqual([r.sinAnalizar, r.directo], [1, 1]);
  const vacio = resumenElixir([], () => null);
  assert.deepStrictEqual([vacio.todas.n, vacio.todas.ventaja], [0, null]);
});
