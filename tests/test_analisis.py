"""Tests del análisis de elixir (web/analisis.py).

La lectura de barras se prueba con franjas sintéticas; las rutas y la cola, con ffmpeg simulado.
El test con ffmpeg real (se salta si no está instalado; el CI lo instala) genera un vídeo con
barras magenta de longitud conocida y comprueba los valores leídos.
"""

import json
import shutil
import subprocess

import pytest

from web import analisis, server, videos

HAY_FFMPEG = shutil.which("ffmpeg") and shutil.which("ffprobe")
ANCHO = analisis.X1 - analisis.X0
MAGENTA, FONDO = (230, 90, 225), (40, 60, 100)


def franja(fraccion, filas_magenta=3):
    """Una franja de ALTO_FRANJA filas con la barra llena hasta `fraccion` en `filas_magenta` filas."""
    corte = round(ANCHO * fraccion)
    out = bytearray()
    for f in range(analisis.ALTO_FRANJA):
        for x in range(ANCHO):
            out += bytes(MAGENTA if (x < corte and f < filas_magenta) else FONDO)
    return bytes(out)


# --- lectura de las barras ------------------------------------------------------------

@pytest.mark.parametrize("fraccion,esperado", [(0.7, 7.0), (1.0, 10.0), (0.05, 0.5), (0.35, 3.5)])
def test_leer_barra(fraccion, esperado):
    assert analisis.leer_barra(franja(fraccion), ANCHO) == esperado


def test_leer_barra_sin_barra_y_ruido():
    assert analisis.leer_barra(franja(0), ANCHO) is None
    assert analisis.leer_barra(franja(0.8, filas_magenta=1), ANCHO) is None   # una sola fila: ruido


def test_leer_fotogramas_rival_encima_y_yo_debajo():
    datos = franja(0.7) + franja(0.3) + franja(0) + franja(0.9)
    assert analisis.leer_fotogramas(datos) == [[0.0, 3.0, 7.0], [0.5, 9.0, None]]
    assert analisis.leer_fotogramas(b"") == []


@pytest.mark.parametrize("ancho,alto", [(864, 1920), (1080, 2400), (720, 1600)])
def test_proporcion_admitida(ancho, alto):
    analisis.comprobar_proporcion(ancho, alto)


@pytest.mark.parametrize("ancho,alto", [(1080, 1920), (1920, 864), (1080, 2340), (0, 0), (None, 1920)])
def test_proporcion_rechazada(ancho, alto):
    with pytest.raises(RuntimeError):
        analisis.comprobar_proporcion(ancho, alto)


def test_es_repeticion():
    assert analisis.es_repeticion([[0, 5, 6], [0.5, 5, 6], [1, 5, None]])
    assert not analisis.es_repeticion([[0, 5, None], [0.5, 5, None], [1, 5, 4]])
    assert not analisis.es_repeticion([[0, None, None]])


# --- rutas y cola ----------------------------------------------------------------------

@pytest.fixture
def cliente(tmp_path, monkeypatch):
    monkeypatch.setenv("VIDEOS_DIR", str(tmp_path))
    while not videos.COLA.empty():
        videos.COLA.get_nowait()
    return server.app.test_client()


def video_listo(tmp_path, vid="a" * 32, estado="listo"):
    (tmp_path / (vid + ".mp4")).write_bytes(b"mp4")
    (tmp_path / (vid + ".json")).write_text(json.dumps({"id": vid, "nombre": "x.mp4", "ext": ".mp4", "estado": estado}))
    return vid


def test_lanzar_encola_y_marca_procesando(cliente, tmp_path):
    vid = video_listo(tmp_path)
    r = cliente.post(f"/api/videos/{vid}/analisis")
    assert r.status_code == 202 and r.get_json()["estado"] == "procesando"
    assert videos.COLA.get_nowait() == ("analizar", vid)
    assert cliente.get(f"/api/videos/{vid}/analisis").get_json()["estado"] == "procesando"
    assert cliente.post(f"/api/videos/{vid}/analisis").status_code == 202          # ya en marcha: no se encola dos veces
    assert videos.COLA.empty()


def test_lanzar_rechazos(cliente, tmp_path):
    vid = video_listo(tmp_path)
    assert cliente.post(f"/api/videos/{vid}/analisis", headers={"Origin": "https://evil.example"}).status_code == 403
    assert cliente.post("/api/videos/" + "b" * 32 + "/analisis").status_code == 404
    otro = video_listo(tmp_path, "c" * 32, estado="procesando")
    assert cliente.post(f"/api/videos/{otro}/analisis").status_code == 409
    assert videos.COLA.empty()


def test_ver_sin_analizar(cliente, tmp_path):
    vid = video_listo(tmp_path)
    r = cliente.get(f"/api/videos/{vid}/analisis")
    assert r.status_code == 200 and r.get_json()["estado"] == "sin_analizar"
    assert cliente.get("/api/videos/" + "b" * 32 + "/analisis").status_code == 404    # vídeo inexistente


def test_analizar_con_ffmpeg_simulado(cliente, tmp_path, monkeypatch):
    vid = video_listo(tmp_path)
    monkeypatch.setattr(analisis, "tamano", lambda ruta: (864, 1920))
    monkeypatch.setattr(analisis, "extraer", lambda ruta: franja(0.6) + franja(0.4) + franja(0.6) + franja(0.5))
    analisis.analizar(vid)
    a = cliente.get(f"/api/videos/{vid}/analisis").get_json()
    assert a["estado"] == "listo" and a["repeticion"] is True and a["fps"] == analisis.FPS
    assert a["serie"] == [[0.0, 4.0, 6.0], [0.5, 5.0, 6.0]]


def test_analizar_proporcion_o_sin_barra_da_error_claro(cliente, tmp_path, monkeypatch):
    vid = video_listo(tmp_path)
    monkeypatch.setattr(analisis, "tamano", lambda ruta: (1920, 1080))
    analisis.analizar(vid)
    a = analisis.leer(vid)
    assert a["estado"] == "error" and "proporción" in a["error"]
    monkeypatch.setattr(analisis, "tamano", lambda ruta: (864, 1920))
    monkeypatch.setattr(analisis, "extraer", lambda ruta: franja(0) + franja(0))
    analisis.analizar(vid)
    assert "barra de elixir" in analisis.leer(vid)["error"]


def test_analizar_un_video_borrado_no_deja_ficheros(cliente, tmp_path, monkeypatch):
    vid = video_listo(tmp_path)
    monkeypatch.setattr(analisis, "tamano", lambda ruta: (864, 1920))

    def borra_y_extrae(ruta):
        cliente.delete(f"/api/videos/{vid}")
        return franja(0.5) + franja(0.5)

    monkeypatch.setattr(analisis, "extraer", borra_y_extrae)
    analisis.analizar(vid)
    assert list(tmp_path.iterdir()) == []


def test_borrar_el_video_borra_el_analisis(cliente, tmp_path, monkeypatch):
    vid = video_listo(tmp_path)
    analisis._guardar(vid, {"estado": "listo", "serie": []})
    assert cliente.delete(f"/api/videos/{vid}").status_code == 204
    assert list(tmp_path.iterdir()) == []


def test_reanudar_marca_lo_interrumpido(cliente, tmp_path):
    vid = video_listo(tmp_path)
    analisis._guardar(vid, {"estado": "procesando"})
    otro = video_listo(tmp_path, "d" * 32)
    analisis._guardar(otro, {"estado": "listo", "serie": []})
    analisis.reanudar()
    assert analisis.leer(vid)["estado"] == "error"
    assert analisis.leer(otro)["estado"] == "listo"
    videos.reanudar()                                       # los .analisis.json no confunden a la cola de conversión
    assert videos.COLA.empty()


def test_el_trabajador_atiende_analisis_y_conversiones(cliente, tmp_path, monkeypatch):
    import threading
    hechos = []

    def procesar(vid):
        if vid is None:
            raise ValueError("trabajo raro")
        hechos.append(("convertir", vid))

    monkeypatch.setattr(analisis, "analizar", lambda vid: hechos.append(("analizar", vid)))
    monkeypatch.setattr(videos, "procesar", procesar)
    for t in ("x" * 32, ("analizar", "y" * 32), None, "z" * 32, videos.PARAR):
        videos.COLA.put(t)
    hilo = threading.Thread(target=videos._bucle, daemon=True)
    hilo.start()
    hilo.join(3)
    assert not hilo.is_alive()                               # no queda un hilo vivo robando trabajos a otros tests
    # el trabajo raro no tumbó el hilo: el siguiente se procesó
    assert hechos == [("convertir", "x" * 32), ("analizar", "y" * 32), ("convertir", "z" * 32)]


# --- ffmpeg real -------------------------------------------------------------------------

def video_con_barras(ruta, ancho, alto, frac_rival, frac_yo):
    """Vídeo de 2 s con las dos barras magenta a la longitud dada (en coordenadas de 864x1920)."""
    sx, sy = ancho / 864, alto / 1920
    x0, largo = 80 * sx, 755 * sx
    cajas = [
        "drawbox=x=%d:y=%d:w=%d:h=%d:color=0xE65AE1:t=fill" % (x0, 122 * sy, largo * frac_rival, 18 * sy),
        "drawbox=x=%d:y=%d:w=%d:h=%d:color=0xE65AE1:t=fill" % (x0, 1870 * sy, largo * frac_yo, 18 * sy),
    ]
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                    "color=c=0x283C64:s=%dx%d:r=10:d=2" % (ancho, alto), "-vf", ",".join(cajas),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(ruta)], check=True)


@pytest.mark.skipif(not HAY_FFMPEG, reason="ffmpeg/ffprobe no instalados")
@pytest.mark.parametrize("ancho,alto", [(864, 1920), (1080, 2400)])
def test_analisis_real(cliente, tmp_path, ancho, alto):
    vid = video_listo(tmp_path)
    video_con_barras(tmp_path / (vid + ".mp4"), ancho, alto, 0.7, 0.3)
    analisis.analizar(vid)
    a = analisis.leer(vid)
    assert a["estado"] == "listo", a
    assert a["repeticion"] is True
    assert len(a["serie"]) == 4                              # 2 s a 2 fps
    for t, yo, rival in a["serie"]:
        assert abs(yo - 3.0) <= 0.3 and abs(rival - 7.0) <= 0.3, (t, yo, rival)


@pytest.mark.skipif(not HAY_FFMPEG, reason="ffmpeg/ffprobe no instalados")
def test_analisis_real_proporcion_no_calibrada(cliente, tmp_path):
    vid = video_listo(tmp_path)
    video_con_barras(tmp_path / (vid + ".mp4"), 1080, 1920, 0.7, 0.3)
    analisis.analizar(vid)
    assert "proporción" in analisis.leer(vid)["error"]


def test_al_convertir_se_pide_el_analisis(cliente, tmp_path, monkeypatch):
    vid = "f" * 32
    (tmp_path / (vid + ".orig.mp4")).write_bytes(b"x")
    (tmp_path / (vid + ".json")).write_text(json.dumps({"id": vid, "nombre": "x.mp4", "ext": ".mp4", "estado": "procesando"}))

    def falso(cmd, timeout):
        if "ffprobe" in cmd[0]:
            return json.dumps({"streams": [{"codec_type": "video", "codec_name": "h264", "pix_fmt": "yuv420p"}], "format": {"duration": "3"}})
        open(cmd[-1], "wb").write(b"mp4")
        return ""

    monkeypatch.setattr(videos, "ejecutar", falso)
    videos.procesar(vid)
    assert videos._meta(vid)["estado"] == "listo"
    assert videos.COLA.get_nowait() == ("analizar", vid)
    assert analisis.leer(vid)["estado"] == "procesando"


def test_si_la_conversion_falla_no_se_analiza(cliente, tmp_path, monkeypatch):
    vid = "f" * 32
    (tmp_path / (vid + ".orig.mp4")).write_bytes(b"x")
    (tmp_path / (vid + ".json")).write_text(json.dumps({"id": vid, "nombre": "x.mp4", "ext": ".mp4", "estado": "procesando"}))
    monkeypatch.setattr(videos, "ejecutar", lambda cmd, timeout: (_ for _ in ()).throw(RuntimeError("ffmpeg falló")))
    videos.procesar(vid)
    assert videos._meta(vid)["estado"] == "error" and videos.COLA.empty() and analisis.leer(vid) is None
