# AGALLON RIDERS — versión 2 (Cloudflare)

App del club: web instalable (PWA) + APK de Android, todo alojado en **Cloudflare** (gratis).
Ya no usa Supabase.

## Qué incluye
- **Inicio** con tu usuario, tus puntos, avisos pendientes, la próxima ruta y un menú con todas las secciones.
- **Mi garaje**: motos con foto y **mantenimiento de aceite, rueda delantera y rueda trasera**, con aviso
  cuando toca (en el inicio, en Avisos y como notificación del móvil con la app abierta).
- **Rutas**: calendario, apuntarse, editar/borrar y confirmar asistencia con casillas.
- **Navegación**: mapa con tu posición, velocímetro y botones a Google Maps / Waze.
- **Chat del club** con frases rápidas, emojis y compartir ubicación.
- **Minijuego** «Esquiva las bicis» con ranking.
- **Ranking**, perfiles públicos con garaje y **Avisos** del club.
- **Administración**: contraseñas temporales para quien la olvide, nombrar administradores e importar
  los datos de la app antigua.

## Cómo está hecho
| Carpeta / archivo | Para qué sirve |
|---|---|
| `public/` | La web: `index.html`, estilos, módulos JS, iconos, vídeo |
| `worker/index.js` | El servidor (API en `/api/...`): cuentas, motos, rutas, chat, etc. |
| `worker/schema.js` | Tablas de la base de datos (se crean solas) |
| `wrangler.jsonc` | Configuración de Cloudflare (Worker + base de datos D1) |
| `android/` y `.github/workflows/apk.yml` | Generación de la APK |

- **Base de datos:** Cloudflare D1. Se crea sola en la primera publicación y las tablas se crean
  solas al arrancar.
- **Fotos:** se reducen en el móvil (máx. 1280 px) y se guardan en la propia D1.
- **Cuentas:** correo y contraseña (cifrada con PBKDF2). Sesión de 60 días en una cookie segura.
  Tras 8 intentos fallidos se bloquea 15 minutos.
- **El primer usuario que se registre será administrador.** Regístrate tú el primero.
- **Novedades:** la app comprueba cada 20 s si hay cambios, y el chat cada 4 s mientras está abierto.

## 1. Publicar en Cloudflare (una sola vez)
1. Entra en https://dash.cloudflare.com con la cuenta donde está ahora la web
   (la de `agallon-riders.crespo94fad.workers.dev`).
2. **Workers & Pages** → abre el Worker **agallon-riders** → **Settings** → **Build** →
   **Connect** a GitHub y elige el repositorio `xkamikazehx/Agallon-Riders`, rama `main`.
   - Build command: *(vacío)*
   - Deploy command: `npx wrangler deploy`
   (Si no existiera el Worker: **Create** → **Import a repository** y el mismo repositorio.)
3. A partir de ahí, **cada cambio que entre en `main` se publica solo**. En la primera publicación
   Cloudflare crea la base de datos `agallon-riders-db`.
4. Abre la web, pulsa **Crear cuenta** y regístrate: serás el administrador.

Cada vez que cambies archivos de `public/`, sube el número de `CACHE_NAME` en `public/sw.js`
(por ejemplo `v4` → `v5`) para que los móviles cojan la versión nueva.

## 2. Contraseñas olvidadas
No se envían correos. Un administrador entra en **Mi perfil → Administración**, pulsa
**Contraseña temporal** junto al rider y se la pasa (WhatsApp, en persona…). Al entrar con ella,
la app le obliga a elegir una nueva.

## 3. Recuperar los datos de la app antigua (Supabase) — opcional
El proyecto de Supabase está pausado. Para sacar los datos hay que reactivarlo un momento:
1. En Supabase, pausa **temporalmente** otro de tus proyectos gratuitos y reactiva el de Agallon.
2. En su **SQL Editor** ejecuta esta consulta y descarga el resultado como `agallon-export.json`:
   ```sql
   select json_build_object(
     'users', (select json_agg(json_build_object(
         'id', u.id, 'email', u.email, 'password_hash', u.encrypted_password,
         'display_name', p.display_name, 'bio', p.bio, 'birth_date', p.birth_date,
         'is_admin', false, 'created_at', p.created_at))
       from auth.users u join public.profiles p on p.id = u.id),
     'bikes', (select json_agg(b) from public.bikes b),
     'routes', (select json_agg(r) from public.routes r),
     'route_signups', (select json_agg(s) from public.route_signups s),
     'attendance', (select json_agg(a) from public.attendance a),
     'notifications', (select json_agg(n) from public.notifications n)
   ) as export;
   ```
3. Vuelve a pausar Agallon en Supabase y reactiva tu otro proyecto.
4. En la app nueva, como administrador: **Mi perfil → Administración → Importar datos** y elige el archivo.

Los miembros conservan su contraseña de siempre (se convierte al nuevo formato al entrar por primera vez).
Si alguno ya se había registrado en la app nueva con el mismo correo, sus datos antiguos pasan a su cuenta.
Las fotos antiguas no se recuperan: hay que volver a subirlas.
Cuando todo esté bien, puedes borrar el proyecto de Supabase (Settings → General → Delete project).

## 4. APK de Android
La APK se genera en GitHub (**Actions → Generar APK → Run workflow**) y queda en
`public/Agallon-Riders.apk` (lo que descarga el botón de la web) y en **Releases**:
https://github.com/xkamikazehx/Agallon-Riders/releases/latest/download/Agallon-Riders.apk

Antes, la primera vez, crea la llave de firma (necesitas Java):
```bash
keytool -genkeypair -v -keystore agallon.keystore -alias agallon -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 agallon.keystore > agallon.keystore.b64     # en Mac: base64 -i agallon.keystore -o agallon.keystore.b64
```
y crea en GitHub → *Settings → Secrets and variables → Actions* los secretos
`ANDROID_KEYSTORE_BASE64` (contenido del .b64), `ANDROID_KEYSTORE_PASSWORD` y `ANDROID_KEY_PASSWORD`.
**Guarda la llave fuera del repositorio: si se pierde, los móviles no podrán actualizar la app.**

## Desarrollo en tu ordenador (opcional)
```bash
npm install
npx wrangler dev      # abre http://localhost:8787 con una base de datos local
```

## Límites del plan gratuito de Cloudflare
100.000 peticiones al día y 5 GB de base de datos: de sobra para un club. Las notificaciones con la app
cerrada (push) quedan para una siguiente fase.
