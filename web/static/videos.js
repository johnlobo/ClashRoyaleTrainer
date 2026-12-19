"use strict";

// Biblioteca de vídeos de partidas (fase 2). Usa funciones y variables de app.js (pb, batallas, $, esc,
// mazoIconos), que se llaman siempre después de iniciar sesión. Los ficheros están en el servidor
// (api/videos, videos/<id>.mp4); los datos de cada vídeo, en la colección 'videos' de PocketBase.
//
// Un vídeo puede contener varias partidas: cada una es un «tramo» {battle_key, inicio en segundos}.
// battle_key del registro es siempre la batalla del primer tramo (los vídeos antiguos solo tienen ese).

let videos = [];            // registros de PocketBase
let metas = {};             // archivo -> {estado, duracion, tamano, error}, del servidor de ficheros
let videoActual = null;     // registro abierto en el visor
let tramos = [];            // partidas del vídeo abierto, ordenadas por inicio
let marcadores = [];        // [{t: segundos, nota, cat}] del vídeo abierto (cat: ver Stats.CATEGORIAS)
let tramoVisible = 0;       // índice del tramo que se está reproduciendo
let sinGuardar = false;
let filtroMazo = "";        // mazo_id al que se ha filtrado desde la tabla de enfrentamientos ("" = ninguno)
let temporizador = null;
let faltaColeccion = false; // la colección 'videos' aún no está aplicada en PocketBase
let analisis = null;        // resultado de /api/videos/<id>/analisis del vídeo abierto
let analisisVideos = {};    // archivo -> análisis de cada vídeo (para comparar entre partidas)
// Versión del análisis que da por buena esta web. La 1 leía mal las grabaciones en directo
// (su barra está en otro sitio, y el nombre rosa del rival podía tomarse por la barra del rival).
const VERSION_ANALISIS = 2;
const desfasado = (a) => !!a && a.estado === "listo" && (a.version || 1) < VERSION_ANALISIS;
let graficoElixir = null;
let sondeoAnalisis = null;

const porClave = () => new Map(batallas.map((b) => [b.battle_key, b]));
const duracionDe = (v) => metas[v.archivo]?.duracion ?? null;

async function cargarVideos() {
  try {
    videos = await pb.collection("videos").getFullList({ sort: "-creado", batch: 200 });
    faltaColeccion = false;
  } catch (e) {
    videos = [];
    faltaColeccion = e?.status === 404;
    if (!faltaColeccion) $("#v-aviso").textContent = "No se pudieron cargar los vídeos: " + (e?.message || e);
  }
  await refrescarMetas();
  renderVideos();
  refrescarEnlaces();
}

// Las tablas de rivales y enfrentamientos llevan junto a cada fila cuántas partidas en vídeo tiene.
function refrescarEnlaces() {
  if (typeof render === "function") render();
}

// Devuelve f -> nº de partidas en vídeo que cumplen el filtro f ({arquetipo, mazo_id}).
function contadorVideos() {
  const mapa = porClave();
  return (f) => Stats.filasVideos(videos, mapa, f).length;
}

function botonVideos(n, arquetipo, mazoId) {
  return n ? `<button class="vid" data-arq="${esc(arquetipo)}" data-mazo="${esc(mazoId || "")}"
    title="Ver ${n === 1 ? "la partida en vídeo" : "las " + n + " partidas en vídeo"}">▶ ${n}</button>` : "";
}

// Salta a la pestaña Vídeos con el filtro de una fila de las tablas.
function irAVideos(arquetipo, mazoId) {
  filtroMazo = mazoId || "";
  $("#v-f-res").value = "";
  $("#v-f-arq").value = arquetipo || "";
  renderVideos();
  mostrarTab("videos");
  $("#panel-videos").scrollIntoView({ behavior: "smooth", block: "start" });
}

// Estado de cada fichero en el servidor; mientras alguno se convierte, vuelve a mirar cada 3 s.
async function refrescarMetas() {
  await Promise.all(videos.map(async (v) => {
    try {
      const r = await fetch("api/videos/" + encodeURIComponent(v.archivo));
      metas[v.archivo] = r.ok ? await r.json() : { estado: "falta" };
    } catch (_) { metas[v.archivo] = { estado: "falta" }; }
  }));
  await Promise.all(videos.filter((v) => metas[v.archivo]?.estado === "listo").map(async (v) => {
    try {
      const r = await fetch(urlAnalisis(v));
      const d = r.ok ? await r.json() : null;
      analisisVideos[v.archivo] = d && d.estado !== "sin_analizar" ? d : null;
    } catch (_) { /* se queda el anterior */ }
  }));
  // si el vídeo abierto en el visor tiene un análisis distinto (p. ej. reanalizado con «pendientes»), se repinta
  const nuevo = videoActual && analisisVideos[videoActual.archivo];
  if (nuevo && (nuevo.estado !== analisis?.estado || nuevo.version !== analisis?.version)) { analisis = nuevo; pintarAnalisis(); }
  clearTimeout(temporizador);
  if (videos.some((v) => metas[v.archivo]?.estado === "procesando" || analisisVideos[v.archivo]?.estado === "procesando")) {
    temporizador = setTimeout(async () => { await refrescarMetas(); renderVideos(); }, 4000);
  }
}

// --- lista: una fila por partida -----------------------------------------------

const ESTADOS = { procesando: "Convirtiendo…", listo: "Listo", error: "Error", falta: "Fichero no disponible" };
const FECHA = { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" };

function etiquetaBatalla(b) {
  const f = new Date(b.battle_time.replace(" ", "T")).toLocaleString("es-ES", FECHA);
  const res = b.resultado === "victoria" ? "Victoria" : b.resultado === "derrota" ? "Derrota" : "Empate";
  const rival = b.arquetipo_rival ? ` vs ${b.arquetipo_rival}` : "";
  return `${f} · ${b.jugador} · ${b.modo} · ${res} ${b.coronas}-${b.coronas_rival}${rival}`;
}

function renderVideos() {
  $("#v-sin-coleccion").classList.toggle("hidden", !faltaColeccion);
  $("#v-contenido").classList.toggle("hidden", faltaColeccion);
  if (faltaColeccion) return;

  if (!videos.some((v) => metas[v.archivo]?.estado === "procesando") && /^Subido/.test($("#v-progreso").textContent))
    $("#v-progreso").textContent = "";   // ya terminó la conversión
  const mapa = porClave();
  // el filtro de arquetipo lista los de las batallas que tienen vídeo
  const sel = $("#v-f-arq"), previo = sel.value;
  const arqs = [...new Set(videos.flatMap((v) => Stats.tramosDe(v).map((t) => mapa.get(t.battle_key)?.arquetipo_rival)).filter(Boolean))].sort();
  sel.innerHTML = `<option value="">Todos los arquetipos</option>` +
    arqs.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
  sel.value = arqs.includes(previo) ? previo : "";

  const chip = $("#v-chip");
  const conMazo = filtroMazo ? [...batallas].reverse().find((b) => b.mazo_id === filtroMazo) : null;
  if (filtroMazo && !conMazo) filtroMazo = "";          // ese mazo ya no está en los datos
  chip.classList.toggle("hidden", !filtroMazo);
  chip.innerHTML = filtroMazo ? `<span class="chip">Solo partidas con este mazo ${mazoIconos(conMazo.mazo)}
    <button data-accion="quitar-mazo" title="Quitar este filtro" aria-label="Quitar el filtro de mazo">✕</button></span>` : "";

  const filas = Stats.filasVideos(videos, mapa,
    { resultado: $("#v-f-res").value, arquetipo: sel.value, mazo_id: filtroMazo }, duracionDe);
  pintarCategorias(filas);
  pintarResumenElixir(filas);
  $("#t-videos tbody").innerHTML = filas.length ? filas.map((f) => {
    const b = f.batalla, m = metas[f.video.archivo] || {};
    const fecha = b ? new Date(b.battle_time.replace(" ", "T")).toLocaleString("es-ES", FECHA) : "—";
    const res = b ? `<span class="wr ${b.resultado === "victoria" ? "hi" : b.resultado === "derrota" ? "lo" : ""}">${esc(b.resultado)} ${b.coronas}-${b.coronas_rival}</span>` : "—";
    const rango = Stats.fmtTiempo(f.tramo.inicio) + (f.fin != null ? "–" + Stats.fmtTiempo(f.fin) : "");
    const estado = esc(ESTADOS[m.estado] || "…") + (m.estado === "error" ? `: ${esc(m.error || "")}` : "");
    return `<tr class="${f.i > 0 ? "cont" : ""}" title="${esc(f.video.nombre || "")}">
      <td data-label="Fecha">${fecha}</td><td data-label="Cuenta">${esc(b?.jugador || "—")}</td>
      <td data-label="Modo">${esc(b?.modo || "—")}</td><td data-label="Resultado">${res}</td>
      <td data-label="Rival">${esc(b?.arquetipo_rival || "—")}</td>
      <td class="num" data-label="En el vídeo">${rango}</td>
      <td class="num" data-label="Marcas">${f.marcas || ""}</td>
      <td data-label="Estado">${estado}</td>
      <td class="acciones ancho">
        ${m.estado === "listo" ? `<button class="btn" data-accion="ver" data-id="${esc(f.video.id)}" data-i="${f.i}">Ver</button>` : ""}
        <button class="btn sec" data-accion="borrar" data-id="${esc(f.video.id)}">Borrar vídeo</button>
      </td></tr>`;
  }).join("") : `<tr><td colspan="9" class="muted">${videos.length ? "Ninguna partida cumple el filtro." : "Aún no hay vídeos. Sube el primero arriba."}</td></tr>`;
}

async function accionLista(ev) {
  const btn = ev.target.closest("button[data-accion]");
  if (!btn) return;
  const v = videos.find((x) => x.id === btn.dataset.id);
  if (!v) return;
  if (btn.dataset.accion === "ver") return abrirVisor(v, Number(btn.dataset.i) || 0);
  const n = Stats.tramosDe(v).length;
  if (!confirm(`¿Borrar el vídeo «${v.nombre || "sin nombre"}» entero, con ${n === 1 ? "su partida" : "sus " + n + " partidas"}, marcadores y notas? No se puede deshacer.`)) return;
  try {
    await pb.collection("videos").delete(v.id);
    await fetch("api/videos/" + encodeURIComponent(v.archivo), { method: "DELETE" });
    if (videoActual?.id === v.id) cerrarVisor(true);
    await cargarVideos();
  } catch (e) { alert("No se pudo borrar: " + (e?.message || e)); }
}

// --- subida -----------------------------------------------------------------

// Duración del fichero según el navegador (0 si no puede leerlo, p. ej. algunos .mkv).
function duracionLocal(f) {
  return new Promise((resolver) => {
    const v = document.createElement("video"), url = URL.createObjectURL(f);
    const fin = (ms) => { URL.revokeObjectURL(url); resolver(ms); };
    v.preload = "metadata";
    v.onloadedmetadata = () => fin(isFinite(v.duration) ? v.duration * 1000 : 0);
    v.onerror = () => fin(0);
    setTimeout(() => fin(0), 4000);
    v.src = url;
  });
}

async function alElegirFichero() {
  const f = $("#v-fichero").files[0];
  const sel = $("#v-batalla");
  const recientes = [...batallas].reverse().slice(0, 60);
  const usadas = new Set(videos.flatMap((v) => Stats.tramosDe(v).map((t) => t.battle_key)));
  let sugerida = null;
  if (f) sugerida = Stats.sugerirBatalla(recientes, f.lastModified, await duracionLocal(f));
  sel.innerHTML = `<option value="">— elige la batalla —</option>` + recientes.map((b) =>
    `<option value="${esc(b.battle_key)}">${esc(etiquetaBatalla(b))}${usadas.has(b.battle_key) ? " (ya tiene vídeo)" : ""}${b === sugerida ? " — sugerida" : ""}</option>`).join("");
  if (sugerida) sel.value = sugerida.battle_key;
  $("#v-subir").disabled = !f;
}

function subir() {
  const f = $("#v-fichero").files[0], clave = $("#v-batalla").value;
  if (!f) return;
  if (!clave) return alert("Elige a qué batalla corresponde el vídeo (si tiene varias partidas, la primera; las demás se añaden luego en el visor).");
  const datos = new FormData();
  datos.append("video", f);
  const xhr = new XMLHttpRequest();
  $("#v-subir").disabled = true;
  xhr.open("POST", "api/videos");
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) $("#v-progreso").textContent = `Subiendo… ${Math.round((100 * e.loaded) / e.total)} %`;
  };
  xhr.onerror = () => { $("#v-progreso").textContent = "Error de red al subir."; $("#v-subir").disabled = false; };
  xhr.onload = async () => {
    let r = {};
    try { r = JSON.parse(xhr.responseText); } catch (_) {}
    if (xhr.status !== 202) {
      $("#v-progreso").textContent = "No se pudo subir: " + (r.error || "HTTP " + xhr.status);
      $("#v-subir").disabled = false;
      return;
    }
    try {
      await pb.collection("videos").create({
        battle_key: clave, tramos: [{ battle_key: clave, inicio: 0 }],
        archivo: r.id, nombre: r.nombre, marcadores: [], notas: "",
      });
      $("#v-progreso").textContent = "Subido. Se está convirtiendo…";
      $("#v-fichero").value = "";
      $("#v-batalla").innerHTML = `<option value="">— elige primero el vídeo —</option>`;
      await cargarVideos();
    } catch (e) {
      // sin registro en PocketBase el fichero quedaría huérfano
      await fetch("api/videos/" + encodeURIComponent(r.id), { method: "DELETE" });
      $("#v-progreso").textContent = "No se pudo registrar el vídeo: " + (e?.message || e);
      $("#v-subir").disabled = false;
    }
  };
  xhr.send(datos);
}

// --- visor: partidas del vídeo, marcadores y notas ---------------------------------

function abrirVisor(v, i) {
  const video = $("#v-video");
  if (videoActual?.id === v.id && !$("#v-visor").classList.contains("hidden")) {
    // mismo vídeo ya abierto: solo saltar a la partida pedida, sin perder lo que se esté editando
    video.currentTime = tramos[i]?.inicio || 0;
    video.play();
    $("#v-visor").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  if (sinGuardar && !confirm("Hay cambios sin guardar en el vídeo abierto. ¿Descartarlos?")) return;
  videoActual = v;
  tramos = Stats.tramosDe(v);
  marcadores = (v.marcadores || []).map((m) => ({ t: m.t, nota: m.nota || "", cat: m.cat || "" }));
  tramoVisible = Math.min(i, tramos.length - 1);
  $("#v-notas").value = v.notas || "";
  const destino = tramos[tramoVisible].inicio;
  video.src = "videos/" + encodeURIComponent(v.archivo) + ".mp4";
  video.addEventListener("loadedmetadata", () => { if (destino > 0) video.currentTime = destino; }, { once: true });
  setSinGuardar(false);
  pintarContexto();
  renderTramos();
  renderMarcas();
  cargarAnalisis();
  $("#v-visor").classList.remove("hidden");
  $("#v-visor").scrollIntoView({ behavior: "smooth", block: "start" });
}

function cerrarVisor(forzar) {
  if (!forzar && sinGuardar && !confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) return;
  $("#v-video").pause();
  $("#v-video").removeAttribute("src");
  $("#v-visor").classList.add("hidden");
  clearTimeout(sondeoAnalisis);
  videoActual = null;
  setSinGuardar(false);
}

function setSinGuardar(si) {
  sinGuardar = si;
  $("#v-guardado").textContent = si ? "Cambios sin guardar" : "";
  $("#v-guardar").disabled = !si;
}

// Título y mazos de la partida que se está viendo.
function pintarContexto() {
  const t = tramos[tramoVisible];
  const b = t ? porClave().get(t.battle_key) : null;
  $("#v-titulo").textContent = b ? etiquetaBatalla(b)
    : tramos.length > 1 ? "Elige la batalla de esta partida" : videoActual?.nombre || "Vídeo";
  $("#v-mazos").innerHTML = b ? `<div><span class="muted small">Mi mazo</span>${mazoIconos(b.mazo)}</div>
    <div><span class="muted small">Mazo rival</span>${mazoIconos(b.mazo_rival)}</div>` : "";
}

function opcionesBatalla(seleccion) {
  const lista = [...batallas].reverse().slice(0, 60);
  const propia = porClave().get(seleccion);
  if (propia && !lista.includes(propia)) lista.push(propia);   // una batalla antigua ya enlazada
  return `<option value="">— elige la batalla —</option>` + lista.map((b) =>
    `<option value="${esc(b.battle_key)}"${b.battle_key === seleccion ? " selected" : ""}>${esc(etiquetaBatalla(b))}</option>`).join("");
}

function renderTramos() {
  $("#v-tramos").innerHTML = tramos.map((t, i) => `<li data-i="${i}" class="${i === tramoVisible ? "activa" : ""}">
    <button class="t" data-accion="ir-tramo" data-i="${i}" title="Ir al inicio de esta partida">▶</button>
    <select data-campo="batalla" data-i="${i}" aria-label="Batalla">${opcionesBatalla(t.battle_key)}</select>
    <label class="muted small">empieza en <input type="text" data-campo="inicio" data-i="${i}" value="${Stats.fmtTiempo(t.inicio)}" size="7"></label>
    <button class="t" data-accion="aqui" data-i="${i}" title="Poner el inicio de esta partida en la posición actual del vídeo">⏱ aquí</button>
    <button class="x" data-accion="quitar-tramo" data-i="${i}" ${tramos.length === 1 ? "disabled" : ""} title="Quitar esta partida del vídeo">✕</button></li>`).join("");
}

function ordenarTramos() {
  const activo = tramos[tramoVisible];
  tramos.sort((a, b) => a.inicio - b.inicio);
  tramoVisible = Math.max(0, tramos.indexOf(activo));
}

function accionTramos(ev) {
  const btn = ev.target.closest("button[data-accion]");
  if (!btn) return;
  const i = Number(btn.dataset.i), video = $("#v-video");
  if (btn.dataset.accion === "ir-tramo") { video.currentTime = tramos[i].inicio; video.play(); }
  else if (btn.dataset.accion === "aqui") {
    tramos[i].inicio = Math.floor(video.currentTime || 0);
    ordenarTramos(); setSinGuardar(true); renderTramos(); pintarContexto(); pintarAnalisis();
  } else if (btn.dataset.accion === "quitar-tramo" && tramos.length > 1) {
    tramos.splice(i, 1);
    tramoVisible = Stats.tramoActivo(tramos, video.currentTime || 0);
    setSinGuardar(true); renderTramos(); pintarContexto();
  }
}

function cambioTramos(ev) {
  const el = ev.target, i = Number(el.dataset.i);
  if (el.dataset.campo === "batalla") {
    tramos[i].battle_key = el.value;
  } else if (el.dataset.campo === "inicio") {
    const seg = Stats.parseTiempo(el.value);
    if (seg == null) { alert("Tiempo no válido. Escríbelo como m:ss, por ejemplo 4:35."); return renderTramos(); }
    tramos[i].inicio = seg;
    ordenarTramos();
  } else return;
  setSinGuardar(true);
  renderTramos();
  pintarContexto();
  pintarAnalisis();
}

function anadirTramo() {
  tramos.push({ battle_key: "", inicio: Math.floor($("#v-video").currentTime || 0) });
  tramoVisible = tramos.length - 1;
  ordenarTramos();
  setSinGuardar(true);
  renderTramos();
  pintarContexto();
  $(`#v-tramos li.activa select`)?.focus();
}

// Al reproducir, el título y los mazos siguen a la partida que se está viendo.
function alAvanzar() {
  if (graficoElixir) graficoElixir.draw();
  const a = Stats.tramoActivo(tramos, $("#v-video").currentTime || 0);
  if (a === tramoVisible) return;
  tramoVisible = a;
  document.querySelectorAll("#v-tramos li").forEach((li, k) => li.classList.toggle("activa", k === a));
  pintarContexto();
}

function renderMarcas() {
  marcadores.sort((a, b) => a.t - b.t);
  $("#v-marcas").innerHTML = marcadores.length ? marcadores.map((m, i) =>
    `<li><button class="t" data-i="${i}" data-accion="ir" title="Ir a este momento">${Stats.fmtTiempo(m.t)}</button>
      <select data-i="${i}" data-campo="cat" aria-label="Tipo"><option value="">— tipo —</option>${Stats.CATEGORIAS.map(([k, n]) =>
        `<option value="${k}"${m.cat === k ? " selected" : ""}>${n}</option>`).join("")}</select>
      <input type="text" data-i="${i}" value="${esc(m.nota)}" placeholder="Qué pasó aquí…" maxlength="500">
      <button class="x" data-i="${i}" data-accion="quitar" title="Quitar marcador">✕</button></li>`).join("")
    : `<li class="muted small">Sin marcadores. Pausa el vídeo y pulsa «Marcar aquí».</li>`;
}

function marcarAqui() {
  const t = Math.floor($("#v-video").currentTime || 0);
  marcadores.push({ t, nota: "", cat: "" });
  setSinGuardar(true);
  renderMarcas();
  const i = marcadores.findIndex((m) => m.t === t && m.nota === "");
  $(`#v-marcas input[data-i="${i}"]`)?.focus();
}

async function guardarVisor() {
  if (!videoActual) return;
  if (tramos.some((t) => !t.battle_key)) return alert("Elige la batalla de cada partida del vídeo.");
  if (new Set(tramos.map((t) => t.battle_key)).size !== tramos.length)
    return alert("Una misma batalla no puede aparecer dos veces en el mismo vídeo.");
  const datos = {
    marcadores: marcadores.map((m) => (m.cat ? { t: m.t, nota: m.nota.trim(), cat: m.cat } : { t: m.t, nota: m.nota.trim() })),
    notas: $("#v-notas").value,
    tramos: tramos.map((t) => ({ battle_key: t.battle_key, inicio: t.inicio })),
    battle_key: tramos[0].battle_key,
  };
  try {
    const nuevo = await pb.collection("videos").update(videoActual.id, datos);
    videos = videos.map((v) => (v.id === nuevo.id ? nuevo : v));
    videoActual = nuevo;
    setSinGuardar(false);
    renderVideos();
    refrescarEnlaces();
  } catch (e) { alert("No se pudo guardar: " + (e?.message || e)); }
}

function iniciarVideos() {
  $("#v-fichero").addEventListener("change", alElegirFichero);
  $("#v-subir").addEventListener("click", subir);
  ["#v-f-res", "#v-f-arq"].forEach((s) => $(s).addEventListener("change", renderVideos));
  $("#t-videos").addEventListener("click", accionLista);
  $("#v-chip").addEventListener("click", (ev) => {
    if (ev.target.closest('button[data-accion="quitar-mazo"]')) { filtroMazo = ""; renderVideos(); }
  });
  ["#t-arq", "#t-enf"].forEach((t) => $(t).addEventListener("click", (ev) => {
    const b = ev.target.closest("button.vid");
    if (b) irAVideos(b.dataset.arq, b.dataset.mazo);
  }));
  $("#v-marcar").addEventListener("click", marcarAqui);
  $("#v-guardar").addEventListener("click", guardarVisor);
  $("#v-cerrar").addEventListener("click", () => cerrarVisor(false));
  $("#v-notas").addEventListener("input", () => setSinGuardar(true));
  $("#v-video").addEventListener("timeupdate", alAvanzar);
  $("#v-add-tramo").addEventListener("click", anadirTramo);
  $("#v-analizar").addEventListener("click", lanzarAnalisis);
  $("#v-elixir-res").addEventListener("click", (ev) => { if (ev.target.closest("#v-analizar-todos")) analizarPendientes(); });
  $("#v-video").addEventListener("seeked", () => graficoElixir && graficoElixir.draw());
  $("#v-tramos").addEventListener("click", accionTramos);
  $("#v-tramos").addEventListener("change", cambioTramos);
  $("#v-marcas").addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-accion]");
    if (!btn) return;
    const i = Number(btn.dataset.i);
    if (btn.dataset.accion === "ir") { $("#v-video").currentTime = marcadores[i].t; $("#v-video").play(); }
    else { marcadores.splice(i, 1); setSinGuardar(true); renderMarcas(); }
  });
  $("#v-marcas").addEventListener("change", (ev) => {
    if (ev.target.matches('select[data-campo="cat"]')) { marcadores[Number(ev.target.dataset.i)].cat = ev.target.value; setSinGuardar(true); }
  });
  $("#v-marcas").addEventListener("input", (ev) => {
    if (ev.target.matches("input[data-i]")) { marcadores[Number(ev.target.dataset.i)].nota = ev.target.value; setSinGuardar(true); }
  });
  window.addEventListener("beforeunload", (ev) => { if (sinGuardar) { ev.preventDefault(); ev.returnValue = ""; } });
}

// --- análisis de elixir (fase 2b) ----------------------------------------------------------

function urlAnalisis(v) { return "api/videos/" + encodeURIComponent(v.archivo) + "/analisis"; }

async function cargarAnalisis() {
  const v = videoActual;
  clearTimeout(sondeoAnalisis);
  analisis = null;
  pintarAnalisis();
  if (!v) return;
  let d = null;
  try { const r = await fetch(urlAnalisis(v)); d = r.ok ? await r.json() : null; } catch (_) {}
  if (d?.estado === "sin_analizar") d = null;
  if (videoActual !== v) return;                       // se abrió otro vídeo mientras tanto
  analisis = d;
  if (analisisVideos[v.archivo]?.estado !== d?.estado) { analisisVideos[v.archivo] = d; renderVideos(); }
  pintarAnalisis();
  if (d?.estado === "procesando") sondeoAnalisis = setTimeout(cargarAnalisis, 3000);
}

async function lanzarAnalisis() {
  if (!videoActual) return;
  $("#v-analizar").disabled = true;
  try {
    const r = await fetch(urlAnalisis(videoActual), { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (r.status !== 202) {
      $("#v-analisis-estado").textContent = d.error || "No se pudo lanzar el análisis (HTTP " + r.status + ").";
      $("#v-analizar").disabled = false;
      return;
    }
  } catch (_) {
    $("#v-analisis-estado").textContent = "No se pudo contactar con el servidor.";
    $("#v-analizar").disabled = false;
    return;
  }
  cargarAnalisis();
}

function pintarAnalisis() {
  const a = analisis, viejo = desfasado(a), listo = a?.estado === "listo" && !viejo;
  const btn = $("#v-analizar");
  btn.disabled = a?.estado === "procesando";
  btn.textContent = listo || viejo || a?.estado === "error" ? "Volver a analizar" : "Analizar elixir";
  $("#v-analisis-estado").textContent =
    !a ? "Lee tu barra de elixir y, en las repeticiones, también la del rival."
    : a.estado === "procesando" ? "Analizando… (puede tardar un minuto)"
    : a.estado === "error" ? "No se pudo analizar: " + (a.error || "error desconocido")
    : viejo ? "Este análisis se hizo con una versión anterior que leía mal las grabaciones en directo. Vuelve a analizarlo." : "";
  $("#v-elixir").classList.toggle("hidden", !listo);
  if (!listo) { if (graficoElixir) { graficoElixir.destroy(); graficoElixir = null; } return; }

  $("#v-elixir-nota").textContent = a.repeticion ? ""
    : "Solo se ve tu elixir. Para ver también el del rival, graba la repetición de la partida en vez de la partida en directo.";
  dibujarElixir();
  tablaElixir();
}

function dibujarElixir() {
  const serie = analisis.serie;
  const punto = (i) => serie.map((p) => ({ x: p[0], y: p[i] }));
  const datasets = [{ label: "Tú", data: punto(1), borderColor: css("--series-1"), backgroundColor: css("--series-1"),
                      borderWidth: 2, pointRadius: 0, tension: 0, spanGaps: false }];
  if (analisis.repeticion) datasets.push({ label: "Rival", data: punto(2), borderColor: css("--series-2"),
                      backgroundColor: css("--series-2"), borderWidth: 2, pointRadius: 0, tension: 0, spanGaps: false });
  // usa el gráfico que recibe el complemento: también se dibuja durante su creación
  const linea = (c, x, color, guion) => { const ctx = c.ctx; ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash(guion);
    ctx.beginPath(); ctx.moveTo(x, c.chartArea.top); ctx.lineTo(x, c.chartArea.bottom); ctx.stroke(); ctx.restore(); };
  const marcas = {
    id: "marcas",
    afterDatasetsDraw(c) {
      const sx = c.scales.x;
      tramos.forEach((t, i) => { if (i > 0) linea(c, sx.getPixelForValue(t.inicio), css("--text-secondary"), [4, 4]); });
      const t = $("#v-video").currentTime || 0;
      if (t >= sx.min && t <= sx.max) linea(c, sx.getPixelForValue(t), css("--text-primary"), []);
    },
  };
  if (graficoElixir) graficoElixir.destroy();
  graficoElixir = new Chart($("#c-elixir").getContext("2d"), {
    type: "line",
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false, animation: false,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", min: 0, max: serie.length ? serie[serie.length - 1][0] : 1,
             ticks: { color: css("--text-secondary"), callback: (v) => Stats.fmtTiempo(v), maxTicksLimit: 8 } },
        y: { min: 0, max: 10, ticks: { color: css("--text-secondary"), stepSize: 2 } },
      },
      plugins: {
        legend: { display: true, labels: { color: css("--text-primary") } },
        tooltip: { callbacks: { title: (it) => Stats.fmtTiempo(it[0].parsed.x) } },
      },
      onClick: (ev, _el, c) => {
        const t = c.scales.x.getValueForPixel(ev.x);
        if (t != null && t >= 0) { $("#v-video").currentTime = t; }
      },
    },
    plugins: [marcas],
  });
}

function tablaElixir() {
  const mapa = porClave(), serie = analisis.serie, fps = analisis.fps || 2;
  const fin = serie.length ? serie[serie.length - 1][0] + 1 / fps : 0;
  const n = (x) => (x == null ? "—" : x.toFixed(1).replace(".", ","));
  const pc = (x) => (x == null ? "—" : x + " %");
  const s = (x) => (x == null ? "—" : Math.round(x) + " s");
  $("#t-elixir tbody").innerHTML = tramos.map((t, i) => {
    const hasta = i + 1 < tramos.length ? tramos[i + 1].inicio : fin;
    const m = Stats.metricasElixir(serie, t.inicio, hasta, fps);
    const b = mapa.get(t.battle_key);
    const nombre = b ? `${b.resultado === "victoria" ? "Victoria" : b.resultado === "derrota" ? "Derrota" : "Empate"} ${b.coronas}-${b.coronas_rival}`
      + (b.arquetipo_rival ? " vs " + b.arquetipo_rival : "") : "Partida " + (i + 1);
    const vent = m.ventaja_media == null ? "—" : (m.ventaja_media > 0 ? "+" : "") + n(m.ventaja_media);
    const clase = m.ventaja_media == null ? "" : m.ventaja_media >= 0.5 ? "hi" : m.ventaja_media <= -0.5 ? "lo" : "";
    return `<tr><td class="ancho">${esc(nombre)} <span class="muted small">${Stats.fmtTiempo(t.inicio)}–${Stats.fmtTiempo(hasta)}</span></td>
      <td data-label="Elixir medio (tú · rival)">${n(m.media_yo)} · ${n(m.media_rival)}</td>
      <td class="wr ${clase}" data-label="Ventaja media">${vent}</td>
      <td data-label="Con ventaja ≥ 2">${pc(m.pct_ventaja)}</td>
      <td data-label="Con desventaja ≥ 2">${pc(m.pct_desventaja)}</td>
      <td data-label="Barra llena (tú · rival)">${s(m.lleno_yo_s)} · ${s(m.lleno_rival_s)}</td></tr>`;
  }).join("");
}

// --- recuento de categorías de los marcadores ----------------------------------------------

function pintarCategorias(filas) {
  const { total, lista } = Stats.contarCategorias(filas);
  const nombre = Object.fromEntries(Stats.CATEGORIAS);
  const res = $("#v-f-res").value, arq = $("#v-f-arq").value;
  const ambito = [res === "derrota" ? "derrotas" : res === "victoria" ? "victorias" : res === "empate" ? "empates" : "partidas",
    arq ? "contra " + arq : "", filtroMazo ? "con este mazo" : ""].filter(Boolean).join(" ");
  $("#v-cats").innerHTML = total ? `<span class="muted small">Marcadores en estas ${filas.length} ${esc(ambito)}:</span> ` +
    lista.map((c) => `<span class="cat${c.cat === "sin" ? " sin" : ""}">${esc(c.cat === "sin" ? "sin tipo" : nombre[c.cat] || c.cat)} <b>${c.num}</b></span>`).join("")
    : (filas.length ? `<span class="muted small">Aún no hay marcadores en estas ${esc(ambito)}. Márcalos en el visor y elige su tipo para ver aquí qué fallo se repite.</span>` : "");
}

// --- tu elixir en varias partidas -----------------------------------------------------------

function pendientesDeAnalizar() {
  return videos.filter((v) => metas[v.archivo]?.estado === "listo"
    && (!analisisVideos[v.archivo] || analisisVideos[v.archivo].estado === "error" || desfasado(analisisVideos[v.archivo])));
}

function pintarResumenElixir(filas) {
  const r = Stats.resumenElixir(filas, (v) => (desfasado(analisisVideos[v.archivo]) ? null : analisisVideos[v.archivo] || null));
  const n = (x) => (x == null ? "—" : (x > 0 ? "+" : "") + x.toFixed(1).replace(".", ","));
  const pc = (x) => (x == null ? "—" : Math.round(x) + " %");
  const s = (x) => (x == null ? "—" : Math.round(x) + " s");
  const fila = (nombre, g) => `<tr><td class="ancho">${nombre}</td><td class="num" data-label="Partidas">${g.n}</td>
    <td class="num wr ${g.ventaja == null ? "" : g.ventaja >= 0.5 ? "hi" : g.ventaja <= -0.5 ? "lo" : ""}" data-label="Ventaja media">${n(g.ventaja)}</td>
    <td class="num" data-label="Con desventaja ≥ 2">${pc(g.desventaja)}</td><td class="num" data-label="Con ventaja ≥ 2">${pc(g.ventaja_2)}</td>
    <td class="num" data-label="Tu barra llena">${s(g.lleno_yo)}</td></tr>`;
  const pend = pendientesDeAnalizar().length;
  const notas = [
    r.sinAnalizar ? `${r.sinAnalizar} partida${r.sinAnalizar === 1 ? "" : "s"} sin analizar` : "",
    r.directo ? `${r.directo} grabada${r.directo === 1 ? "" : "s"} en directo (sin el elixir del rival)` : "",
  ].filter(Boolean).join(" · ");
  const hay = r.todas.n > 0;
  $("#v-elixir-res").innerHTML = (hay ? `<table class="tarjetas"><thead><tr><th></th><th>Partidas</th><th>Ventaja media</th>
      <th>Con desventaja ≥ 2</th><th>Con ventaja ≥ 2</th><th>Tu barra llena</th></tr></thead><tbody>
      ${fila("Victorias", r.victoria)}${fila("Derrotas", r.derrota)}${fila("Todas", r.todas)}</tbody></table>`
    : `<p class="muted small">Ninguna de estas partidas tiene todavía el elixir analizado de una repetición.</p>`)
    + `<p class="muted small">${esc(notas)}${pend ? ` <button id="v-analizar-todos" class="btn sec">Analizar ${pend} vídeo${pend === 1 ? "" : "s"} pendiente${pend === 1 ? "" : "s"}</button>` : ""}</p>`;
}

async function analizarPendientes() {
  const b = $("#v-analizar-todos");
  if (b) b.disabled = true;
  for (const v of pendientesDeAnalizar()) {
    try {
      const r = await fetch(urlAnalisis(v), { method: "POST" });
      if (r.status === 202) analisisVideos[v.archivo] = { estado: "procesando" };
    } catch (_) {}
  }
  await refrescarMetas();
  renderVideos();
}
