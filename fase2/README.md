# Fase 2 — vídeo de partidas

## Hecho: biblioteca de vídeos (v1)
Subida, conversión a MP4/H.264, reproductor con marcadores y notas, enlace con la batalla y filtros
por resultado y arquetipo rival. Código en `web/videos.py` y `web/static/videos.js`.

## Hecho: análisis de elixir (v1)
Curvas de elixir de los dos jugadores leídas de una repetición (barra superior = rival, inferior = tú),
ventaja de elixir y métricas por partida en el visor. Validado con una repetición real: la lectura
coincide en 177 de 177 instantes con una medición independiente, y el tiempo con la barra llena cuadra
con el `elixirLeaked` de la API.

## Pendiente: reconocer las cartas jugadas
Prueba de viabilidad: tu mano se reconoce (7 de 8 casillas) comparando con los 8 iconos de tu mazo;
la del rival todavía no (las cartas que no se pueden pagar salen en gris y las seleccionables, levantadas).
Ideas: seguir el ciclo del mazo en vez de reconocer cada fotograma, leer el coste de la carta.

## (Anterior) Idea original del análisis automático
Idea: leer de la pantalla del emulador (la interfaz tiene siempre la misma disposición) qué carta se
juega y cuánto elixir hay, usando los iconos del catálogo (`/cartas.json`) para reconocer las cartas.
Salida prevista: línea de tiempo de elixir, tiempo con el elixir al máximo, primera jugada.
Depende del emulador y la resolución, y es experimental.

Con datos reales, el 74 % de las derrotas (20 de 27) fueron por una sola corona de diferencia: se
deciden por detalles de tiempo y elixir que el registro de batallas no contiene.

Fuera de alcance por ahora: reconocer las tropas del rival en la arena (investigación).
