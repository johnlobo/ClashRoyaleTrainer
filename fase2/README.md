# Fase 2 — vídeo de partidas

## Hecho: biblioteca de vídeos (v1)
Subida, conversión a MP4/H.264, reproductor con marcadores y notas, enlace con la batalla y filtros
por resultado y arquetipo rival. Código en `web/videos.py` y `web/static/videos.js`.

## Pendiente: análisis automático de las jugadas
Idea: leer de la pantalla del emulador (la interfaz tiene siempre la misma disposición) qué carta se
juega y cuánto elixir hay, usando los iconos del catálogo (`/cartas.json`) para reconocer las cartas.
Salida prevista: línea de tiempo de elixir, tiempo con el elixir al máximo, primera jugada.
Depende del emulador y la resolución, y es experimental.

Con datos reales, el 74 % de las derrotas (20 de 27) fueron por una sola corona de diferencia: se
deciden por detalles de tiempo y elixir que el registro de batallas no contiene.

Fuera de alcance por ahora: reconocer las tropas del rival en la arena (investigación).
