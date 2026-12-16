"use strict";

// Biblioteca de vídeos de partidas (fase 2). Usa funciones y variables de app.js (pb, batallas, $, esc,
// mazoIconos), que se llaman siempre después de iniciar sesión. Los ficheros están en el servidor
// (api/videos, videos/<id>.mp4); los datos de cada vídeo, en la colección 'videos' de PocketBase.

let videos = [];            // registros de PocketBase
let metas = {};             // archivo -> {estado, duracion, tamano, error}, del servidor de ficheros
let videoActual = null;     // registro abierto en el visor
let marcadores = [];        // [{t: segundos, nota}] del vídeo abierto
let sinGuardar = false;
let temporizador = null;
let faltaColeccion = false; // la colección 'videos' aún no está aplicada en PocketBase

const porClave = () => new Map(batallas.map((b) => [b.battle_key, b]));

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
}

// Estado de cada fichero en el servidor; mientras alguno se convierte, vuelve a mirar cada 3 s.
async function refrescarMetas() {
  await Promise.all(videos.map(async (v) => {
    try {
      const r = await fetch("api/videos/" + encodeURIComponent(v.archivo));
      metas[v.archivo] = r.ok ? await r.json() : { estado: "falta" };
    } catch (_) { metas[v.archivo] = { estado: "falta" }; }
  }));
  clearTimeout(temporizador);
  if (videos.some((v) => metas[v.archivo]?.estado === "procesando")) {
    temporizador = setTimeout(async () => { await refrescarMetas(); renderVideos(); }, 3000);
  }
}

// --- lista ------------------------------------------------------------------

const ESTADOS = { procesando: "Convirtiendo…", listo: "Listo", error: "Error", falta: "Fichero no disponible" };

function etiquetaBatalla(b) {
  const f = new Date(b.battle_time.replace(" ", "T")).toLocaleString("es-ES",
    { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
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
  const arqs = [...new Set(videos.map((v) => mapa.get(v.battle_key)?.arquetipo_rival).filter(Boolean))].sort();
  sel.innerHTML = `<option value="">Todos los arquetipos</option>` +
    arqs.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
  sel.value = arqs.includes(previo) ? previo : "";

  const lista = Stats.filtrarVideos(videos, mapa, { resultado: $("#v-f-res").value, arquetipo: sel.value });
  $("#t-videos tbody").innerHTML = lista.length ? lista.map((v) => {
    const b = mapa.get(v.battle_key), m = metas[v.archivo] || {};
    const fecha = b ? new Date(b.battle_time.replace(" ", "T")).toLocaleString("es-ES",
      { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
    const res = b ? `<span class="wr ${b.resultado === "victoria" ? "hi" : b.resultado === "derrota" ? "lo" : ""}">${esc(b.resultado)} ${b.coronas}-${b.coronas_rival}</span>` : "—";
    const marcas = (v.marcadores || []).length;
    const estado = esc(ESTADOS[m.estado] || "…") + (m.estado === "error" ? `: ${esc(m.error || "")}` : "");
    return `<tr>
      <td>${fecha}</td><td>${esc(b?.jugador || "—")}</td><td>${esc(b?.modo || "—")}</td><td>${res}</td>
      <td>${esc(b?.arquetipo_rival || "—")}</td>
      <td class="num">${m.duracion ? Stats.fmtTiempo(m.duracion) : "—"}</td>
      <td class="num">${marcas || ""}</td>
      <td>${estado}</td>
      <td class="acciones">
        ${m.estado === "listo" ? `<button class="btn" data-accion="ver" data-id="${esc(v.id)}">Ver</button>` : ""}
        <button class="btn sec" data-accion="borrar" data-id="${esc(v.id)}">Borrar</button>
      </td></tr>`;
  }).join("") : `<tr><td colspan="9" class="muted">${videos.length ? "Ningún vídeo cumple el filtro." : "Aún no hay vídeos. Sube el primero arriba."}</td></tr>`;
}

async function accionLista(ev) {
  const btn = ev.target.closest("button[data-accion]");
  if (!btn) return;
  const v = videos.find((x) => x.id === btn.dataset.id);
  if (!v) return;
  if (btn.dataset.accion === "ver") return abrirVisor(v);
  if (!confirm("¿Borrar este vídeo y sus marcadores? No se puede deshacer.")) return;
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
  const usadas = new Set(videos.map((v) => v.battle_key));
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
  if (!clave) return alert("Elige a qué batalla corresponde el vídeo.");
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
      await pb.collection("videos").create({ battle_key: clave, archivo: r.id, nombre: r.nombre, marcadores: [], notas: "" });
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

// --- visor, marcadores y notas ------------------------------------------------

function abrirVisor(v) {
  if (sinGuardar && !confirm("Hay cambios sin guardar en el vídeo abierto. ¿Descartarlos?")) return;
  videoActual = v;
  marcadores = (v.marcadores || []).map((m) => ({ t: m.t, nota: m.nota || "" }));
  const b = porClave().get(v.battle_key);
  $("#v-titulo").textContent = b ? etiquetaBatalla(b) : v.nombre || "Vídeo";
  $("#v-mazos").innerHTML = b ? `<div><span class="muted small">Mi mazo</span>${mazoIconos(b.mazo)}</div>
    <div><span class="muted small">Mazo rival</span>${mazoIconos(b.mazo_rival)}</div>` : "";
  $("#v-notas").value = v.notas || "";
  const video = $("#v-video");
  video.src = "videos/" + encodeURIComponent(v.archivo) + ".mp4";
  setSinGuardar(false);
  renderMarcas();
  $("#v-visor").classList.remove("hidden");
  $("#v-visor").scrollIntoView({ behavior: "smooth", block: "start" });
}

function cerrarVisor(forzar) {
  if (!forzar && sinGuardar && !confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) return;
  $("#v-video").pause();
  $("#v-video").removeAttribute("src");
  $("#v-visor").classList.add("hidden");
  videoActual = null;
  setSinGuardar(false);
}

function setSinGuardar(si) {
  sinGuardar = si;
  $("#v-guardado").textContent = si ? "Cambios sin guardar" : "";
  $("#v-guardar").disabled = !si;
}

function renderMarcas() {
  marcadores.sort((a, b) => a.t - b.t);
  $("#v-marcas").innerHTML = marcadores.length ? marcadores.map((m, i) =>
    `<li><button class="t" data-i="${i}" data-accion="ir" title="Ir a este momento">${Stats.fmtTiempo(m.t)}</button>
      <input type="text" data-i="${i}" value="${esc(m.nota)}" placeholder="Qué pasó aquí…" maxlength="500">
      <button class="x" data-i="${i}" data-accion="quitar" title="Quitar marcador">✕</button></li>`).join("")
    : `<li class="muted small">Sin marcadores. Pausa el vídeo y pulsa «Marcar aquí».</li>`;
}

function marcarAqui() {
  const t = Math.floor($("#v-video").currentTime || 0);
  marcadores.push({ t, nota: "" });
  setSinGuardar(true);
  renderMarcas();
  const i = marcadores.findIndex((m) => m.t === t && m.nota === "");
  $(`#v-marcas input[data-i="${i}"]`)?.focus();
}

async function guardarVisor() {
  if (!videoActual) return;
  const datos = { marcadores: marcadores.map((m) => ({ t: m.t, nota: m.nota.trim() })), notas: $("#v-notas").value };
  try {
    const nuevo = await pb.collection("videos").update(videoActual.id, datos);
    videos = videos.map((v) => (v.id === nuevo.id ? nuevo : v));
    videoActual = nuevo;
    setSinGuardar(false);
    renderVideos();
  } catch (e) { alert("No se pudo guardar: " + (e?.message || e)); }
}

function iniciarVideos() {
  $("#v-fichero").addEventListener("change", alElegirFichero);
  $("#v-subir").addEventListener("click", subir);
  ["#v-f-res", "#v-f-arq"].forEach((s) => $(s).addEventListener("change", renderVideos));
  $("#t-videos").addEventListener("click", accionLista);
  $("#v-marcar").addEventListener("click", marcarAqui);
  $("#v-guardar").addEventListener("click", guardarVisor);
  $("#v-cerrar").addEventListener("click", () => cerrarVisor(false));
  $("#v-notas").addEventListener("input", () => setSinGuardar(true));
  $("#v-marcas").addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-accion]");
    if (!btn) return;
    const i = Number(btn.dataset.i);
    if (btn.dataset.accion === "ir") { $("#v-video").currentTime = marcadores[i].t; $("#v-video").play(); }
    else { marcadores.splice(i, 1); setSinGuardar(true); renderMarcas(); }
  });
  $("#v-marcas").addEventListener("input", (ev) => {
    if (ev.target.matches("input[data-i]")) { marcadores[Number(ev.target.dataset.i)].nota = ev.target.value; setSinGuardar(true); }
  });
  window.addEventListener("beforeunload", (ev) => { if (sinGuardar) { ev.preventDefault(); ev.returnValue = ""; } });
}
