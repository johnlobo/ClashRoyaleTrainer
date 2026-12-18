# Clash Royale Trainer

Entrenador personal de Clash Royale sobre [LoboBase](https://github.com/johnlobo/LoboBase).
Recolecta de forma continua las batallas de dos cuentas y muestra estadísticas.

- **Base de datos y login:** app `crtrainer` de LoboBase (PocketBase + Rauthy).
- **Recolector:** contenedor Python propio, cada 30–60 min.
- **Web:** contenedor propio con login de LoboBase (pendiente).

## Estructura

| Ruta | Qué es |
|---|---|
| `cr/` | Paquete del recolector (solo biblioteca estándar en ejecución) |
| `cr/parse.py` | Parseo, clave única y normalización (funciones puras) |
| `cr/archetypes.py` | Carta clave → arquetipo (ids confirmados en datos reales) |
| `cr/cr_api.py` | Cliente de la API de Clash Royale |
| `cr/pb.py` | Cliente de PocketBase (cuenta de servicio) |
| `cr/collect.py` | Una pasada: perfil + battlelog de cada cuenta → base de datos |
| `pb/colecciones.json` | Esquema de la app, versionado; se aplica con `lobo.py` |
| `lobo.py` | Cliente de la API de gestión de LoboBase |
| `tests/` | Pruebas de parseo y deduplicación sobre datos reales anonimizados |
| `web/videos.py` | Biblioteca de vídeos de partidas: subida, conversión con ffmpeg y reproducción |
| `web/static/videos.js` | Interfaz de la biblioteca (subir, ver, marcadores, notas) |
| `fase2/` | Notas de la fase 2 (análisis automático de las jugadas: futuro) |

## Desarrollo

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest            # pruebas de parseo y deduplicación
```

### Aplicar el esquema (solo desarrollo)

```sh
export LOBOBASE_URL=https://lobobase.vps1.digitalpartners.es
# LOBOBASE_KEY en el entorno (nunca en git)
python lobo.py aplicar pb/colecciones.json
python lobo.py grupo cr-users
```

### Ejecutar el recolector

Necesita `CR_API_TOKEN`, `PB_URL`, `COLECTOR_EMAIL` y `COLECTOR_PASSWORD` en el entorno
(ver `.env.example`). La clave de la API va ligada a la IP pública del servidor.

```sh
python -m cr.collect
```

## Estado del recolector

`GET /status` (detrás de Authelia, como el resto de la web) devuelve JSON con la última
pasada: hora, batallas nuevas/duplicadas y error por cuenta, y `sana` (`true` si la última
pasada terminó sin errores). `sana: false` con `ultima_pasada: null` es normal solo durante
el primer minuto tras arrancar. El estado vive en memoria: se reinicia con el contenedor.

## Fiabilidad y prioridad de entrenamiento

Cada % de victorias lleva su intervalo de confianza del 95 % (Wilson) al pasar el ratón. Solo se colorea
en rojo o verde si la muestra lo permite; si no, lleva «poca muestra» (menos de 10 partidas) o «dudoso»
(el intervalo incluye el 50 %). La pestaña Rivales empieza por «Prioridad de entrenamiento»: los
arquetipos ordenados por cuántas derrotas te cuestan, no por su porcentaje.

## Marcadores con categoría y elixir entre partidas

Cada marcador de vídeo puede llevar un tipo (gasto de elixir, defensa tardía, colocación, hechizo,
ataque, carta equivocada, buena jugada, otro). La pestaña Vídeos cuenta los tipos marcados en las
partidas que cumplen el filtro y compara tu elixir (ventaja media, % de tiempo con ventaja o
desventaja de 2 o más) en victorias y derrotas. Los vídeos se analizan solos al terminar de
convertirse; los anteriores, con «Analizar N vídeos pendientes».

## Análisis de elixir (fase 2b)

En el visor de un vídeo, «Analizar elixir» lee dos veces por segundo la barra de elixir de cada
jugador (`web/analisis.py`, con ffmpeg y Python estándar) y guarda la serie junto al vídeo
(`<id>.analisis.json`). En una **repetición** del juego se ven las barras de los dos jugadores; en una
grabación en directo, solo la tuya. El visor muestra las dos curvas sincronizadas con el vídeo y, por
cada partida del vídeo, el elixir medio, la ventaja media, el % de tiempo con ventaja o desventaja de
2 o más y los segundos con la barra llena. Calibrado para pantallas 20:9 (p. ej. 864x1920); otras
proporciones se rechazan con un mensaje. Tests: `tests/test_analisis.py` (los de ffmpeg real se saltan
sin ffmpeg; el CI lo instala).

## Lectura de batallas a demanda

El botón «↻ Actualizar batallas» (visible en todas las pestañas) lee ya las batallas de tus cuentas, sin
esperar a la lectura automática, y recarga el panel con las nuevas. Es `POST /api/recolectar`, que no lee
por su cuenta: despierta al mismo hilo del recolector, así que nunca hay dos lecturas a la vez, y la
siguiente automática se cuenta desde esa. Solo acepta peticiones del propio sitio (`Origin`) y deja un
mínimo de 30 s tras cada lectura (`CR_COOLDOWN_S`). `/status` añade `en_curso`, `pasadas` y `proxima_pasada`.

## Iconos de cartas

`GET /cartas.json` devuelve el catálogo mínimo (id → nombre e iconos normal/evolución/héroe), pedido
a `GET /cards` de la API de Clash Royale y cacheado 24 h en memoria. El navegador pinta los iconos
por id, así que valen también para las batallas ya guardadas. Las imágenes se cargan desde
`api-assets.clashroyale.com`; si el catálogo no está disponible (p. ej. la API en mantenimiento) el
panel muestra los nombres de las cartas en texto. En los mazos guardados, `evolutionLevel` 1 es
evolución y 2 es héroe (deducido de respuestas reales de la API).

## Credenciales

Tres credenciales distintas, cada una en su sitio (ninguna en git):

| Credencial | Para qué | Dónde |
|---|---|---|
| `LOBOBASE_KEY` | Aplicar el esquema | Solo en la terminal de desarrollo |
| Cuenta `colectores` | Que el recolector escriba | Entorno del recolector |
| Login de Rauthy | Que la web lea | El navegador, vía el SDK |

El superusuario de PocketBase no se usa nunca en el recolector ni en la web.

## Partidas en vídeo (fase 2, primera entrega)

Panel «Partidas en vídeo»: subes la grabación de una partida, la enlazas con su batalla (se sugiere la
más cercana a la hora del fichero, y confirmas tú), la reproduces con marcadores y notas, y filtras por
resultado y arquetipo rival para revisar tus derrotas. Los ficheros viven en un volumen del contenedor
(`VIDEOS_DIR`); el enlace con la batalla, los marcadores y las notas, en la colección `videos` de
PocketBase. Despliegue: `docs/despliegue.md`. Tests: `tests/test_videos.py` (los de ffmpeg real se
saltan si no está instalado; el CI lo instala).
