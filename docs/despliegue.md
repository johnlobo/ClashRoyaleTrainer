# Despliegue

Imagen publicada en GHCR por `release.yml` al publicar una *release* en GitHub, y
desplegada por SSH. Igual que LinkSafe o LoboBase.

    git tag v1.0.0 && git push origin v1.0.0     # y publicar la Release en GitHub

## Una sola vez, en el servidor

1. Carpeta `~/docker/crtrainer/` con `compose.yml` (de este repo) y `.env` (`chmod 600`, no
   versionado) con `CR_API_TOKEN`, `COLECTOR_EMAIL` y `COLECTOR_PASSWORD` (ver `.env.example`).
2. `deploy-app` (`~/bin/deploy-app`) debe aceptar `crtrainer`.
3. Clave de despliegue en `authorized_keys` con
   `restrict,command="/home/ubuntu/bin/deploy-app crtrainer"`: la action solo puede hacer
   `pull` + `up -d` de este servicio, mande el script que mande.
4. Secrets del repo: `SSH_HOST`, `SSH_PORT`, `SSH_USER`, `SSH_PRIVATE_KEY`.
5. Tras la primera release, hacer **público** el paquete `clashroyaletrainer` en ghcr
   (el servidor no hace login). Si falla con `denied`, comprobar que `~/.docker/config.json`
   no guarda un login viejo de `ghcr.io` (`docker logout ghcr.io`).

## Caddy

En el `compose` de tu Caddy, el contenedor `crtrainer` ya comparte la red `proxy`.
Añade a tu `Caddyfile`:

```
cr.vps1.digitalpartners.es {
	reverse_proxy crtrainer:8080
}
```

El login y el control de acceso los hace LoboBase (Rauthy + grupo `cr-users`): la
web pide iniciar sesión y solo lee datos quien tenga login. El `/healthz` es público
pero no expone datos.

## Biblioteca de vídeos (fase 2)

Una sola vez, antes de la primera release que la incluya:

1. **Esquema:** crea la colección `videos` en PocketBase con
   `python lobo.py aplicar pb/colecciones.json` (solo añade; no toca lo existente).
2. **Volumen:** en la carpeta de despliegue del servidor crea la carpeta de vídeos con el dueño del
   usuario del contenedor y añade el volumen y más memoria al `compose.yml` del servidor
   (ver `compose.yml` de este repo):

   ```sh
   mkdir -p videos && sudo chown 10001:10001 videos
   ```

   ```yaml
   volumes: [ "./videos:/data/videos" ]
   mem_limit: 512m
   ```
3. **Copias:** esa carpeta no entra en las copias de LoboBase. Los marcadores y las notas sí
   (están en PocketBase); los ficheros de vídeo, no.
4. **Caddy:** no necesita cambios, pero debe conservar la cabecera `Host` original (es el
   comportamiento por defecto de `reverse_proxy`). Las subidas y borrados comprueban que el
   `Origin` coincide con el `Host`.

La imagen incluye `ffmpeg` (unos 250 MB más). Los vídeos ya en H.264/AAC solo se reempaquetan;
el resto se recodifica con una única conversión a la vez.

## Nota sobre CORS

El navegador, servido desde `cr.vps1...`, hace peticiones a `crtrainer.apps.vps1...`.
Si PocketBase rechaza el origen, añade `cr.vps1.digitalpartners.es` a los orígenes
permitidos en el administrador de la app (`/_/`, Settings).
