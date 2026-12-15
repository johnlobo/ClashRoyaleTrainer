# Fase 2 — análisis de vídeo (no implementado)

Pendiente. Idea: un *worker* en su propio contenedor (ffmpeg + visión) que
procese vídeos de partidas grabadas en un emulador y enlace los resultados con
las batallas ya guardadas (por `battle_key`).

- Los ficheros y resultados se guardarán en la app con campos `file` del esquema.
- El almacenamiento externo (S3) y el tamaño máximo de subida se configuran a
  mano en el administrador de la app, no desde la API de gestión.
- Nada de esto debe ir en LoboBase: es específico del proyecto.
