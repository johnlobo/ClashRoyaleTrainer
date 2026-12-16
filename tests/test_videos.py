"""Tests de la biblioteca de vídeos (web/videos.py).

La conversión se prueba con un ffmpeg simulado (decisión copiar/recodificar, estados, errores).
Los tests con ffmpeg real se saltan si no está instalado; el CI lo instala.
"""

import io
import json
import os
import shutil
import subprocess

import pytest

from web import server, videos

HAY_FFMPEG = shutil.which("ffmpeg") and shutil.which("ffprobe")


@pytest.fixture
def cliente(tmp_path, monkeypatch):
    monkeypatch.setenv("VIDEOS_DIR", str(tmp_path))
    while not videos.COLA.empty():
        videos.COLA.get_nowait()
    server.app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024
    return server.app.test_client()


def subir(cliente, nombre="partida.mp4", datos=b"datos-de-video", **kw):
    return cliente.post("/api/videos", data={"video": (io.BytesIO(datos), nombre)},
                        content_type="multipart/form-data", **kw)


def meta_en_disco(tmp_path, vid):
    return json.load(open(tmp_path / (vid + ".json")))


# --- subida -------------------------------------------------------------------

def test_subida_guarda_original_estado_y_encola(cliente, tmp_path):
    r = subir(cliente)
    assert r.status_code == 202
    d = r.get_json()
    assert d["estado"] == "procesando" and d["nombre"] == "partida.mp4" and d["tamano"] == 14
    assert (tmp_path / (d["id"] + ".orig.mp4")).read_bytes() == b"datos-de-video"
    assert videos.COLA.get_nowait() == d["id"]
    assert "ext" not in d                       # detalles internos no salen al navegador


def test_subida_rechaza_formato_y_ausencia_de_fichero(cliente):
    assert subir(cliente, nombre="virus.exe").status_code == 400
    assert subir(cliente, nombre="sin_extension").status_code == 400
    assert cliente.post("/api/videos", data={}, content_type="multipart/form-data").status_code == 400
    assert videos.COLA.empty()


def test_subida_demasiado_grande_da_413_json(cliente):
    server.app.config["MAX_CONTENT_LENGTH"] = 100
    r = subir(cliente, datos=b"x" * 5000)
    assert r.status_code == 413 and "error" in r.get_json()


def test_nombre_malicioso_no_sale_de_la_carpeta(cliente, tmp_path):
    r = subir(cliente, nombre="../../etc/passwd.mp4")
    assert r.status_code == 202
    assert r.get_json()["nombre"] == "passwd.mp4"
    assert {p.name for p in tmp_path.iterdir()} <= {r.get_json()["id"] + s for s in (".orig.mp4", ".json")}


# --- origen (CSRF) ----------------------------------------------------------------

def test_peticiones_de_otro_origen_se_rechazan(cliente):
    assert subir(cliente, headers={"Origin": "https://evil.example"}).status_code == 403
    assert subir(cliente, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert cliente.delete("/api/videos/" + "a" * 32, headers={"Origin": "https://evil.example"}).status_code == 403
    assert subir(cliente, headers={"Origin": "http://localhost"}).status_code == 202   # el propio sitio


# --- conversión (ffmpeg simulado) ---------------------------------------------------

class FalsoFfmpeg:
    def __init__(self, sondeo, falla=None):
        self.sondeo, self.falla, self.comandos = sondeo, falla, []

    def __call__(self, cmd, timeout):
        self.comandos.append(cmd)
        if self.falla:
            raise RuntimeError(self.falla)
        if "ffprobe" in os.path.basename(cmd[0]):
            return json.dumps(self.sondeo)
        open(cmd[-1], "wb").write(b"mp4-convertido")        # ffmpeg escribe el fichero temporal
        return ""


def sonda(v="h264", pix="yuv420p", a="aac", dur="12.5"):
    flujos = [{"codec_type": "video", "codec_name": v, "pix_fmt": pix}]
    if a:
        flujos.append({"codec_type": "audio", "codec_name": a})
    return {"streams": flujos, "format": {"duration": dur}}


@pytest.mark.parametrize("sondeo,copia", [
    (sonda(), True),                          # ya reproducible: solo se reempaqueta
    (sonda(a=None), True),                    # sin audio también
    (sonda(v="vp9"), False),                  # otro códec de vídeo
    (sonda(pix="yuv444p"), False),            # formato de píxel que los navegadores no leen
    (sonda(a="opus"), False),                 # audio no AAC
])
def test_procesar_decide_entre_copiar_y_recodificar(cliente, tmp_path, monkeypatch, sondeo, copia):
    vid = subir(cliente).get_json()["id"]
    falso = FalsoFfmpeg(sondeo)
    monkeypatch.setattr(videos, "ejecutar", falso)
    videos.procesar(vid)
    comando = " ".join(falso.comandos[-1])
    assert ("-c copy" in comando) == copia and ("libx264" in comando) == (not copia)
    assert "+faststart" in comando
    m = meta_en_disco(tmp_path, vid)
    assert m["estado"] == "listo" and m["modo"] == ("copia" if copia else "recodificado")
    assert m["duracion"] == 12.5 and m["tamano"] == len(b"mp4-convertido")
    assert (tmp_path / (vid + ".mp4")).exists() and not (tmp_path / (vid + ".orig.mp4")).exists()


def test_procesar_error_marca_estado_y_libera_disco(cliente, tmp_path, monkeypatch):
    vid = subir(cliente).get_json()["id"]
    monkeypatch.setattr(videos, "ejecutar", FalsoFfmpeg(sonda(), falla="ffmpeg falló: Invalid data"))
    videos.procesar(vid)
    m = meta_en_disco(tmp_path, vid)
    assert m["estado"] == "error" and "Invalid data" in m["error"]
    assert {p.name for p in tmp_path.iterdir()} == {vid + ".json"}      # sin originales inservibles


def test_procesar_fichero_sin_video(cliente, tmp_path, monkeypatch):
    vid = subir(cliente).get_json()["id"]
    monkeypatch.setattr(videos, "ejecutar", FalsoFfmpeg({"streams": [{"codec_type": "audio"}], "format": {}}))
    videos.procesar(vid)
    assert "no contiene vídeo" in meta_en_disco(tmp_path, vid)["error"]


def test_procesar_si_se_borra_durante_la_conversion_no_deja_ficheros(cliente, tmp_path, monkeypatch):
    vid = subir(cliente).get_json()["id"]
    falso = FalsoFfmpeg(sonda())

    def borra_al_convertir(cmd, timeout):
        salida = falso(cmd, timeout)
        if "ffprobe" not in os.path.basename(cmd[0]):
            cliente.delete("/api/videos/" + vid)
        return salida

    monkeypatch.setattr(videos, "ejecutar", borra_al_convertir)
    videos.procesar(vid)
    assert list(tmp_path.iterdir()) == []


def test_reanudar_retoma_lo_pendiente_y_marca_lo_roto(cliente, tmp_path):
    pendiente = subir(cliente).get_json()["id"]
    roto = subir(cliente).get_json()["id"]
    os.remove(tmp_path / (roto + ".orig.mp4"))
    while not videos.COLA.empty():
        videos.COLA.get_nowait()
    videos.reanudar()
    assert videos.COLA.get_nowait() == pendiente and videos.COLA.empty()
    assert meta_en_disco(tmp_path, roto)["estado"] == "error"


# --- estado, reproducción y borrado -----------------------------------------------------

def listo(tmp_path, vid="b" * 32, contenido=bytes(range(100))):
    (tmp_path / (vid + ".mp4")).write_bytes(contenido)
    (tmp_path / (vid + ".json")).write_text(json.dumps(
        {"id": vid, "nombre": "x.mp4", "ext": ".mp4", "estado": "listo", "tamano": len(contenido)}))
    return vid


def test_estado_y_ids_invalidos(cliente, tmp_path):
    vid = listo(tmp_path)
    assert cliente.get("/api/videos/" + vid).get_json()["estado"] == "listo"
    assert cliente.get("/api/videos/" + "c" * 32).status_code == 404
    assert cliente.get("/api/videos/..%2f..%2fetc").status_code == 404
    assert cliente.get("/videos/..%2f..%2fetc.mp4").status_code == 404


def test_reproduccion_con_range(cliente, tmp_path):
    vid = listo(tmp_path)
    completo = cliente.get(f"/videos/{vid}.mp4")
    assert completo.status_code == 200 and completo.mimetype == "video/mp4" and len(completo.data) == 100
    parcial = cliente.get(f"/videos/{vid}.mp4", headers={"Range": "bytes=10-19"})
    assert parcial.status_code == 206 and parcial.data == bytes(range(10, 20))


def test_no_se_sirve_un_video_que_aun_se_procesa(cliente):
    vid = subir(cliente).get_json()["id"]
    assert cliente.get(f"/videos/{vid}.mp4").status_code == 404


def test_borrar_elimina_todo(cliente, tmp_path):
    vid = listo(tmp_path)
    assert cliente.delete("/api/videos/" + vid).status_code == 204
    assert list(tmp_path.iterdir()) == []
    assert cliente.delete("/api/videos/" + vid).status_code == 404


# --- ffmpeg real (se salta si no está instalado; el CI lo instala) ---------------------------

def genera(ruta, *args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15",
                    "-t", "2", *args, str(ruta)], check=True)


@pytest.mark.skipif(not HAY_FFMPEG, reason="ffmpeg/ffprobe no instalados")
@pytest.mark.parametrize("nombre,args,modo", [
    ("a.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"], "copia"),
    ("b.mkv", ["-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p"], "recodificado"),
    ("c.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv444p"], "recodificado"),
])
def test_conversion_real(cliente, tmp_path, nombre, args, modo):
    origen = tmp_path.parent / ("origen_" + nombre)
    genera(origen, *args)
    vid = subir(cliente, nombre=nombre, datos=origen.read_bytes()).get_json()["id"]
    videos.procesar(vid)
    m = meta_en_disco(tmp_path, vid)
    assert m["estado"] == "listo", m
    assert m["modo"] == modo
    assert 1.5 < m["duracion"] < 2.5
    info = videos.sondear(str(tmp_path / (vid + ".mp4")))
    assert (info["vcodec"], info["pix_fmt"]) == ("h264", "yuv420p")
    assert cliente.get(f"/videos/{vid}.mp4", headers={"Range": "bytes=0-99"}).status_code == 206


@pytest.mark.skipif(not HAY_FFMPEG, reason="ffmpeg/ffprobe no instalados")
def test_fichero_corrupto_da_error_claro(cliente, tmp_path):
    vid = subir(cliente, nombre="roto.mp4", datos=b"esto no es un video").get_json()["id"]
    videos.procesar(vid)
    assert meta_en_disco(tmp_path, vid)["estado"] == "error"
