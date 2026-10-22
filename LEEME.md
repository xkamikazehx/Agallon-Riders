# AGALLON RIDERS — proyecto inicial

Este paquete contiene una primera base funcional para una aplicación web instalable (PWA) conectada a Supabase.

## Incluye
- Registro e inicio de sesión por correo y contraseña.
- Perfil público para miembros registrados.
- Añadir motos y fotos.
- Crear rutas, ver calendario y apuntarse/cancelar inscripción.
- Ranking: 1 punto por asistencia confirmada.
- Centro inicial de notificaciones.
- Esquema SQL con políticas RLS de partida.

## Importante antes de usarlo
Es una versión inicial de desarrollo. No la publiques para usuarios reales hasta probar todos los permisos y completar la lógica de notificaciones, confirmación de asistencia y gestión de imágenes. Las notificaciones push del sistema operativo todavía no están implementadas; el centro de avisos interno es una primera versión.

## Paso 1: crear Supabase
1. Entra en https://supabase.com/ y crea un proyecto.
2. Guarda de forma segura la contraseña de la base de datos.
3. En el proyecto, abre SQL Editor.
4. Copia todo `schema.sql`, pégalo en una consulta nueva y ejecútalo.
5. En Project Settings / API (o Data API), copia la Project URL y la clave publicable/anon.

## Paso 2: conectar la aplicación
1. Abre `app.js` con un editor de texto.
2. Sustituye:
   - `PEGA_AQUI_LA_URL_DE_SUPABASE`
   - `PEGA_AQUI_LA_CLAVE_PUBLICABLE`
3. No pegues nunca la clave `service_role` en el frontend.

## Paso 3: configurar autenticación
1. En Supabase, abre Authentication > URL Configuration.
2. Configura la URL del sitio cuando sepas dónde vas a publicarlo.
3. En Authentication > Providers, comprueba que Email está activado.
4. Durante las pruebas, puedes ajustar la confirmación por correo; para producción es preferible mantenerla activada.

## Paso 4: probar localmente
No abras `index.html` directamente con doble clic, porque los módulos JavaScript pueden bloquearse. Usa un servidor local, por ejemplo la extensión Live Server de Visual Studio Code, o publica los archivos en un hosting HTTPS.

## Notas funcionales
- El ranking se calcula desde la tabla `attendance`: cada combinación única usuario+ruta vale un punto.
- En esta primera versión, solo quien creó la ruta puede confirmar sus asistentes.
- Los avisos internos son una base inicial. El envío real de push requiere implementar un servicio seguro (por ejemplo Edge Function) y registrar permisos/suscripciones del dispositivo.
- El SQL aplica políticas RLS iniciales, pero deben probarse con cuentas distintas antes de abrir el registro al público.
- Las fotos se guardan en buckets públicos; por tanto, cualquier persona que obtenga la URL podría verlas. No subas imágenes privadas.
