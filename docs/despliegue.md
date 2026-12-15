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

## Nota sobre CORS

El navegador, servido desde `cr.vps1...`, hace peticiones a `crtrainer.apps.vps1...`.
Si PocketBase rechaza el origen, añade `cr.vps1.digitalpartners.es` a los orígenes
permitidos en el administrador de la app (`/_/`, Settings).
