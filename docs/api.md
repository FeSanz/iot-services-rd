# API — iot-services-rd

Base: `/api`. Auth: `Authorization: Bearer <JWT>` (`middleware/authenticateToken.js`); token vencido → **440**, inválido → 401. Envelope estándar: `{ errorsExistFlag, message, totalResults, items }` (algunas rutas viejas usan `existError`).

> "🔓" = la ruta **no** usa `authenticateToken` (verificado en dashboards/sensor data; en otros módulos revisar el archivo antes de asumir).

## Auth y usuarios — `services/iot/auth.js`, `users.js`
| Método | Ruta |
|---|---|
| POST | `/login` (devuelve token + usuario + Company.Organizations + Settings) · `/getToken` |
| GET/POST | `/users` · PUT `/users/:user_id` · PUT `/users/:user_id/status` · DELETE `/users/:id` |
| GET | `/force-logout/:userId` (revoca tokens en memoria) · `/userNumber` |
| GET | `/permissions/me` → `{ RoleId, RoleKey, RoleName, Permissions, Dashboards }` (2026-12-04; el frontend lo pide al navegar, máx. 1/min) |
| PUT | `/preferences` → guarda el tema del usuario `{ preferences: { theme, mode, dashboards } }`; `/login` lo devuelve en `Preferences` (2026-12-04) |

`PUT /users/:user_id`: si `password` llega vacío (o igual al guardado) se conserva la actual (2026-12-03).

Permisos (2026-12-03): `GET /users` → Admin, SuperAdmin, AccessManager (solo su compañía; `password` siempre `''`). `POST/PUT/DELETE /users*` → Admin, SuperAdmin (solo SuperAdmin asigna/edita SuperAdmin; no a sí mismo: rol, desactivar, eliminar). `GET /force-logout/:id` → Admin/SuperAdmin. `POST /getToken` → solo sin SuperAdmin (configuración inicial). `POST /companies` → configuración inicial o SuperAdmin. Login: 429 tras 8 intentos fallidos (15 min).

**Roles por área (fase 1, 2026-12-04, `services/iot/permissions.js`)**: `/login` agrega `RoleId`, `RoleName`, `Permissions` (`{ dashboards, control, devices, history, events, maintenance, manufacturing, users, api }` con `none|view|edit|admin`) y `Dashboards` (null = todos; lista de `dashboard_group_id`). Sin `mes_users.role_id` se usa el rol viejo: SuperAdmin/Admin → Administrador, Viewer/AccessManager → Visualizador, Andon → Andon. Desde la fase 2 las rutas de abajo revisan la matriz.

**Roles (fase 3, 2026-12-04, `services/iot/roles.js`)**:

| Método | Ruta | Uso |
|---|---|---|
| GET | `/roles` | `{ areas, levels, items: [{ role_id, company_id, key, name, description, permissions, dashboards, is_system, users }] }` (Usuarios: Ver) |
| POST | `/roles` | `{ name, description?, permissions, dashboards? }` → rol de mi compañía (Usuarios: Administrar). 409 nombre repetido |
| PUT | `/roles/:id` | igual que POST; roles propios, o plantillas si eres **Master** (aplica a todas las compañías; sin alcance de tableros). La plantilla Master no se edita. Solo un Master da el rol Master o edita a un usuario Master |
| DELETE | `/roles/:id` | solo roles propios sin usuarios (409 si tiene) |

**Ajustes por usuario (2026-12-04)**: `POST/PUT /users` con `permissions: { área: nivel }` (o null) se guardan en `mes_users.permissions` y se aplican sobre el rol. `GET /users` los devuelve en `custom_permissions`.

**Fase 4**: `GET /users` Usuarios: Ver · `POST/PUT /users*`, `/force-logout` Editar · `DELETE /users/:id` Administrar · `DELETE /sensorData/:id` Histórico: Administrar (antes sin sesión) · `PUT /alerts/:id/attend|repair|failure` Eventos: Editar · `DELETE /alerts/:id` Eventos: Administrar · `POST/PUT/DELETE /failures*` Mantenimiento: Editar. 403 «Ese usuario tiene más permisos que tú» al tocar a alguien con más permisos.

`POST/PUT /users`: `role_id` y `dashboards` opcionales. 403 si el rol o los tableros superan los del editor.

**Permisos por ruta (fase 2, 2026-12-04, `middleware/permissions.js`)**: 403 sin el nivel.

| Rutas | Nivel |
|---|---|
| `GET /dashboards/group/:groupId`, `GET /dashboardsGroup/:id/settings`, `GET` secciones y migración | `dashboards:view` + alcance |
| `POST/PUT /dashboards*`, `POST/PUT /dashboardsGroup*`, layout, secciones, duplicar/importar, `PUT …/settings` | `dashboards:edit` (+ alcance si lleva tablero) |
| `DELETE /dashboardsGroup/:id`, migrar/restaurar, `PUT` estilo de la organización | `dashboards:admin` |
| `POST/PUT /machines*`, `POST/PUT /sensors*` | `devices:edit` |
| `DELETE /machines/:id`, `DELETE /sensors/:id` | `devices:admin` |
| `POST /control/command` | `control:edit`, o `control:view` + «Permitir a operadores» (sin rol nuevo: como antes) |

Las listas de tableros (`byOrganizations`, `company/:id`) solo traen los del alcance.

### Organizaciones de la compañía — `org_admin.js` (SuperAdmin, 2026-12-03)
| Método | Ruta | Notas |
|---|---|---|
| GET | `/admin/company` | Compañía del usuario con la misma forma que en el login (`Organizations`, `Settings`); sirve para refrescar la sesión. Cualquier usuario autenticado. |
| GET | `/admin/organizations` | Organizaciones de la compañía con `UserIds` (miembros), `Icon`, `Image` y `Coordinates`. |
| POST | `/admin/organizations` | `{code, name, location?, work_method?: 'PROCESOS'\|'DISCRETA', user_ids?, icon?, image?, coordinates?: {lat, lng}}` → 201 `{organization_id, user_ids}`. Liga al creador. Código repetido → 409. Solo liga usuarios de la misma compañía. |
| PUT | `/admin/organizations/:id` | `{name?, location?, work_method?, icon?, image?, coordinates?}` (2026-12-05; `coordinates` `{lat, lng}` o `null` desde 2026-12-08, se guarda «(lng,lat)»). `icon` = nombre de ionicon; `image` = data URL png/jpeg/webp ≤ 200 000 caracteres (`null` la quita). 404 si no es de la compañía. |
| PUT | `/admin/organizations/:id/members` | `{user_ids}` reemplaza los miembros. Nunca quita al SuperAdmin que edita ni a quien solo tiene esa organización (`kept_only_org`). |

Otros roles → 403. La compañía del usuario = la de sus organizaciones (la menor si hay varias).

### Consumo de datos — `usage.js` (SuperAdmin, 2026-12-05)

`GET /admin/usage[?refresh=1][&company_id=]` → solo lectura. Estima el peso de lo guardado en la compañía del usuario (la plataforma puede elegir `company_id`; entonces la respuesta suma `companies: [{ id, name }]` y `company_id`).

`GET /admin/usage/traffic?from=AAAA-MM-DD&to=AAAA-MM-DD&tz=<min>[&company_id=]` (2026-12-08) → `{ unit: 'day'|'hour', labels[], row_bytes, organizations: [{ id, series[], total }], devices: [{ id, total }], sensors: [{ id, total }], took_ms }`. `tz` = `getTimezoneOffset()` del navegador; fechas locales, `to` incluido; máximo 92 días; 1–2 días → por hora. Días cerrados en memoria del servidor.

| Campo | Contenido |
|---|---|
| `database` | `bytes` (toda la BD), `readings_bytes` (tabla de lecturas con índices), `readings_rows` (aprox.), `row_bytes` (peso por lectura = tabla ÷ filas), `tables[]` (las 8 más pesadas) |
| `total` | `readings`, `readings_24h`, `readings_30d`, `bytes`, `bytes_per_day`, `sensors`, `devices`, `organizations`, `dashboards`, `users` |
| `organizations[]`, `devices[]`, `sensors[]` | `readings`, `readings_24h`, `readings_30d`, `bytes` (= lecturas × `row_bytes`), `last` (+ `first` por sensor) |
| `dashboards[]` | `widgets`, `bytes` (configuración guardada), `created_by` |
| `users[]` | `dashboards` y `widgets` creados, `bytes` de esos widgets, `commands` enviados |

`cached: true` = respuesta guardada (30 min por compañía; `computed_at` dice de cuándo). La primera vez tarda ~15–20 s. No hay registro de tráfico por usuario: eso no se mide.

## Máquinas y sensores — `machines.js`, `sensors.js`
| Método | Ruta |
|---|---|
| GET | `/machines/:userId`, `/machinesByOrganizations`, `/machine/:machId` |
| GET | `/machinesAndSensors/:userId`, `/machinesAndSensorsByCompany/:companyId`, `/machinesAndSensorsByOrganizations?organizations=`, `/machinesAndSensorsByOrganization`, `/machinesAndSensorsLastValues`, `/sensorHistory` |
| POST/PUT/DELETE | `/machines`, `/machines/:id`, PUT `/updateMachineStatus/:id` |
| GET/POST/PUT/DELETE | `/sensors/:machineId`, POST `/sensors/:machine_id`, `/sensors/:id` |
| POST | `/sensors/formula/test` `{ formula, value, prev?, vars? }` → `{ ok, value }` o `{ ok: false, error }` (mismo motor que la ingesta, `lib/formula.js`). GET `/sensors/formula/functions` → nombres de funciones |

**Apariencia y ubicación (2026-12-04).** `POST /machines` y `PUT /machines/:id` aceptan `machine_icon` (nombre de icono), `machine_image` (data URL png/jpeg/webp, máx. 200 000 caracteres), `latitude` y `longitude`; cada sensor acepta `sensor_color` (`#rrggbb` o `null` = color del tema). Los listados `machinesAndSensors*` los devuelven.

## Datos de sensor — `sensor_data.js` (activo), `sensor_data_original.js` (legado, no montado)
| Método | Ruta | Notas |
|---|---|---|
| GET 🔓 | `/sensorData/:sensorID` | Último valor |
| GET 🔓 | `/sensorsLatest?sensorIDs=1,2` | Último valor de varios (`DISTINCT ON`) |
| GET 🔓 | `/sensorsData?sensors=&start=&end=&limit=&period=&aggregation=` | Serie; con `period`+`aggregation` agrupa (`minute,5_minutes,15_minutes,30_minutes,hour,5_hours,day` × `avg,max,min,median,sum,count`). **Opcional `maxPoints` (10–5000)**: sin `period`, agrupa en buckets automáticos (1 s … 1 semana) para devolver ≤ maxPoints puntos por sensor; requiere `start`/`end`; `aggregation` opcional (default `avg`); la respuesta agrega `downsampling: {maxPoints, aggregation, bucketSeconds}` y cada punto trae `id: null`, `date_time_end` y `comment` "Lapso de…". Sin `maxPoints` la respuesta es idéntica a la histórica. Sin agrupar, máximo 50 000 lecturas por sensor (las más recientes; 2026-12-07). **Una query por sensor.** |
| GET 🔓 | `/sensorsDataHM?sensors=&start=&end=&aggregation=` | Agregado día × hora para heatmap |
| POST | `/sensorData` (una lectura) · `/sensorsData` (lote) | Ingesta desde dispositivos → `handlers/sensor_data_handler.js`. Ver «Ingesta desde dispositivos» abajo |
| DELETE | `/sensorData/:id` | |
| GET | `/sensorsData/export?type=excel|pdf&sensor=&start=&end=&period=&aggregation=` | `exportEndpoints.js` |
| GET 🔓 | `/sensorsData/stats?sensors=1,2&start=ISO&end=ISO` | `history_report.js`. Por sensor: `count,min,max,avg,stddev,first,last,first_time,last_time` + nombre, color, icono y dispositivo. Permiso `history:view`. Máx. 24 sensores |
| GET 🔓 | `/sensorsData/exportMulti?sensors=&start=&end=[&period=&aggregation=][&tz=-360]` | Excel de varios sensores: «Resumen» + «Datos» (pivote por lapso con `period`; lecturas sin agrupar si no, tope 200 000). `tz` = minutos respecto a UTC para que las fechas salgan en hora local |

### Ingesta desde dispositivos (2026-12-05)

Sin sesión: la credencial es el **token del dispositivo** (`mes_machines.token`), en el cuerpo (`token`), en la cabecera `X-Device-Token` o en `Authorization: Bearer <token>`. Por MQTT es el usuario de la conexión.

| Ruta | Cuerpo | Notas |
|---|---|---|
| `POST /sensorsData` (recomendada) | `{ "values": { "temp": 21.5, "presion": 3.2 }, "ts"? }` | Forma compacta: `variable: valor` |
| `POST /sensorsData` | `{ "items": [{ "sensor_var", "value", "comment"?, "ts"? }], "ts"? }` | Forma larga; `ts` de la raíz aplica a las lecturas sin `ts` propio |
| `POST /sensorData` | `{ "sensor_var", "value", "comment"?, "ts"? }` | Una lectura; la variable debe existir |

- `value`: número, texto numérico (`"21.5"`) o booleano (`true` = 1). `comment` ≤ 500 caracteres.
- `ts` (opcional): ISO 8601 o epoch en segundos/milisegundos; se acepta de 30 días atrás a 5 min adelante. Sin `ts` = hora del servidor. Las lecturas con más de 2 min de atraso se guardan pero **no** van al tiempo real ni al motor de reglas (son relleno de histórico).
- Lote: 1 a 200 lecturas; cada una se guarda por separado (una mala no tumba a las demás). Una variable nueva **crea el sensor** (solo en lote; nombre `[A-Za-z0-9_.-]`). Al crearse toma `name` (máx. 60) e `icon` del renglón en `items` (2026-12-12); `icon` debe ser del catálogo `handlers/sensor_icons.js` (copia de `mes/src/app/models/sensor-icons.ts`). Sin `icon` válido se propone por el nombre/variable; si nada coincide, `help-outline`. En sensores existentes se ignoran.
- La fórmula del sensor (`formula` + `formula_enabled`) se aplica igual que antes.

**Respuesta (misma plantilla en las dos rutas):**
```json
{
  "errorsExistFlag": false,
  "message": "OK con 1 rechazada(s)",
  "accepted": 2,
  "rejected": 1,
  "server_time": "2026-12-05T18:00:00.000Z",
  "items": [
    { "sensor_var": "temp", "status": "OK", "code": "ok", "value": 21.5, "time": "2026-12-05T18:00:00.000Z" },
    { "sensor_var": "nivel", "status": "Sensor creado automáticamente", "code": "created", "value": 3, "time": "…" },
    { "sensor_var": "presion", "status": "Error", "code": "invalid_value", "message": "value debe ser un número" }
  ]
}
```
`items[].code`: `ok` · `created` · `invalid_var` · `invalid_value` · `invalid_ts` · `sensor_not_found` · `error`. `status` se conserva por compatibilidad con firmware anterior (`"OK"` sigue significando guardado). `server_time` sirve para poner en hora al equipo.

| HTTP | Cuándo |
|---|---|
| 201 | `/sensorData`: guardada |
| 200 | `/sensorsData`: al menos una guardada (revisar `rejected`) |
| 400 | Cuerpo mal formado, sin lecturas, más de 200, o (una lectura) valor/fecha no válidos |
| 404 | Token no existe, o (una lectura) la variable no existe |
| 422 | Lote sin ninguna lectura válida |
| 500 | Error del servidor: reintentar con espera |

**Ejemplo por defecto — ESP32 (Arduino):**
```cpp
#include <WiFi.h>
#include <HTTPClient.h>

const char* URL   = "https://iot-services-rd-ww45.onrender.com/api/sensorsData";
const char* TOKEN = "<TOKEN_DEL_DISPOSITIVO>";

// Manda las lecturas en un solo envío. true = guardadas.
bool enviar(float temp, float presion) {
  if (WiFi.status() != WL_CONNECTED) return false;
  HTTPClient http;
  http.begin(URL);
  http.setTimeout(8000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Token", TOKEN);
  String body = String("{\"values\":{\"temp\":") + temp + ",\"presion\":" + presion + "}}";
  int code = http.POST(body);   // 200 = guardado · 422 = nada válido · 404 = token
  http.end();
  return code == 200;
}
```
cURL equivalente: `curl -X POST …/api/sensorsData -H "Content-Type: application/json" -H "X-Device-Token: <TOKEN>" -d '{"values":{"temp":21.5,"presion":3.2}}'`.

Compatibilidad: los cuerpos anteriores (`{token, sensor_var, value, comment}` y `{token, items:[…]}`) siguen igual; la respuesta solo **agrega** campos.

## Dashboards — `dashboards.js`, `dashboardGroups.js`, `dashboard_data.js`
Ver tabla en `mes/docs/dashboards-actual.md`. `mes_dashboards` = widget, `mes_dashboards_group` = dashboard. Las respuestas con `existError` ahora también traen `errorsExistFlag` (mismo valor).

**GET / PUT `/dashboardsGroup/:id/settings`** (auth) — estilo del tablero (`services/iot/dashboard_group_settings.js`, columna `mes_dashboards_group.settings`).
```jsonc
// PUT body
{ "settings": {
  "appearance": { "theme": "dark" },                       // opcional: mismas claves que la apariencia de la organización
  "style": { "bg": "#05022e", "textColor": "#ffffff", "pageBg": "#e9ecf3", "radius": 6, "shadow": "none" } } }
// respuesta
{ "errorsExistFlag": false, "message": "OK", "settings": { "appearance": {...}, "style": {...} }, "discarded": ["width: propiedad no permitida"] }
```
- `style`: solo claves de `style_sanitizer.js` (`bg`, `bg2`, `bgAngle`, `textColor`, `mutedColor`, `headerBg`, `headerText`, `borderColor`, `borderWidth`, `radius`, `shadow`, `font`, `titleSize`, `titleWeight`, `padding`, y de tablero `pageBg`, `pageBg2`, `pageAngle`). Colores hex/rgb(a)/transparent; números con rango; enums cerrados. No se guarda CSS libre.
- GET 404 si el tablero no existe, 403 sin acceso; sin la columna → `available:false`. PUT: Admin/SuperAdmin; 409 sin la columna.
- El estilo por widget va en `parameters.style` (mismo formato, sin `page*`), guardado con el `PUT /dashboards/:id` de siempre.

**POST `/assets`** (auth) · **GET `/assets/:key`** (público) — imágenes de widgets Banner/Imagen (`services/iot/assets.js`, tabla `mes_assets`, BYTEA).
```jsonc
// POST body (JSON, máx. 4 MB; la imagen decodificada máx. 2 MB)
{ "organization_id": 1, "name": "logo.png", "mime": "image/webp", "data": "<base64>" }
// 201
{ "errorsExistFlag": false, "message": "OK", "asset": { "key": "Xy3…", "mime": "image/webp", "size": 48211 } }
```
- Formatos: PNG, JPEG, WebP, GIF (se verifica la firma del archivo, no solo el `mime`). SVG no se acepta.
- POST: 400 formato/tamaño, 403 sin acceso a la organización, 409 si falta la tabla.
- GET devuelve los bytes con `Content-Type`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`. Es público para que funcione en `<img src>`; la clave aleatoria (18 bytes) no se puede adivinar. 404 si no existe.
- Montado antes de `express.json()` global (su parser propio admite 4 MB).

**GET / PUT `/organizations/:id/dashboard-settings`** (auth) — apariencia general de dashboards de la organización (`services/iot/organization_dashboard_settings.js`).
- GET → `{ available, settings, brand: { name, code, icon, image } }` (`brand` 2026-12-08: logo para el encabezado y el PDF); PUT body `{ settings: { theme, dashboardBg, widgetBg, cardRadius, headerStyle, titleAlign } }` (solo esas claves, validadas; colores hex).
- Acceso: usuario en la organización (`mes_users_org`); PUT además rol `Admin`/`SuperAdmin`.
- Si falta la columna `dashboard_settings`: GET `available:false` + `{}`; PUT 409.

**PUT `/dashboards/layout`** (auth) — Fase 3: guarda posición/tamaño de varios widgets en una transacción (`services/iot/dashboard_layout.js`, montado antes de `dashboards.js` para que `/dashboards/:id` no lo capture).
```jsonc
// body
{ "dashboard_group_id": 3, "items": [{ "dashboard_id": 10, "x": 0, "y": 0, "w": 6, "h": 9 }] }
// respuesta
{ "errorsExistFlag": false, "message": "OK", "updated": 1, "skipped": [] }
```
- Sin cambio de esquema: escribe `parameters.layout` (merge con `||`, conserva el resto) y además `col_size = w` e `index` (orden por fila/columna) para el renderer anterior.
- Valida: grupo de una organización del usuario (`mes_users_org`, si no 403); widgets del grupo (los demás → `skipped`); `w` 1–12, `h` 1–48, máx. 200 items.
- En el backend anterior esta URL caía en `PUT /dashboards/:id` (500 sin modificar nada); el front lo detecta y guarda widget por widget.

**POST `/dashboards/data`** (auth, solo lectura) — datos de varios widgets en una llamada. Lógica en `sensor_queries.js` (las rutas de `sensor_data.js` no se tocaron). La respuesta sale cuando termina el request más lento: la app manda los `latest` aparte y las series en grupos de 4. Series y mapas de calor comparten un tope de `DATA_HEAVY_MAX` (5) consultas a la vez.
```jsonc
// body
{ "requests": [
  { "key": "a", "kind": "latest",  "sensors": [1,2] },
  { "key": "b", "kind": "series",  "sensors": [3], "start": "ISO", "end": "ISO", "maxPoints": 500, "aggregation": "avg" /* o period, limit */ },
  { "key": "c", "kind": "heatmap", "sensors": [4], "start": "ISO", "end": "ISO", "aggregation": "max" } ] }
// respuesta
{ "errorsExistFlag": false, "items": {
  "a": { "kind": "latest", "items": [{ "sensor_id", "sensor_name", "value", "date_time" }] },
  "b": { "kind": "series", "items": [{ "sensor_id", "sensor_name", "data": [{ "id","value","comment","date_time_end","time" }] }], "bucketSeconds": 300, "aggregation": "avg" },
  "c": { "error": "Sin acceso a sensores", "denied": [4] } } }
```
Límites: 100 requests, 200 sensores por request. Todos los `latest` se resuelven en una sola query. Solo sensores de organizaciones del usuario (`mes_users_org`); un error en un key no afecta a los demás.

### Compartir un tablero por enlace — `dashboard_share.js` (2026-12-05)

Hasta **5 enlaces por tablero**, cada uno con su nombre y sus permisos.

| Método | Ruta | Sesión | Qué hace |
|---|---|---|---|
| POST | `/session/device` | sí | Equipo de la app `{ key, platform, model, manufacturer, os, appVersion, browser, login }` (auditoría, 2026-12-07). Sin `login` solo actualiza un equipo ya registrado; con `login` guarda el equipo en la sesión |
| GET | `/session/list` | sí | Mis sesiones abiertas `{ items: [{ session_id, platform, os, browser, model, created_at, last_seen, expires_at, current }] }` |
| POST | `/session/revoke` | sí | `{ sid }` cierra una mía; `{ all: true }` cierra todas menos esta → `{ closed }` |
| POST | `/session/logout` | sí | Cierra la sesión de este token (botón Salir) |
| GET | `/users/:id/sessions` | Master | Sesiones abiertas del usuario (incluye ip) |
| POST | `/users/:id/sessions/revoke` | Master | `{ sid }`, `{ device_key }` (todas las de ese equipo) o `{ all: true }` → `{ closed }` |

Sesiones (2026-12-07): vencen tras `SESSION_IDLE_HOURS` (720 = 30 días) sin uso; el token con `sid` dura `SESSION_MAX_AGE` (365d). `JWT_EXPIRES_IN` solo para tokens sin `sid`.
| PUT | `/users/:id/preferences` | Master | Tema de un usuario `{ preferences }` (null = el de la compañía) |
| GET/PUT | `/users/theme/default` | Master | Tema por defecto de la compañía `{ preferences, applyAll }` |
| GET | `/session/me` | sí | `{ items }` igual que `/login` (sin token nuevo), con el rol, permisos, tableros y organizaciones de ahora; 401 si la cuenta fue borrada o desactivada |
| GET | `/dashboardsGroup/previews?ids=30,32` | sí | `{ items: [{ id, style, sections, total, widgets: [{ t, x, y, w, h, c, i, bg }] }] }`: acomodo de la vista principal sin datos (máx. 100 tableros, 60 widgets c/u; lo ajeno no viene) |
| GET | `/dashboardsGroup/resolve?keys=31,t3140989a1` | sí | `{ items: [{ id, public_id }] }` de los tableros visibles para el usuario (máx. 50 claves; lo ajeno o inexistente no viene) |
| GET | `/dashboardsGroup/:id/shares` | sí (dashboards·view) | `{ items: [{ token, name, enabled, options, created_date }], max, defaults }` |
| POST | `/dashboardsGroup/:id/shares` | sí (dashboards·edit) | body `{ name?, options? }` → `{ share }`; 409 si ya hay 5 |
| PUT | `/dashboardsGroup/:id/shares/:token` | sí (dashboards·edit) | body `{ name?, enabled?, options? }` (solo cambia lo que venga) |
| DELETE | `/dashboardsGroup/:id/shares/:token` | sí (dashboards·edit) | elimina el enlace |
| GET | `/public/dashboards/:token` | **no** | todo lo de la vista: `{ dashboardData, version, items, settings, orgSettings, sections, options }` (`dashboardData.organization_image` / `organization_icon` desde 2026-12-08) |
| POST | `/public/dashboards/:token/data` | **no** | como `POST /dashboards/data`, solo para los sensores que usan los widgets de ese tablero |

- `token` = uuid de `mes_dashboard_shares.share_id`; inválido, pausado, eliminado o de otro tablero → 404 «Enlace no disponible».
- `options` (booleanos): `live, fullscreen, theme, range, hideBar` (true por defecto) y `png, pdf, widget, tv` (false). Solo deciden qué botones ve quien abre el enlace: ninguna ruta pública escribe.
- `dashboard_data.js` exporta `runBatch(requests, filterAccessible)`: lo usan la ruta con sesión (sensores de las organizaciones del usuario) y la pública (sensores del tablero).

## Mantenimiento / Andon — `alerts.js`, `failtures.js`, `notifications.js`
| Método | Ruta |
|---|---|
| GET | `/alerts/:companyId`, `/alertsByOrganizations/pendings`, `/alertsByOrganizations/finaliced`, `/alertsInterval/:id/:interval`, `/alertsIntervalBetween/:id/:start/:end`, `/alerts/check-active/:machineToken`, `/ping` |
| POST | `/alerts` |
| PUT | `/alerts/settings/update`, `/alerts/:alertId/attend`, `/repair`, `/failure` · DELETE `/alerts/:alertId` |
| CRUD | `/failuresByCompany/:companyId`, `/failuresByOrganizations`, `/failures`, `/failures/:failureId` |
| POST | `/registerPushToken` (FCM) |
| POST | `/customNotification` — notificación de prueba; requiere sesión. `{ title, body }` la manda a los teléfonos del propio usuario; con `token` (otro dispositivo) solo Super Administrador. Responde `{ sent, failed }` |

## Eventos (WIP) — `events.js`, `handlers/rule_engine.js`
`actions` de la regla: `sendEmail` (+ `emailList`, asunto, cuerpo), `sendRecoveryEmail`, `repeat` y `sendPush` (notificación en la app al dispararse, repetir y resolverse; abre `/events`).

GET/POST `/events/rules`, GET/PUT/DELETE `/events/rules/:event_id`, PATCH `.../status`, POST `.../duplicate`, GET `/events/history`, `/events/rules/:event_id/history`. El rule engine se ejecuta tras cada inserción de dato. Condición: `operator` (`>` `<` `>=` `<=` `==` `!=` `between` `outside`), `threshold` (mínimo en rangos), `threshold_max` (solo rangos), `delay_minutes` (mismo valor en todas: minutos que debe mantenerse). `actions`: `sendPush`, `sendEmail`, `emailList`, `emailSubject`, `emailBody`, `sendRecoveryEmail`, `recoverySubject`, `recoveryBody`, `repeat {enabled, frequency, unit}`, `resolveMinutes`. Asunto y mensaje aceptan `{evento}` `{dispositivo}` `{variable}` `{valor}` `{limite}` `{hora}`. Condiciones inválidas → 400.

## ERP / Fusion — `services/fusion/*`
| Módulo | Rutas principales |
|---|---|
| Integraciones | `/settings/:company`, `/settingsFusionExist/:company`, POST/PUT `/settingsFusion`, POST `/settings` |
| Compañías / códigos | POST `/companies`; `/codes`, `/codes/:code`, `/verifyCode/:code`, PUT `/codes/:code/:companyId` |
| Catálogos | `/organizations*`, `/items*`, `/shifts*`, `/workCenters*`, `/resourceMachines*`, `/orgResourceMachines/:organization` |
| Órdenes de trabajo | `/workOrders/:organization`, POST `/workOrders`, `/workOrders/byNumber/:n`, `/workOrdersMachines`, `/WorkOrdersItems`, PUT/DELETE |
| Campañas | `/campaign/:id`, `/campaigns/:work_center_id`, `/work-orders/without-campaign/*`, `/work-orders/assign-campaign`, `/update-sequence`, `/update-lot/:id`, `/unassign/:ids` |
| Ejecución | PUT `/woCompleted/:organizationId`, GET `/lastWOCompleted/:organizationId` |
| Despacho | `/dispatchPending/:org`, `/dispatchByShiftPending/:org`, `/dispatchByShftInterval/...`, `/dispatchByShftBetween/...`; `/workDispatch/batch`, `/workDispatch/byWorkOrder/:id`, `/byOrganization/:id`, `/history/...`, `/workDispatch/:id` |

## MQTT
- `/mqtt/status` (con sesión), POST `/mqtt/publish` (`mqtt_routes.js`, solo SuperAdmin; `MQTT_PUBLISH_OPEN=true` lo abre como antes).
- **Cliente** (`mqtt/mqtt_client.js`): conecta al broker de `mes_settings` (type `MQTT`). Topics `mes/+/erp/woCompleted`, `mes/+/iot/sensorData`, `mes/+/iot/sensorsData`; responde en `.../response`.
- **Broker propio** (`iot/mqtt_broker.js`, Aedes TCP `MQTT_BROKER_PORT` o 1883; en Render no se abre el TCP, solo `/mqtt`; `MQTT_BROKER_HOST` lo abre): auth por `mes_machines.token`, reusa los mismos handlers.
- **MQTT sobre WebSocket** (2026-12-04): el mismo broker en `wss://<host>/mqtt` (local `ws://localhost:3000/mqtt`), sobre el puerto HTTP de la app. Es la vía para dispositivos cuando el hosting solo publica HTTP/HTTPS (Render: el 1883 no es accesible desde fuera). Subprotocolo `mqtt`, mensajes de hasta 256 KB, `MQTT_WS_ENABLED=false` lo apaga. `websocket.js` manda el `upgrade` de `/mqtt` al broker; cualquier otra ruta sigue siendo el WebSocket de sensores/alertas.

### Dispositivo (TCP o WebSocket, mismas reglas)
| Qué | Cómo |
|---|---|
| Conectar | usuario = token de la máquina (`mes_machines.token`; si el firmware solo manda contraseña, va ahí). Token inválido → CONNACK 4 |
| Enviar un dato | publicar en `sensores/<var>/data` → `{"value": 12.3, "comment": "opcional", "ts": "opcional"}` (`var` = `mes_sensors.var` de un sensor de esa máquina) |
| Enviar varios | publicar en `sensores/batch/<cualquier id>` → `{"values": {"temp": 21.5, "presion": 3.2}}` o `{"items": […]}`, con `ts` opcional (mismo cuerpo que `POST /sensorsData`, sin `token`) |
| Recibir comandos | suscribirse a `comandos/<machine_id>/#` (solo los de su máquina; otra máquina = suscripción negada) → `{"value", "command_id", "sensor_id", "ts"}` |
| Confirmar un comando | por ahora, publicar el nuevo estado como dato del sensor (`sensores/<var>/data`) |

Ejemplo (mqtt.js): `mqtt.connect('wss://iot-services-rd-ww45.onrender.com/mqtt', { username: TOKEN })`. En ESP32: cliente MQTT de ESP-IDF con `uri = "wss://…/mqtt"` (PubSubClient no soporta WebSocket).

## Control de equipos (`control.js`) — widgets Interruptor, Botón y Deslizador

> 2026-12-05: tipo `input` («Entrada de valor»): cualquier número finito (|v| ≤ 1e12), dentro de `min`/`max` si el widget los tiene. Programas de prueba para ESP32 en `examples/esp32/`.
| Método | Ruta | Uso |
|---|---|---|
| POST | `/control/command` | `{ widget_id, value }` → `{ command_id, value, topic, local, external }` (`local`/`external` = se publicó en ese broker) |
| GET | `/control/commands?widget_id=&limit=` | Últimos comandos del sensor del widget (`items`, 10 por defecto, máx. 50) |

- Errores: 400 valor no permitido · 401 sin sesión · 403 sin permiso u otra organización · 404 no es widget de control · 429 muy seguido (700 ms) · 503 sin broker.
- **Contrato con el equipo (firmware):**
  1. Conectar al broker propio con el token de la máquina (`mes_machines.token`).
  2. Suscribirse a `comandos/<machine_id>/<var>` (o `comandos/<machine_id>/#`). Payload JSON: `{ "value": 1, "command_id": 12, "sensor_id": 7, "machine_id": 1, "ts": "<ISO>" }`. En el broker externo (`mes_settings`) el tópico es `mes/<company_id>/iot/command/<machine_id>/<var>`.
  3. Aplicar y **reportar el nuevo estado** como lectura normal del mismo sensor (`sensores/<var>/data` o `POST /sensorData`). El widget marca "Confirmado" cuando la lectura llega con el valor enviado (espera 10 s).
- Un equipo no puede suscribirse a comandos de otra máquina ni publicar en `comandos/`.

## Correos y contraseñas por enlace — 2026-12-05
Detalle en [correos-y-acceso.md](correos-y-acceso.md).

| Ruta | Sesión | Qué hace |
|---|---|---|
| `POST /auth/forgot-password` `{ email }` | No | Manda el enlace (60 min). Siempre responde igual. 429 si se abusa. |
| `GET /auth/reset-password/:token` | No | `{ kind: reset|invite, name, email, minLength }` o 404 si venció/se usó. |
| `POST /auth/reset-password` `{ token, password }` | No | Guarda la contraseña (base64 como en el login; mínimo 8; no puede ser la inicial) y apaga `must_reset`. |
| `POST /users` | Sí (`users` editar) | **2026-12-05:** crea el usuario con la contraseña inicial (`DEFAULT_USER_PASSWORD`, omisión `space123`) y `must_reset = true`. **No manda correo.** El `password` del cuerpo se ignora (salvo en el alta inicial/setup). Responde `must_reset`. |
| `POST /login` con `must_reset` | No | Con la contraseña correcta **no** entra: manda el enlace de restablecer (60 min, máx. uno cada 2 min) y responde **403** `{ code: "PASSWORD_RESET_REQUIRED", mailSent, email (enmascarado), message }`. |
| `POST /users/:id/reset-password` | Sí (`users` editar) | «Restablecer contraseña»: manda el enlace, marca `must_reset` y cierra sus sesiones. Nadie le escribe la contraseña. |
| `PUT /users/:id` | Sí (`users` editar) | El `password` solo se aplica si es tu propio usuario; para otro se ignora. |
| `GET /users` | Sí (`users` ver) | Cada usuario trae `must_reset`. Solo a un SuperAdmin le agrega `defaultPassword` (las contraseñas reales están con hash: nadie las puede ver). |
| `POST /users/:id/invite` | Sí (`users` editar) | Reenvía el enlace. |
| `GET /email-templates` | Sí (`users` admin) | Redacción vigente de cada plantilla, variables y si está cambiada. |
| `PUT /email-templates/:key` | Sí (`users` admin) | Guarda `{ subject, title, body, button, accent }` (vacío = omisión). |
| `DELETE /email-templates/:key` | Sí (`users` admin) | Vuelve a la de omisión. |
| `POST /email-templates/:key/preview` | Sí (`users` admin) | HTML con datos de ejemplo; `{ send: true }` la manda a tu correo. |

## KPIs de paros (`kpis.js`) — 2026-12-05
`GET /kpis/summary` (sesión). Parámetros: `organization` (obligatorio, debe ser del usuario), `start` y `end` (ISO; máximo 400 días), `machines` (ids separados por coma; vacío = todas), `tz` (minutos al oeste de UTC, p. ej. `360`, para alinear días), `bucket` (`hour`·`day`·`week`·`month`; por omisión según el rango).

Respuesta: `period {start,end,bucket}`, `total` (disponibilidad, paros, minutos de paro programado y no programado, `mtbf_min`, `mttr_min`, `mtta_min`, `oee/performance/quality = null`), `machines[]` (lo mismo por máquina + `timeline` de tramos `{s,e,k:'down'|'planned',name,open}`), `failures[]`, `areas[]`, `types[]`, `trend[]` (`{t, availability, down_min, planned_min, stops}`) y `notes`. Cálculo en `lib/kpis.js`. Solo lectura.

## WebSocket (`services/websocket/websocket.js`)
Mismo servidor HTTP. El cliente envía `{ typews, ... }`:
| typews | Campo | Función de envío |
|---|---|---|
| `sensor` | `sensor_id` (**uno por socket**, legado) | `notifySensorData(sensorId, {data:{sensorId,sensor_var,value,time}})` |
| `sensor-subscribe` / `sensor-unsubscribe` | `sensors: [ids]` (varios por socket, máx. 1000) | mismo `notifySensorData`, mismo payload |
| `alerts` | `organization_id` | `notifyAlert(org, payload, action)` |
| `events` | `organization_id` | `notifyEvent` |
| `workorders-new` / `workorders-advance` | `organization_id` | `notifyNewWorkOrders` / `notifyWorkOrdersAdvance` |


### Cambios de configuración en vivo (2026-12-04)

- Suscripción: `{ "typews": "changes", "company_id": 1, "client_id": "<id de la pestaña>" }`.
- Aviso: `{ "typews": "change", "area": "dashboards|devices|users|organizations|failures", "scope": "<id del tablero o null>", "action": "new|update|delete", "origin": "<client_id que lo hizo>" }`. Solo dice qué cambió; el cliente vuelve a pedir los datos por HTTP.
- Lo emite `middleware/changeNotifier.js` según la ruta. El frontend manda `X-Client-Id`, `X-Change-Company` y, dentro de un tablero, `X-Change-Scope`.
- Latido: el servidor hace `ping` cada 30 s y contesta `{"typews":"pong"}` a `{"typews":"ping"}`.

## Duplicar / importar tableros (`dashboard_transfer.js`)

| Método | Ruta | Body | Respuesta |
|---|---|---|---|
| POST | `/api/dashboardsGroup/:id/duplicate` | `{ name? }` (por defecto "<nombre> (copia)") | 201 `{ group: { dashboard_group_id, group_name, organization_id }, widgets }` |
| POST | `/api/dashboardsGroup/:id/import` | `{ widgets: [{ name, color, borderFlag, dateRange, colSize, parameters }] }` | 201 `{ created }` · 400 si algún widget es inválido |

Ambos: JWT + pertenecer a la organización del tablero; 404 si no existe, 403 sin acceso. Transacción (todo o nada).


> 2026-12-04: `style`/`styleDark` del tablero aceptan `pagePattern` (`none` | `blobs`), `pageAccent` y `pageAccent2` (fondo con manchas difuminadas).
> 2026-12-03: `settings` también acepta `styleDark` (mismas claves que `style`; se usa con la app en modo oscuro, vacío = `style`) y `appearance.theme = 'auto'` (también en `/organizations/:id/dashboard-settings`).
> 2026-12-04: `settings.icon` (ionicon, p. ej. `flash-outline`) identifica el tablero en el menú; si el PUT no trae `icon` se conserva el guardado. `byOrganizations` incluye `icon` en cada grupo.

> 2026-12-03: `settings` de `/dashboardsGroup/:id/settings` acepta también `view: { density, refreshSec, fit }` (valores en `sanitizeView`; `fit`: `screen` | `fixed`). Desde la misma fecha también `zoom` (50–150, múltiplo de 5; 100 = por defecto, no se guarda).

## Tablero a partir de una descripción (`services/ai/tablero.js`) — 2026-12-07

`POST /api/ai/dashboard-draft` — sesión + `dashboards·edit`. No guarda nada.

- Cuerpo: `{ prompt (≤2000), organization_id, catalog: [...], themes: [{id,label}] }`. `catalog` sale del registro de widgets del front (`aiCatalog()`); el servidor solo se queda con los tipos permitidos.
- Respuesta: `items: { dashboards: [{ name, description, theme, tint, widgets: [{ type, name, w, h, sensors:[id], machine, range, preset, params }] }], dropped, elapsed_ms }`.
- Errores: 400 falta prompt/catálogo · 403 organización fuera de alcance o asistente apagado · 422 `TABLERO_VACIO` · 429 cupo · 502 `TABLERO_RARO` · 503 sin llave o `AGENT_ENABLED` apagado.
- Límites: 5 tableros, 60 widgets por tablero, 300 sensores en el prompt, catálogo ≤ 60 KB.

### Reorganizar un tablero existente — 2026-12-07

`POST /api/ai/dashboard-restructure` — sesión + `dashboards·edit`. No guarda nada; el front aplica con `PUT /dashboards/layout` e `import`.

- Cuerpo: `{ prompt (≤2000), organization_id, widgets: [{ id, type, name, w, h }] (≤200), themes: [{id,label}] }`.
- Respuesta: `items: { items: [{ id, w, h } | { new: 'separator'|'banner'|'text', name, w, h }], theme, tint, summary, dropped, restored, elapsed_ms }`. Siempre incluye todos los ids enviados, una vez.
- Errores: como `dashboard-draft` (400 · 403 · 429 · 502 `TABLERO_RARO` · 503).

### Proveedores del asistente

`groq`, `openai`, `ollama` (formato OpenAI por `fetch`) y **`anthropic`** (SDK oficial, llave `sk-ant-…`, modelo p. ej. `claude-opus-5-5`).

## Secciones de tablero (`dashboard_sections.js`) — Fase 4

| Método | Ruta | Body / query | Respuesta |
|---|---|---|---|
| GET | `/api/dashboards/sections` | `?dashboard_group_id=7` | `{ available, items: [{ section_id, name, index, collapsed, settings }] }` |
| POST | `/api/dashboards/sections` | `{ dashboard_group_id, name, settings? }` | 201 `{ item }` (máx. 30 por tablero) |
| PUT | `/api/dashboards/sections/order` | `{ dashboard_group_id, ids: [...] }` | `{ updated }` |
| PUT | `/api/dashboards/sections/assign` | `{ dashboard_group_id, dashboard_id, section_id \| null, layout? }` | `{ section_id, layout }` |
| PUT | `/api/dashboards/sections/:id` | `{ name?, collapsed?, settings? }` | `{ item }` |
| DELETE | `/api/dashboards/sections/:id` | — | `{ moved }` (widgets → principal) |

`settings = { color: '#rrggbb', icon: 'nombre-ionicon' }`. JWT + organización del tablero. Sin tablas: GET `available:false`, resto 409.

## Migración y respaldos (`dashboard_migration.js`) — Fase 7

| Método | Ruta | Body | Respuesta |
|---|---|---|---|
| GET | `/api/dashboardsGroup/:id/migration` | — | `{ available, version, current: 2, backups: [{ backup_id, reason, created_date, widgets }] }` |
| POST | `/api/dashboardsGroup/:id/migrate` | `{ items: [{ dashboard_id, x, y, w, h }] }` | `{ backup_id, updated, version: 2 }` |
| POST | `/api/dashboardsGroup/:id/backups` | `{ reason?: 'edit' }` | `{ backup_id, skipped }` — respalda el estado actual; si es igual al último no crea otro |
| POST | `/api/dashboardsGroup/:id/backups/:backupId/restore` | — | `{ restored, missing, version, before_backup_id }` — antes respalda el estado actual (`before-restore`) |

Migrar respalda las filas completas de los widgets en `mes_dashboard_backups` y guarda `parameters.layout`; restaurar regresa `parameters`, `col_size`, `index` y `section_id` (no borra widgets nuevos ni recrea borrados).

> 2026-12-03: `GET /dashboards/group/:id` devuelve además `section_id` en cada widget (columna nueva). Duplicar copia secciones y versión.

> 2026-12-04: los sensores llevan `formula` y `formula_enabled` (GET `machinesAndSensors*`, POST `/sensors/:machine_id`, PUT `/machines/:id`, PUT `/sensors/:id`). La fórmula se aplica al recibir el dato (HTTP y MQTT) solo si está habilitada; puede usar `sensor_value`/`x`, `prev` y las variables de otros sensores del mismo dispositivo. `PUT /machines/:id` responde 400 si una fórmula habilitada no es válida o hay variables repetidas, y acepta `organization_id`.

## Solicitudes de acceso (`access_requests.js`) — 2026-12-08

Dueño de la plataforma = `mes_users.platform_role = 'owner'` (no basta el rol SuperAdmin).

| Método | Ruta | Acceso | Body / respuesta |
|---|---|---|---|
| POST | `/api/public/access-requests` | público | `{ name, email, phone?, company_name, organization_name, notes?, website }` (`website` = trampa, debe ir vacío) → `{ emailSent }`; 409 si el correo ya existe; 429 por exceso |
| POST | `/api/public/access-requests/confirm` | público | `{ token }` → confirma (48 h); avisa por correo y push a los dueños (`data.route='/settings/access-requests'`) |
| GET | `/api/admin/access-requests/count` | plataforma | `{ pending }`; 403 para los demás |
| GET | `/api/admin/access-requests/targets` | plataforma | `{ companies: [{ company_id, name, organizations: [{ organization_id, code, name }] }], roles: [{ role_id, key, name, company_id }] }` (sin Master) |
| GET | `/api/admin/access-requests?status=` | plataforma | `pending` \| `approved` \| `rejected` \| `unconfirmed`; cada fila trae `granted_company` y `granted_organization` |
| POST | `/api/admin/access-requests/:id/approve` | plataforma | `{ mode: 'new' }` (omisión) crea compañía + organización + usuario SuperAdmin; `{ mode: 'join', organization_ids, role_id }` lo une a organizaciones de una sola compañía (400 si son de varias, sin organizaciones o rol inválido/Master). Responde `{ mode, user_id, company_id, emailSent, emailReason? }` |
| POST | `/api/admin/access-requests/:id/reject` | plataforma | `{ reason?, notify? }` → `{ emailSent }` |

> 2026-12-08: `POST /mqtt/publish` y `POST /customNotification` con token exigen ser plataforma. `GET /admin/usage` a quien no es plataforma devuelve `database: { row_bytes }` solamente.

## Conector MCP (`services/ai/mcp.js`) — 2026-12-10

Para que una IA externa consulte MES en solo lectura. El token es personal (`Authorization: Bearer mes_mcp_…`).

| Método | Ruta | Acceso | Body / respuesta |
|---|---|---|---|
| POST | `/api/mcp` | token MCP | JSON-RPC 2.0 (uno o lote): `initialize`, `ping`, `tools/list`, `tools/call`. 401 + `WWW-Authenticate` sin token o con token inválido/vencido/revocado; 403 si la empresa lo tiene apagado, el rol no tiene `ai` o el usuario ya no está en la empresa |
| GET | `/api/mcp/tokens?company_id=` | sesión | `{ company_id, enabled, canUse, canManage, tools, items (mías), all? (empresa, con users·admin) }` |
| POST | `/api/mcp/tokens` | sesión + `ai·view` + empresa encendida | `{ name, days: 30\|90\|365\|0 }` → `{ token (solo aquí), item }`; máx. 10 activas |
| DELETE | `/api/mcp/tokens/:id` | dueño o `users·admin` | revoca al instante |
| PUT | `/api/mcp/settings` | `users·admin` | `{ enabled }` → fila `MCP_FLAG`; `{ daily_limit }` (10–5000) → fila `MCP_DAILY_LIMIT` de `mes_settings` |
| GET | `/api/mcp/tokens/:id/activity?days=&limit=` | dueño o `users·admin` | últimas consultas de la conexión (de `mes_ai_audit`): `{ items: [{ at, tool, ok, error, ms, args }] }`; días 1–90 (7), límite 1–500 (100) |
| PUT | `/api/mcp/tokens/:id` | `users·admin` | `{ daily_limit: n \| null }` límite propio de la conexión (null = el de la empresa) |

Cada conexión de `GET /mcp/tokens` trae `today_by_tool` (`{ herramienta: n }` de hoy). Cupo diario (2026-12-11): 200 consultas por conexión y día si la empresa no fija otro; solo cuentan los `tools/call` de datos. Cada resultado añade «Consultas de hoy: N de M (quedan R…)»; `mi_consumo` lo devuelve como JSON sin gastar. `GET /mcp/tokens` trae `daily_limit`, `limit_range` y por conexión `calls_today`, `daily_limit`, `own_limit`.

Herramienta → área: producción, órdenes, plan y artículos → `manufacturing`; paros → `maintenance` o `events`; OEE y panorama → `maintenance` o `manufacturing`; sensores → `history` o `devices`.
