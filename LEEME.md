# AGALLON RIDERS — versión 2

Aplicación web instalable (PWA) del club, conectada a Supabase. La misma app funciona en
Android (APK), iPhone (acceso en pantalla de inicio) y ordenador.

## Qué incluye
- **Inicio** con tu usuario, tus puntos, avisos pendientes, la próxima ruta y un menú con todas las secciones.
- **Mi garaje**: tus motos con foto y **mantenimiento de aceite, rueda delantera y rueda trasera**.
  Cada cambio guarda fecha, kilómetros y cada cuántos meses toca el siguiente; la app avisa cuando
  falta poco o ya ha vencido (en el inicio, en Avisos y como notificación del móvil).
- **Rutas**: calendario, apuntarse, editar o borrar, y confirmar asistencia con casillas.
- **Navegación**: mapa con tu posición, velocímetro, velocidad máxima y km recorridos, y botones para
  ir a la salida de cada ruta con Google Maps o Waze.
- **Chat del club** en tiempo real, con frases rápidas, emojis y botón para compartir tu ubicación.
- **Minijuego** «Esquiva las bicis» con ranking del club.
- **Ranking** de asistencia y perfil público de cada rider con su garaje.
- **Avisos** del club (los publican los administradores) y recuperación de contraseña.

## Archivos
| Archivo | Para qué sirve |
|---|---|
| `index.html`, `styles.css` | Estructura y diseño (colores del logo: rojo, azul y blanco) |
| `app.js` | Núcleo: sesión, inicio, rutas, ranking, perfil y avisos |
| `mantenimiento.js` | Aceite y ruedas con avisos |
| `chat.js` | Chat del club |
| `mapa.js` | Navegación y velocímetro |
| `juego.js` | Minijuego |
| `schema.sql` | Base de datos y reglas de seguridad de Supabase |
| `android/twa-manifest.json` y `.github/workflows/apk.yml` | Generación automática de la APK |

## 1. Actualizar Supabase (obligatorio al pasar a la versión 2)
1. Abre tu proyecto en https://supabase.com/ → **SQL Editor** → consulta nueva.
2. Pega **todo** `schema.sql` y pulsa **Run**. Puede ejecutarse varias veces sin perder datos: crea las
   tablas nuevas (mantenimiento, chat, juego), mueve la fecha de nacimiento a una tabla privada y
   cambia las reglas de seguridad.
3. Nombra a los administradores (pueden publicar avisos, borrar rutas o mensajes y confirmar
   asistencias de cualquiera). Ejecuta, cambiando el correo:
   ```sql
   update public.profiles set is_admin = true
   where id = (select id from auth.users where email = 'tu-correo@ejemplo.com');
   ```
4. En **Authentication → URL Configuration**, pon la dirección de la web en *Site URL*
   (`https://agallon-riders.crespo94fad.workers.dev`) y añádela también en *Redirect URLs*.
   Sin esto, el enlace de «He olvidado mi contraseña» no vuelve a la app.

### Reglas del ranking (para evitar trampas)
- Solo puntúan las asistencias en rutas **que ya han empezado**.
- Solo se puede confirmar a quien **estaba inscrito**.
- El organizador confirma a los demás, **pero no a sí mismo**: a él lo confirma un administrador.
- Solo te puedes apuntar o desapuntar **antes** de que empiece la ruta.

## 2. Publicar la web
Sube los cambios a GitHub como siempre; tu Cloudflare publicará la nueva versión. Cada vez que
cambies archivos de la app, sube el número de `CACHE_NAME` en `sw.js` (por ejemplo `v3` → `v4`) para
que los móviles cojan la versión nueva.

## 3. APK de Android
La APK se genera sola en GitHub y queda en la raíz del repositorio como `Agallon-Riders.apk`, que es
el archivo que descarga el botón de la web.

**Solo la primera vez — crear la llave de firma.** Con Java instalado, en una terminal:
```bash
keytool -genkeypair -v -keystore agallon.keystore -alias agallon -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 agallon.keystore > agallon.keystore.b64     # en Mac: base64 -i agallon.keystore -o agallon.keystore.b64
```
Guarda `agallon.keystore` y sus contraseñas en un sitio seguro y fuera del repositorio. **Si la llave
se pierde, los móviles que ya tengan la app no podrán actualizarla.**

En GitHub → *Settings → Secrets and variables → Actions* → *New repository secret*, crea:
- `ANDROID_KEYSTORE_BASE64`: el contenido de `agallon.keystore.b64`
- `ANDROID_KEYSTORE_PASSWORD`: la contraseña del keystore
- `ANDROID_KEY_PASSWORD`: la contraseña de la clave (si no pusiste otra, la misma)

**Para cada versión nueva:** primero publica la web (paso 2), porque la APK descarga el icono desde
ella. Después ve a GitHub → *Actions* → **Generar APK** → *Run workflow* e indica la versión.
En unos minutos, `Agallon-Riders.apk` y `.well-known/assetlinks.json` quedarán actualizados en el repo,
y la APK se publicará también en **Releases** de GitHub con su número de versión. Enlace fijo a la última:
https://github.com/xkamikazehx/Agallon-Riders/releases/latest/download/Agallon-Riders.apk
El archivo `assetlinks.json` es el que hace que la app se abra a pantalla completa, sin barra de dirección.

## Pendiente para una siguiente fase
- **Notificaciones con la app cerrada** (push real). Ahora los avisos de mantenimiento salen al abrir la
  app y como notificación mientras está abierta. Para que lleguen con la app cerrada hace falta un
  servicio de envío (por ejemplo, una Edge Function de Supabase con Web Push).
- Las fotos se guardan en buckets públicos: quien tenga la URL puede verlas. No subas imágenes privadas.
- El minijuego guarda el récord desde el propio móvil; un usuario con conocimientos técnicos podría falsearlo.
