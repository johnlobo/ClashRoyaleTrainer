"use strict";

// --- configuración y login ------------------------------------------------

let pb = null;
let batallas = [];   // batallas crudas (sin el campo 'crudo')
let cartas = {};     // catálogo de /cartas.json: id -> {n, i, e, h}; vacío si no está disponible

const { pct, esVict, clasePct, agrupar, matchups, iconoUrl, fiabilidad, prioridad } = Stats;   // ver stats.js

Chart.defaults.animation = false;   // sin animaciones: al cambiar de pestaña las barras parpadeaban

const esc = (t) => String(t ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel) => document.querySelector(sel);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

async function init() {
  const cfg = await fetch("config.json").then((r) => r.json());
  pb = new PocketBase(cfg.pbUrl);
  // La sesión se recupera sola del localStorage (SDK). No llamar a loadFromCookie(): con la
  // cookie vacía borra la sesión guardada.

  $("#btn-login").addEventListener("click", entrar);
  $("#btn-logout").addEventListener("click", salir);
  ["#f-cuenta", "#f-min", "#f-rango", "#f-mazo"].forEach((s) =>
    $(s).addEventListener("change", render));

  iniciarVideos();           // videos.js
  iniciarTabs();
  $("#btn-actualizar").addEventListener("click", actualizarAhora);
  await completarLogin();

  // Renueva la sesión si quedó guardada en el navegador.
  if (pb.authStore.isValid) {
    try { await pb.collection("users").authRefresh(); } catch (_) { pb.authStore.clear(); }
  }
  await actualizarSesion();
}

// Login OIDC por redirección de página completa (sin ventana emergente ni SSE).
// authWithOAuth2() del SDK necesita /api/realtime (EventSource) y una ventana emergente; algunas
// redes corporativas bloquean ese SSE y la ventana se queda en about:blank. Este flujo solo usa
// peticiones normales. La URL de retorno (la propia página) debe estar registrada en Rauthy.
const URL_RETORNO = location.origin + location.pathname;

async function entrar() {
  try {
    const metodos = await pb.collection("users").listAuthMethods();
    const prov = metodos.oauth2?.providers?.find((p) => p.name === "oidc");
    if (!prov) throw new Error("el login no está disponible");
    sessionStorage.setItem("oidc", JSON.stringify({ state: prov.state, verifier: prov.codeVerifier }));
    location.assign(prov.authURL + encodeURIComponent(URL_RETORNO));
  } catch (e) {
    alert("No se pudo iniciar sesión: " + (e?.message || e));
  }
}

// Al volver de Rauthy (?code=...&state=...) canjea el código por la sesión de PocketBase.
async function completarLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return;
  const guardado = JSON.parse(sessionStorage.getItem("oidc") || "null");
  sessionStorage.removeItem("oidc");
  history.replaceState(null, "", location.pathname);   // quita code/state de la barra
  try {
    if (q.has("error")) throw new Error(q.get("error_description") || q.get("error"));
    if (!guardado || guardado.state !== q.get("state")) throw new Error("respuesta de login no válida, inténtalo de nuevo");
    await pb.collection("users").authWithOAuth2Code("oidc", q.get("code"), guardado.verifier, URL_RETORNO);
  } catch (e) {
    alert("No se pudo iniciar sesión: " + (e?.message || e));
  }
}

function salir() {
  pb.authStore.clear();
  actualizarSesion();
}

async function actualizarSesion() {
  const dentro = pb.authStore.isValid;
  $("#btn-login").classList.toggle("hidden", dentro);
  $("#btn-logout").classList.toggle("hidden", !dentro);
  $("#app").classList.toggle("hidden", !dentro);
  $("#bienvenida").classList.toggle("hidden", dentro);
  $("#usuario").textContent = dentro ? (pb.authStore.record?.email || "") : "";
  if (dentro) { await cargarDatos(); pintarLectura(await pedirEstado()); }
}

// --- lectura de batallas a demanda --------------------------------------------------

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedirEstado() {
  try { const r = await fetch("status"); return r.ok ? await r.json() : null; } catch (_) { return null; }
}

function pintarLectura(s, extra) {
  const el = $("#lectura");
  if (!s) { el.textContent = ""; return; }
  if (s.en_curso) { el.textContent = "Leyendo batallas…"; return; }
  const fin = s.ultima_pasada?.fin;
  const errs = Stats.resumenPasada(s.ultima_pasada).errores;
  el.textContent = (fin ? `Última lectura ${Stats.haceTiempo(Date.now() - Date.parse(fin))}` : "Aún sin lecturas")
    + (extra ? " · " + extra : "") + (errs.length ? " · con errores: " + errs.join("; ") : "");
}

// Pide la lectura al servidor (que la hace el mismo hilo del recolector), espera a que termine y
// recarga los datos para que las batallas nuevas salgan ya en el panel.
async function actualizarAhora() {
  const btn = $("#btn-actualizar");
  btn.disabled = true;
  const antes = (await pedirEstado())?.pasadas ?? 0;
  $("#lectura").textContent = "Leyendo batallas…";
  let r, d = {};
  try { r = await fetch("api/recolectar", { method: "POST" }); d = await r.json().catch(() => ({})); }
  catch (_) { $("#lectura").textContent = "No se pudo contactar con el servidor."; btn.disabled = false; return; }
  if (r.status !== 202) {
    $("#lectura").textContent = d.error || `No se pudo pedir la lectura (HTTP ${r.status}).`;
    btn.disabled = false;
    return;
  }
  let s = null;
  for (let i = 0; i < 60; i++) {                       // hasta unos 2 minutos
    await dormir(2000);
    s = await pedirEstado();
    if (s && !s.en_curso && s.pasadas > antes) break;
  }
  if (!s || s.en_curso || s.pasadas <= antes) {
    $("#lectura").textContent = "La lectura tarda más de lo normal; vuelve a mirar en un momento.";
    btn.disabled = false;
    return;
  }
  const { nuevas, errores } = Stats.resumenPasada(s.ultima_pasada);
  await cargarDatos();
  // si había un vídeo elegido para subir, su lista de batallas debe incluir las nuevas
  if ($("#v-fichero").files[0]) {
    const elegida = $("#v-batalla").value;
    await alElegirFichero();
    if (elegida && [...$("#v-batalla").options].some((o) => o.value === elegida)) $("#v-batalla").value = elegida;
  }
  pintarLectura(s, errores.length ? "" : nuevas ? `${nuevas} batalla${nuevas === 1 ? "" : "s"} nueva${nuevas === 1 ? "" : "s"}` : "sin batallas nuevas");
  btn.disabled = false;
}

// --- pestañas ----------------------------------------------------------------

const TABS = ["resumen", "rivales", "mazos", "videos"];
// Los filtros de cuenta/fechas valen para las tres primeras; el mínimo de partidas solo para las tablas.
const FILTROS = { resumen: ["#filtros"], rivales: ["#filtros", "#l-min"], mazos: ["#filtros", "#l-min"], videos: [] };

function mostrarTab(nombre) {
  if (!TABS.includes(nombre)) nombre = "resumen";
  for (const t of TABS) {
    $("#tab-" + t).classList.toggle("hidden", t !== nombre);
    const b = document.querySelector(`.tabs [data-tab="${t}"]`);
    b.classList.toggle("activa", t === nombre);
    b.setAttribute("aria-selected", String(t === nombre));
  }
  $("#filtros").classList.toggle("hidden", !FILTROS[nombre].includes("#filtros"));
  $("#l-min").classList.toggle("hidden", !FILTROS[nombre].includes("#l-min"));
  if (location.hash !== "#" + nombre) history.replaceState(null, "", "#" + nombre);
  // los gráficos dibujados mientras su pestaña estaba oculta no tienen tamaño hasta que se ven
  Object.values(charts).forEach((c) => { c.resize(); c.update("none"); });   // sin animación
}

function iniciarTabs() {
  document.querySelector(".tabs").addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-tab]");
    if (b) mostrarTab(b.dataset.tab);
  });
  mostrarTab(location.hash.slice(1));
}

// --- carga de datos --------------------------------------------------------

async function cargarDatos() {
  $("#estado").textContent = "Cargando…";
  try {
    // Sin el campo 'crudo' (enorme). Los usuarios con login pueden leer batallas.
    batallas = await pb.collection("batallas").getFullList({
      fields: "battle_key,coronas,coronas_rival,jugador,battle_time,tipo,copas_inicio,cambio_copas,modo,resultado,arquetipo,arquetipo_rival,mazo,mazo_rival,mazo_id,n_cartas",
      sort: "battle_time",
      batch: 500,
    });
    cartas = await fetch("cartas.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    poblarCuentas();
    $("#estado").textContent = `${batallas.length} batallas`;
    render();
    await cargarVideos();      // videos.js
  } catch (e) {
    $("#estado").textContent = "Error al cargar: " + (e?.message || e);
  }
}

function poblarCuentas() {
  const cuentas = [...new Set(batallas.map((b) => b.jugador))].sort();
  const sel = $("#f-cuenta");
  const previo = sel.value;
  sel.innerHTML = `<option value="">Todas</option>` +
    cuentas.map((c) => `<option value="${c}">${c}</option>`).join("");
  if (previo) sel.value = previo;
}

// --- utilidades de agregación ---------------------------------------------

function filtradas() {
  const cuenta = $("#f-cuenta").value;
  const dias = Number($("#f-rango").value);
  let desde = 0;
  if (dias > 0) desde = Date.now() - dias * 86400000;
  return batallas.filter((b) => {
    if (cuenta && b.jugador !== cuenta) return false;
    if (desde && Date.parse(b.battle_time.replace(" ", "T")) < desde) return false;
    return true;
  });
}

// --- render ---------------------------------------------------------------

let charts = {};

function render() {
  const rows = filtradas();
  const min = Math.max(1, Number($("#f-min").value) || 1);
  tiles(rows);
  chartModo(rows);
  chartCopas(rows);
  chartLeyendas(rows);
  tablaPrioridad(rows);
  tablaArquetipos(rows, min);
  tablaCartas(rows, min);
  tablaMazos(rows, min);
  tablaEnfrentamientos(rows, min);
}

function tiles(rows) {
  const total = rows.length;
  const vict = rows.filter(esVict).length;
  const porCuenta = agrupar(rows, (b) => b.jugador)
    .sort((a, b) => a.clave.localeCompare(b.clave));
  let html = `
    <div class="tile"><div class="big">${pct(vict, total)}%</div><div class="lbl">Victorias (global)</div></div>
    <div class="tile"><div class="big">${total}</div><div class="lbl">Partidas</div></div>`;
  for (const c of porCuenta) {
    html += `<div class="tile"><div class="big">${pct(c.victorias, c.partidas)}%</div>
      <div class="lbl">${c.clave} · ${c.partidas} part.</div></div>`;
  }
  $("#tiles").innerHTML = html;
}

function dibujar(id, config) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id).getContext("2d"), config);
}

function chartModo(rows) {
  const g = agrupar(rows, (b) => b.modo)
    .filter((x) => x.partidas > 0)
    .sort((a, b) => b.partidas - a.partidas);
  dibujar("#c-modo", {
    type: "bar",
    data: {
      labels: g.map((x) => x.clave),
      datasets: [{
        label: "% victorias",
        data: g.map((x) => pct(x.victorias, x.partidas)),
        backgroundColor: css("--series-1"),
        borderRadius: 4,
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      scales: { y: { beginAtZero: true, max: 100, ticks: { color: css("--text-secondary") } },
                x: { ticks: { color: css("--text-secondary") } } },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { afterLabel: (ctx) => `${g[ctx.dataIndex].partidas} partidas` } },
      },
    },
  });
}

// El color sigue a la cuenta (no a su posición en la lista filtrada): la 1.ª es azul y la 2.ª naranja.
function colorCuenta(tag) {
  const todas = [...new Set(batallas.map((b) => b.jugador))].sort();
  return [css("--series-1"), css("--series-2")][Math.max(0, todas.indexOf(tag)) % 2];
}

const fechaCorta = (ms) => new Date(ms).toLocaleString("es-ES",
  { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function graficoLineas(id, serie) {
  const datasets = Object.keys(serie).sort().map((t) => ({
    label: t, data: serie[t], borderColor: colorCuenta(t), backgroundColor: colorCuenta(t),
    borderWidth: 2, pointRadius: 0, tension: 0,
  }));
  dibujar(id, {
    type: "line",
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false, animation: false,
      scales: {
        x: { type: "linear", ticks: { color: css("--text-secondary"), maxTicksLimit: 8, callback: (v) => fechaCorta(v) } },
        y: { ticks: { color: css("--text-secondary") } },
      },
      plugins: {
        legend: { display: true, labels: { color: css("--text-primary") } },
        tooltip: { callbacks: { title: (it) => fechaCorta(it[0].parsed.x) } },
      },
    },
  });
}

function chartCopas(rows) {
  const serie = Stats.serieCopas(rows);
  const visibles = [...new Set(rows.map((b) => b.jugador))].sort();
  const sin = visibles.filter((c) => !serie[c]);
  $("#copas-nota").textContent = !visibles.length ? ""
    : !Object.keys(serie).length ? "Sin copas de escalera en este periodo."
    : sin.length ? `${sin.join(", ")}: sin copas de escalera (si juega Camino de Leyendas, ver el gráfico de abajo).` : "";
  graficoLineas("#c-copas", serie);
}

function chartLeyendas(rows) {
  const serie = Stats.serieLeyendas(rows);
  const hay = Object.keys(serie).length > 0;
  $("#panel-pol").classList.toggle("hidden", !hay);
  if (hay) graficoLineas("#c-pol", serie);
}

// Celda de % de victorias: solo se colorea si la muestra permite concluir algo; si no, lo dice.
function celdaPct(v, p, etiqueta = "% vict.") {
  const w = pct(v, p), f = fiabilidad(v, p);
  const ic = `IC 95 %: ${Math.round(f.lo * 100)}–${Math.round(f.hi * 100)} %`;
  const marca = f.nivel === "poca" ? `<span class="fiab" title="Solo ${p} partidas: orientativo. ${ic}">poca muestra</span>`
    : f.nivel === "dudosa" ? `<span class="fiab" title="${ic}. No se distingue de un 50 %.">dudoso</span>` : "";
  return `<td class="num wr ${f.nivel === "clara" ? clasePct(w) : ""}" data-label="${etiqueta}" title="${ic}">${w}%${marca}</td>`;
}

function filaTabla(nombre, p, v, extra = "") {
  return `<tr><td class="ancho">${nombre}${extra}</td><td class="num" data-label="Partidas">${p}</td>
    <td class="num" data-label="Victorias">${v}</td>${celdaPct(v, p)}</tr>`;
}

function tablaPrioridad(rows) {
  const cuenta = contadorVideos();          // videos.js
  const p = prioridad(rows).slice(0, 6);
  const f = p[0];
  $("#prio-frase").innerHTML = f ? `El <strong>${Math.round(f.cuota * 100)} %</strong> de tus derrotas son contra
    <strong>${esc(f.arquetipo)}</strong> (${f.derrotas} de ${Math.round(f.derrotas / f.cuota)}).` : "Sin derrotas en este periodo.";
  $("#t-prio tbody").innerHTML = p.map((x) => `<tr>
      <td class="ancho">${esc(x.arquetipo)}${botonVideos(cuenta({ arquetipo: x.arquetipo }), x.arquetipo)}</td>
      <td class="num" data-label="Derrotas">${x.derrotas}</td>
      <td class="num" data-label="De tus derrotas">${Math.round(x.cuota * 100)} %</td>
      <td class="num" data-label="Partidas">${x.partidas}</td>
      ${celdaPct(x.victorias, x.partidas)}</tr>`).join("");
}

function tablaArquetipos(rows, min) {
  const cuenta = contadorVideos();          // videos.js
  const g = agrupar(rows, (b) => b.arquetipo_rival)
    .filter((x) => x.partidas >= min)
    .sort((a, b) => pct(a.victorias, a.partidas) - pct(b.victorias, b.partidas));
  $("#t-arq tbody").innerHTML = g.length
    ? g.map((x) => filaTabla(esc(x.clave), x.partidas, x.victorias,
        botonVideos(cuenta({ arquetipo: x.clave }), x.clave))).join("")
    : `<tr><td colspan="4" class="muted">Sin datos con ${min}+ partidas.</td></tr>`;
}

// --- cartas e iconos --------------------------------------------------------

function iconoCarta(c) {
  const url = iconoUrl(c, cartas);
  const nombre = cartas[String(c.id)]?.n || c.nombre || "?";
  const extra = [c.nivel ? `nivel ${c.nivel}/${c.nivel_max}` : "",
                 c.evolucion === 1 ? "evolución" : c.evolucion === 2 ? "héroe" : ""].filter(Boolean).join(" · ");
  const titulo = esc(extra ? `${nombre} (${extra})` : nombre);
  return url
    ? `<img class="carta" src="${esc(url)}" alt="${esc(nombre)}" title="${titulo}" loading="lazy">`
    : `<span class="carta sin" title="${titulo}">${esc(nombre)}</span>`;
}

function mazoIconos(mazo) {
  return `<div class="mazo">${(mazo || []).map(iconoCarta).join("")}</div>`;
}

// mazo_id -> versión más reciente del mazo (los niveles y la evolución activa pueden variar).
function mazosPorId(rows) {
  const m = new Map();
  for (const b of rows) if (b.mazo_id) m.set(b.mazo_id, b.mazo || []);
  return m;
}

function tablaCartas(rows, min) {
  // Solo 1v1 de 8 cartas; una fila por carta del mazo rival.
  const unoVuno = rows.filter((b) => b.n_cartas === 8);
  const info = new Map();   // id -> carta (para icono y nombre)
  for (const b of unoVuno) for (const c of b.mazo_rival || []) info.set(c.id, c);
  const g = agrupar(unoVuno, (b) => (b.mazo_rival || []).map((c) => c.id))
    .filter((x) => x.partidas >= min)
    .sort((a, b) => pct(a.victorias, a.partidas) - pct(b.victorias, b.partidas))
    .slice(0, 20);
  $("#t-carta tbody").innerHTML = g.length
    ? g.map((x) => {
        const c = info.get(x.clave);
        const nombre = cartas[String(x.clave)]?.n || c?.nombre || x.clave;
        const icono = iconoUrl({ id: x.clave, evolucion: 0 }, cartas);
        const img = icono ? `<img class="carta" src="${esc(icono)}" alt="" loading="lazy">` : "";
        return filaTabla(`<span class="celda-carta">${img}${esc(nombre)}</span>`, x.partidas, x.victorias);
      }).join("")
    : `<tr><td colspan="4" class="muted">Sin datos con ${min}+ partidas.</td></tr>`;
}

function tablaMazos(rows, min) {
  const soloMazo = rows.filter((b) => b.mazo_id);
  const mazos = mazosPorId(soloMazo);
  const modo = new Map();
  for (const b of soloMazo) {
    if (!modo.has(b.mazo_id)) modo.set(b.mazo_id, new Set());
    modo.get(b.mazo_id).add(b.modo);
  }
  const g = agrupar(soloMazo, (b) => b.mazo_id)
    .filter((x) => x.partidas >= min)
    .sort((a, b) => b.partidas - a.partidas);
  $("#t-mazo tbody").innerHTML = g.length
    ? g.map((x) => {
        const m = [...(modo.get(x.clave) || [])].map(esc).join(", ");
        return `<tr><td class="ancho">${mazoIconos(mazos.get(x.clave))}</td>
          <td class="ancho" data-label="Modo">${m}</td><td class="num" data-label="Partidas">${x.partidas}</td>
          <td class="num" data-label="Victorias">${x.victorias}</td>
          ${celdaPct(x.victorias, x.partidas)}</tr>`;
      }).join("")
    : `<tr><td colspan="5" class="muted">Sin mazos con ${min}+ partidas.</td></tr>`;
}

// Enfrentamientos: mi mazo contra cada arquetipo rival, del peor al mejor %.
function tablaEnfrentamientos(rows, min) {
  const soloMazo = rows.filter((b) => b.mazo_id);
  const mazos = mazosPorId(soloMazo);

  // Selector de mazo: los que tienen alguna partida, de más a menos jugados.
  const sel = $("#f-mazo");
  const previo = sel.value;
  const uso = agrupar(soloMazo, (b) => b.mazo_id).filter((u) => u.partidas >= min)
    .sort((a, b) => b.partidas - a.partidas);
  const arq = new Map();
  for (const b of soloMazo) arq.set(b.mazo_id, b.arquetipo || "Otro");
  const vistos = new Map();
  sel.innerHTML = `<option value="">Todos los mazos</option>` + uso.map((u) => {
    const base = arq.get(u.clave);
    const n = (vistos.get(base) || 0) + 1; vistos.set(base, n);
    return `<option value="${esc(u.clave)}">${esc(base)}${n > 1 ? " #" + n : ""} · ${u.partidas} partidas</option>`;
  }).join("");
  sel.value = uso.some((u) => u.clave === previo) ? previo : "";

  const mazoId = sel.value;
  $("#mazo-elegido").innerHTML = mazoId ? mazoIconos(mazos.get(mazoId)) : "";
  const g = matchups(rows, min, mazoId);
  const cuenta = contadorVideos();          // videos.js
  const ocultas = matchups(rows, 1, mazoId).length - g.length;
  $("#t-enf tbody").innerHTML = g.length
    ? g.map((x) => {
        return `<tr><td class="ancho">${mazoId ? "" : mazoIconos(mazos.get(x.mazo_id))}${esc(x.arquetipo)}${botonVideos(cuenta({ arquetipo: x.arquetipo, mazo_id: x.mazo_id }), x.arquetipo, x.mazo_id)}</td>
          <td class="num" data-label="Partidas">${x.partidas}</td><td class="num" data-label="Victorias">${x.victorias}</td>
          ${celdaPct(x.victorias, x.partidas)}</tr>`;
      }).join("")
    : `<tr><td colspan="4" class="muted">Sin enfrentamientos con ${min}+ partidas.</td></tr>`;
  $("#enf-ocultos").textContent = ocultas > 0
    ? `${ocultas} enfrentamiento(s) con menos de ${min} partidas no se muestran (muestra demasiado pequeña).` : "";
}

init();
