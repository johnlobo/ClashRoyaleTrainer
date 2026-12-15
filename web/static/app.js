"use strict";

// --- configuración y login ------------------------------------------------

let pb = null;
let batallas = [];   // batallas crudas (sin el campo 'crudo')
let perfiles = [];

const $ = (sel) => document.querySelector(sel);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

async function init() {
  const cfg = await fetch("config.json").then((r) => r.json());
  pb = new PocketBase(cfg.pbUrl);
  pb.authStore.loadFromCookie?.(document.cookie);

  $("#btn-login").addEventListener("click", entrar);
  $("#btn-logout").addEventListener("click", salir);
  ["#f-cuenta", "#f-min", "#f-rango"].forEach((s) =>
    $(s).addEventListener("change", render));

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
  if (dentro) await cargarDatos();
}

// --- carga de datos --------------------------------------------------------

async function cargarDatos() {
  $("#estado").textContent = "Cargando…";
  try {
    // Sin el campo 'crudo' (enorme). Los usuarios con login pueden leer batallas.
    batallas = await pb.collection("batallas").getFullList({
      fields: "jugador,battle_time,modo,resultado,arquetipo,arquetipo_rival,mazo,mazo_rival,mazo_id,n_cartas",
      sort: "battle_time",
      batch: 500,
    });
    perfiles = await pb.collection("perfiles").getFullList({
      fields: "jugador,capturado,copas",
      sort: "capturado",
      batch: 500,
    });
    poblarCuentas();
    $("#estado").textContent = `${batallas.length} batallas`;
    render();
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

function pct(v, p) { return p ? Math.round((100 * v) / p) : 0; }
function esVict(b) { return b.resultado === "victoria"; }

// Agrupa [{clave, partidas, victorias}] por una función de clave.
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

function clasePct(p) { return p < 45 ? "lo" : p > 55 ? "hi" : ""; }

// --- render ---------------------------------------------------------------

let charts = {};

function render() {
  const rows = filtradas();
  const min = Math.max(1, Number($("#f-min").value) || 1);
  tiles(rows);
  chartModo(rows);
  chartCopas();
  tablaArquetipos(rows, min);
  tablaCartas(rows, min);
  tablaMazos(rows, min);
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

function chartCopas() {
  const cuenta = $("#f-cuenta").value;
  const serie = (tag, color) => {
    const pts = perfiles.filter((p) => p.jugador === tag && p.copas != null)
      .map((p) => ({ x: p.capturado, y: p.copas }));
    return { label: tag, data: pts, borderColor: color, backgroundColor: color,
             borderWidth: 2, pointRadius: 0, tension: 0.2 };
  };
  const cuentas = cuenta ? [cuenta] : [...new Set(perfiles.map((p) => p.jugador))].sort();
  const colores = [css("--series-1"), css("--series-2")];
  const datasets = cuentas.map((t, i) => serie(t, colores[i % colores.length]));
  dibujar("#c-copas", {
    type: "line",
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false,
      scales: {
        x: { type: "category", labels: [...new Set(perfiles.map((p) => p.capturado))].sort(),
             ticks: { color: css("--text-secondary"), maxTicksLimit: 8 } },
        y: { ticks: { color: css("--text-secondary") } },
      },
      plugins: { legend: { display: datasets.length > 1, labels: { color: css("--text-primary") } } },
    },
  });
}

function filaTabla(nombre, p, v, extra = "") {
  const w = pct(v, p);
  return `<tr><td>${nombre}${extra}</td><td class="num">${p}</td><td class="num">${v}</td>
    <td class="num wr ${clasePct(w)}">${w}%</td></tr>`;
}

function tablaArquetipos(rows, min) {
  const g = agrupar(rows, (b) => b.arquetipo_rival)
    .filter((x) => x.partidas >= min)
    .sort((a, b) => pct(a.victorias, a.partidas) - pct(b.victorias, b.partidas));
  $("#t-arq tbody").innerHTML = g.length
    ? g.map((x) => filaTabla(x.clave, x.partidas, x.victorias)).join("")
    : `<tr><td colspan="4" class="muted">Sin datos con ${min}+ partidas.</td></tr>`;
}

function tablaCartas(rows, min) {
  // Solo 1v1 de 8 cartas; una fila por carta del mazo rival.
  const unoVuno = rows.filter((b) => b.n_cartas === 8);
  const g = agrupar(unoVuno, (b) => (b.mazo_rival || []).map((c) => c.nombre))
    .filter((x) => x.partidas >= min)
    .sort((a, b) => pct(a.victorias, a.partidas) - pct(b.victorias, b.partidas))
    .slice(0, 20);
  $("#t-carta tbody").innerHTML = g.length
    ? g.map((x) => filaTabla(x.clave, x.partidas, x.victorias)).join("")
    : `<tr><td colspan="4" class="muted">Sin datos con ${min}+ partidas.</td></tr>`;
}

function tablaMazos(rows, min) {
  const soloMazo = rows.filter((b) => b.mazo_id);
  const etiqueta = new Map();   // mazo_id -> nombres de cartas (primera vez visto)
  const modo = new Map();
  for (const b of soloMazo) {
    if (!etiqueta.has(b.mazo_id))
      etiqueta.set(b.mazo_id, (b.mazo || []).map((c) => c.nombre).sort().join(", "));
    if (!modo.has(b.mazo_id)) modo.set(b.mazo_id, new Set());
    modo.get(b.mazo_id).add(b.modo);
  }
  const g = agrupar(soloMazo, (b) => b.mazo_id)
    .filter((x) => x.partidas >= min)
    .sort((a, b) => b.partidas - a.partidas);
  $("#t-mazo tbody").innerHTML = g.length
    ? g.map((x) => {
        const w = pct(x.victorias, x.partidas);
        const m = [...(modo.get(x.clave) || [])].join(", ");
        return `<tr><td><div class="deck">${etiqueta.get(x.clave) || x.clave}</div></td>
          <td>${m}</td><td class="num">${x.partidas}</td><td class="num">${x.victorias}</td>
          <td class="num wr ${clasePct(w)}">${w}%</td></tr>`;
      }).join("")
    : `<tr><td colspan="5" class="muted">Sin mazos con ${min}+ partidas.</td></tr>`;
}

init();
