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

test("filtrarVideos: por resultado y por arquetipo rival", () => {
  const porClave = new Map([
    ["k1", { resultado: "derrota", arquetipo_rival: "Golem" }],
    ["k2", { resultado: "victoria", arquetipo_rival: "Golem" }],
    ["k3", { resultado: "derrota", arquetipo_rival: "Globo" }],
  ]);
  const vids = [{ id: 1, battle_key: "k1" }, { id: 2, battle_key: "k2" }, { id: 3, battle_key: "k3" }, { id: 4, battle_key: "?" }];
  const ids = (f) => filtrarVideos(vids, porClave, f).map((v) => v.id);
  assert.deepStrictEqual(ids({}), [1, 2, 3, 4]);                                  // sin filtro: todos
  assert.deepStrictEqual(ids({ resultado: "derrota" }), [1, 3]);
  assert.deepStrictEqual(ids({ resultado: "derrota", arquetipo: "Golem" }), [1]);
  assert.deepStrictEqual(ids({ arquetipo: "Golem" }), [1, 2]);                    // el de batalla desconocida no pasa
});
