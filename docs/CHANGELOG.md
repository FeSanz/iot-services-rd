# CHANGELOG — iot-services-rd

Formato: `## 2026-12-04 — Fórmulas de sensores (variables calculadas)

- **SQL: YA APLICADO en Render** (aditivo): `ALTER TABLE mes_sensors ADD COLUMN IF NOT EXISTS formula_enabled BOOLEAN NOT NULL DEFAULT TRUE`. Al final de `assets/db/indices.sql`.
- `lib/formula.js`: motor único (mathjs restringido). Variables `sensor_value`/`x`/`valor`, `prev`/`anterior` y **otras variables del mismo dispositivo** por su `var`. Funciones nuevas: `map`, `scale`, `clamp`, `deadband`, `iff`, `between`, `rnd`, conversiones (`c2f`, `psi2bar`, `ma2range`…), `bit`, además de las de mathjs (`abs`, `sqrt`, `min`, `max`, `log`…), comparaciones y `cond ? a : b`. Sin asignaciones ni `import/evaluate/parse`. Resultado no numérico o error → se guarda el valor original (un aviso por sensor).
- `services/handlers/sensor_formula.js` → la usan **los dos** caminos de ingesta (`/sensorData` antes ignoraba la fórmula) y MQTT.
- `formula_enabled = false`: la fórmula queda guardada pero no se aplica.
- `POST /sensors/formula/test` y `GET /sensors/formula/functions` (sesión). `PUT /machines/:id` valida fórmulas habilitadas y variables repetidas (400), guarda `formula_enabled` y ahora sí cambia `organization_id`.



## 2026-12-12 — Sensores nuevos con icono

- Al darse de alta solo (lote HTTP o MQTT), el sensor toma `name` e `icon` del renglón en `items`. El icono se valida contra el catálogo (`services/handlers/sensor_icons.js`, copia del de la app); sin uno válido se propone por el nombre de la variable (luz → sol, sonido → bocina, accel_x → vibración…). Antes siempre quedaba `help-outline`.
- Datos: iconos corregidos en los 7 sensores del dispositivo 148 (SEEED). Ver bitácora.

## 2026-12-11 — Conector MCP: cupo diario de consultas

- Cada conexión tiene un cupo de consultas por día (hora de México): **200** de fábrica; la empresa lo cambia (`mes_settings` `MCP_DAILY_LIMIT`, 10–5000) y cada conexión puede tener el suyo (`daily_limit`). Se cuenta solo `tools/call` de datos, con un `UPDATE` atómico que no deja pasar del límite.
- La IA lo sabe: cada resultado trae un segundo texto «Consultas de hoy: N de M (quedan R…)», la herramienta nueva `mi_consumo` lo dice sin gastar cupo y las instrucciones del servidor piden ahorrar consultas. Sin cupo → resultado con `isError` y cuándo se renueva.
- `GET /mcp/tokens` devuelve `daily_limit` de la empresa, `limit_range` y por conexión `calls_today`, `daily_limit`, `own_limit`. `PUT /mcp/settings` acepta `{ daily_limit }`; nuevo `PUT /mcp/tokens/:id` `{ daily_limit | null }` (`users·admin`).
- **SQL: YA APLICADO en Render** (aditivo): `assets/db/mcp_tokens_cupo.sql` (`calls_day`, `calls_count`, `daily_limit` en `mes_mcp_tokens`).
- Consumo por tipo y actividad (de `mes_ai_audit`, sin cambios en la base): `GET /mcp/tokens` agrega `today_by_tool` a cada conexión; nuevo `GET /mcp/tokens/:id/activity?days=7&limit=100` (dueño o `users·admin`) con hora, herramienta, ok/error, ms y argumentos.
- Probado con una conexión temporal de límite 3: 3 consultas con «quedan 2/1/0», la cuarta rechazada, `mi_consumo` correcto; cambio de límite propio desde la app (5 rechazado, 20 aceptado). La conexión se borró.

## 2026-12-10 — Conector MCP de solo lectura (IA externa)

- `services/ai/mcp.js`, montado en `/api`: `POST /api/mcp` habla MCP (JSON-RPC 2.0, «Streamable HTTP» sin sesión y con respuestas JSON). Métodos: `initialize`, `ping`, `tools/list`, `tools/call`; notificaciones → 202; `GET`/`DELETE` → 405.
- Herramientas: las 13 de consulta del bot (`tools.js`), con el mismo alcance por usuario. No se exponen `generar_reporte` ni `programar_reporte`. Cada una pide el área que ya le toca en la app (producción → `manufacturing`, paros → `maintenance`/`events`, sensores → `history`/`devices`); `tools/list` solo muestra las permitidas.
- Tres revisiones en cada llamada: empresa con `MCP_FLAG` encendido, rol con el área nueva `ai` ≥ `view`, y token propio vigente (usuario activo y todavía en esa empresa). Si algo cambia, la IA lo nota en la siguiente pregunta.
- Tokens `mes_mcp_…` guardados como SHA-256; vigencia 30/90/365 días o sin vencimiento; máximo 10 activos por usuario; 60 llamadas por minuto por token; cupo de concurrencia del bot (`cupo.js`); resultado recortado a 60 mil caracteres. Cada llamada queda en `mes_ai_audit` (`question = '[MCP] herramienta'`).
- Administración con la sesión de la app: `GET/POST /mcp/tokens`, `DELETE /mcp/tokens/:id` (dueño o quien tiene `users·admin`), `PUT /mcp/settings` (`users·admin`).
- `permissions.js`: área `ai` («Acceso por IA»).
- **SQL: YA APLICADO en Render**: `assets/db/mcp_tokens.sql` (tabla `mes_mcp_tokens` + `ai: view` en las plantillas Master y Administrador) y las 8 vistas de `assets/db/vistas_bot.sql`, que faltaban (sin ellas las herramientas del bot no corrían).
- Probado con el cliente oficial (`@modelcontextprotocol/sdk` 1.32): conexión, lista, 4 consultas reales, herramienta prohibida, token falso, empresa apagada y token revocado.
## 2026-12-09 — Eventos: rangos, tiempo para resolver y etiquetas en el correo

- **SQL: YA APLICADO en Render** (aditivo): columna `mes_event_conditions.threshold_max` (numeric, nula) y la restricción del operador ampliada con `between` y `outside`. Al final de `indices.sql`; `tables.sql` al día.
- Operadores `between` (mínimo ≤ v ≤ máximo) y `outside` (v < mínimo o v > máximo). `POST/PUT /events/rules` validan cada condición (variable, operador, valor, máximo ≥ mínimo, minutos ≥ 0) → 400 con mensaje corto.
- `actions.resolveMinutes`: el evento se resuelve solo tras ese tiempo seguido sin cumplirse (contado desde la última vez que se cumplió, `last_detected_at`). Evita disparar y resolver en ráfaga cuando el valor ronda el límite. 0 = como antes.
- Asunto y mensaje (al dispararse y al resolverse) aceptan `{evento}` `{dispositivo}` `{variable}` `{valor}` `{limite}` `{hora}` (hora de México); en el mensaje los valores van escapados. Textos por omisión más útiles; la notificación muestra el rango («entre 10 y 20»).
- El tiempo «durante al menos» ya era uno solo por evento (el mayor de las condiciones); el formulario ahora lo guarda igual en todas.
## 2026-12-08 — Consumo: tráfico por periodo y empresa a elegir

- `GET /admin/usage/traffic?from&to&tz[&company_id]`: lecturas por día (u hora si son 1–2 días) y planta, totales por dispositivo y sensor. Sin tablas nuevas: cuenta en `mes_sensor_data` con el índice; los días ya cerrados se guardan en memoria por compañía y zona horaria (200 días), «hoy» y la vista por hora 60 s. Primera vez 7 días ≈ 8 s en la planta demo (640 mil lecturas), luego < 0.5 s; tras responder precarga los últimos 31 días.
- `GET /admin/usage` y `/traffic`: la plataforma puede pasar `company_id`; la respuesta trae `companies` y `company_id` solo para ella.
- Mantenimiento: `VACUUM (ANALYZE) mes_sensor_data` (mapa de visibilidad al día: el conteo pasó de 366 mil a 818 visitas a la tabla).

## 2026-12-08 — Índices repetidos de mes_sensor_data quitados

- **SQL: YA APLICADO en Render** (con visto bueno): `DROP INDEX CONCURRENTLY` de `idx_sensor_data_historical`, `idx_sensor_data_sensor_datetime` e `idx_sensor_data_sensor`. Queda `idx_sensor_data_sensor_time (sensor_id, date_time)`. Tabla: 1160 → 777 MB; cada lectura nueva actualiza 2 índices en vez de 5.
- Verificado: último valor (1 ms, recorrido hacia atrás), series, mapas de calor y borrado por sensor usan el índice que quedó; tiempos iguales. `tables.sql`, `indices.sql` y el comentario de `vistas_bot.sql` al día.

## 2026-12-08 — Datos de tablero más rápidos

- Causa: un tablero lanza decenas de consultas pesadas (series, mapas de calor) y el pool tiene 10 conexiones; lo ligero (último valor, KPIs, alertas) esperaba turno varios segundos.
- `sensor_queries.js`: tope de consultas pesadas a la vez (`DATA_HEAVY_MAX`, por omisión 5) para dejar conexiones libres. Series y mapa de calor ya no unen cada lectura con `mes_sensors` (el nombre se pide una vez, en paralelo); el mapa de calor agrupa por una sola clave (hora UTC): 812 → 325 ms con 42 mil lecturas.
- Mismos resultados (13 consultas del catálogo comparadas antes/después: idénticas). Lote completo del catálogo en paralelo: 4.6 s → 2.6 s.
- `ANALYZE mes_sensor_data` (estadísticas; 136 mil cambios desde el último).

## 2026-12-08 — Solicitudes de acceso y dueño de la plataforma

- **SQL: YA APLICADO en Render** (aditivo, al final de `assets/db/indices.sql`): `mes_users.platform_role` y tabla `mes_access_requests` con índices por correo y estado. Usuarios 1 y 2 = `platform_role='owner'`.
- `services/iot/access_requests.js`: `POST /public/access-requests` (honeypot, máx. 5 por 15 min por correo/IP, 409 si el correo ya existe), `POST /public/access-requests/confirm` (pasa a `pending`, correo + push a los dueños), y para la plataforma `GET /admin/access-requests(/count)`, `POST /admin/access-requests/:id/approve|reject`. Aprobar (una transacción, luego invitación): `mode: 'new'` crea compañía, organización y usuario SuperAdmin (`role_id` administrador, `must_reset`); `mode: 'join'` lo da de alta en organizaciones existentes de una sola compañía con el rol elegido (del sistema o de esa compañía, nunca Master; rol de texto Admin/Andon/Viewer, nunca SuperAdmin). `GET /admin/access-requests/targets` lista compañías, organizaciones y roles.
- Plantillas `access_request_confirm`, `access_request_new`, `access_request_rejected` (`platform: true`: no aparecen ni se editan por compañía).
- Endurecido para clientes nuevos: `POST /mqtt/publish` y la notificación libre con token solo para la plataforma; `GET /admin/usage` ya no manda tamaño total de la BD ni tablas a quien no es plataforma (solo `row_bytes`).
- Archivos: `services/iot/access_requests.js`, `email_templates.js`, `usage.js`, `notifications.js`, `services/mqtt/mqtt_routes.js`, `lib/mail_templates.js`, `index.js`.

## 2026-12-08 — Organizaciones: coordenadas en admin; logo para tableros

- `POST/PUT /admin/organizations(/:id)` aceptan `coordinates: { lat, lng } | null` (se guarda como texto «(lng,lat)», igual que Registros; fuera de rango → 400).
- `GET /organizations/:id/dashboard-settings` también trae `brand: { name, code, icon, image }` (encabezado del tablero y del PDF).
- `GET /public/dashboards/:token`: `dashboardData` suma `organization_image` y `organization_icon`.
- Sin cambios de esquema (`icon`, `image`, `coordinates` ya existían). Archivos: `services/iot/org_admin.js`, `organization_dashboard_settings.js`, `dashboard_share.js`.

## 2026-12-07 — Sesiones: 30 días sin uso por defecto

- `SESSION_IDLE_HOURS` por defecto 720 (30 días); `SESSION_MAX_AGE` por defecto 365d.
- `GET /users/:id/sessions` también trae `idleHours`.

## 2026-12-07 — Sesión vence por inactividad (48 h)

- Con `sid`, el token dura `SESSION_MAX_AGE` (90d por defecto) y la sesión se cierra tras `SESSION_IDLE_HOURS` (48 por defecto) sin uso; cada petición la renueva (`last_seen`, `expires_at`).
- Al detectar una sesión inactiva se marca `revoked_reason = inactiva` y responde 401.
- `JWT_EXPIRES_IN` solo aplica a tokens sin `sid`.
- `POST /users/:id/sessions/revoke` acepta `{ device_key }` (todas las sesiones de un equipo, nunca la de quien pide).
- `GET /users` (Master): cada equipo trae `key`, `sessions` y `mine`; `sessions_open` cuenta solo las activas.

## 2026-12-07 — Dato crudo con tope

- `getSeries` sin agrupar devuelve como máximo 50 000 lecturas por sensor (las más recientes), aunque no se mande `limit`.

## 2026-12-07 — Sesiones: lista y cerrar sesión

- Tabla `mes_user_sessions`; `/login` crea una sesión y el token lleva `sid` (= `jti`).
- `authenticateToken` rechaza (401) tokens de una sesión cerrada; consulta la BD con caché de 30 s y anota la última actividad cada 2 min.
- Rutas: `/session/list`, `/session/revoke`, `/session/logout`; Master: `/users/:id/sessions` y `/users/:id/sessions/revoke`.
- `/auth/reset-password` acepta `logoutAll` (por defecto sí): cierra todas las sesiones del usuario.
- `GET /users` (Master) agrega `sessions_open`.
- `/session/device` sin `login` ya no crea equipos: el navegador de pruebas había creado 26 al abrir la app.

## 2026-12-07 — Respaldos de tablero al guardar

- `POST /api/dashboardsGroup/:id/backups`: respalda el tablero (reason `edit`); no duplica si nada cambió.
- Restaurar respalda antes el estado actual (`before-restore`) para poder deshacer.
- Antes solo existía el respaldo de la migración, por eso restaurar no tomaba el último guardado.

## 2026-12-07 — Usuarios: actividad, equipos y tema (solo Master)

- **SQL: YA APLICADO en Render** (aditivo). En `mes_users`: `created_at`, `last_login_at`, `last_seen_at`, `login_count`, `password_changed_at`. En `mes_companies`: `default_preferences JSONB`. Tabla nueva `mes_user_devices`.
- `/login` guarda el último ingreso y suma uno al conteo. `/session/me` marca la última actividad (como mucho una escritura cada 2 min).
- La contraseña nueva guarda `password_changed_at`, por enlace o porque el usuario la cambia él mismo. El alta guarda `created_at`.
- `POST /session/device`: la app reporta el equipo (web o celular, modelo, sistema, versión de la app, navegador). Un registro por usuario y equipo.
- `GET /users`: si quien pide es **Master** (`isMaster`), agrega a cada usuario:
  - La actividad: `last_login_at`, `last_seen_at`, `login_count`, `password_changed_at`, `created_at`.
  - El tema (`preferences`) y los equipos (`devices`, `push_devices`).
  - En la respuesta: `master: true` y `themeDefault`.
- Rutas solo Master (403 a los demás):
  - `PUT /users/:id/preferences`: tema de un usuario.
  - `GET|PUT /users/theme/default`: tema por defecto de la compañía; `applyAll` lo aplica también a todos.
  - El tema que pone un Master lleva `assigned` y la app lo aplica en su siguiente consulta de sesión.
- `sessionItems`: un usuario sin tema propio recibe el de su compañía.
- Corrección previa: al reasignar un token de notificaciones a otro usuario, el `UPDATE` asignaba `user_id` dos veces y fallaba. Ahora guarda el `model`. `services/iot/notifications.js`.

## 2026-12-07 — Vista previa de tableros

- `GET /dashboardsGroup/previews?ids=30,32` (sesión): por tablero visible devuelve solo el acomodo de la vista principal (tipo, x, y, w, h, tamaño de columna, color de fondo del widget), el estilo del tablero (`pageBg`, `bg`, `radius`, `textColor`…), el total de widgets y de secciones. Sin datos de sensores; máx. 100 tableros y 60 widgets por tablero. Filtra por organizaciones del usuario y `visibleGroups` (permiso y alcance). `services/iot/dashboardGroups.js`.
- Lo usa la página «Tableros» del frontend para dibujar un esquema de cada tablero en su tarjeta.
- Sin DDL.

## 2026-12-07 — Proveedor Claude (Anthropic) y reorganizar tablero con IA

- **Proveedor `anthropic`**: `services/ai/llm.anthropic.js` usa el SDK oficial (`@anthropic-ai/sdk`, dependencia nueva) y traduce mensajes y tools del formato interno. `llm.client.js` lo despacha por `provider`; `credentials.js` acepta llaves `sk-ant-…`. `agent.js`, `tablero.js` y `comentario.js` pasan `provider`. Sin `temperature`; `max_tokens` mínimo 16000; respaldo del servidor (`fallbacks`) en los modelos que lo admiten. Una negativa del modelo (`stop_reason: refusal`) se trata como respuesta rara.
- **`POST /api/ai/dashboard-restructure`** (`tablero.js` → `proponerReestructura`): propone orden y tamaños para un tablero existente. No escribe nada. El modelo solo recibe `{id, tipo, nombre, w, h}`; no puede borrar ni inventar widgets (lo omitido vuelve al final, ids ajenos se descartan) y solo agrega `separator`/`banner`/`text` (máx. 20).
- Sin cambios de BD. **Render**: el build debe instalar la dependencia nueva (`npm ci`/`npm install`).
- No se probó contra la API real de ningún proveedor (solo validación con respuestas simuladas).

## 2026-12-07 — Tablas del asistente aplicadas

- **SQL: YA APLICADO en Render** (aditivo): `mes_ai_credentials`, `mes_ai_audit`, `mes_ai_report_schedules`. Detalle en `bitacora-bd.md`.

## 2026-12-07 — Tableros a partir de una descripción (asistente)

- `POST /ai/dashboard-draft` (`services/ai/tablero.js`, `router.js`): el modelo propone un **borrador** de tablero en JSON; el servidor lo valida y lo devuelve. No escribe nada: el tablero se crea después con `POST /dashboardsGroup` + `/import`.
- Pide permiso `dashboards·edit`, asistente encendido y llave de la compañía. La organización se comprueba contra el alcance del token. Usa el mismo cupo y la misma bitácora (`mes_ai_audit`) que el chat.
- Al modelo solo le llegan nombres de máquinas y sensores de esa organización. Tipos permitidos por lista blanca (sin control, SCADA, mapa ni imagen); sensores y máquinas fuera de la lista se descartan; parámetros validados contra el catálogo; textos sin `<` `>`; enlaces solo `http(s)`.
- `POST /dashboardsGroup`: ahora rechaza (403) una organización que no sea del usuario. Antes aceptaba cualquier id.
- Probado con un modelo simulado: en esta base el asistente no está instalado (falta `mes_ai_credentials`, `AGENT_ENABLED` y `AI_CRED_MASTER_KEY`). Ver `pendientes.md`.

## 2026-12-07 — Tableros existentes al formato nuevo (solo datos)

- Los 14 tableros pasaron a `version = 2`, sin borde en los widgets, con acomodo compacto y, donde ayudaba, banner y separadores. Respaldo por tablero en `mes_dashboard_backups` (ids 3–16). Detalle y cómo revertir en `docs/bitacora-bd.md`. Sin cambios de código ni de esquema.

## 2026-12-07 — Sesión vigente sin volver a entrar

- `GET /session/me` (sesión): devuelve lo mismo que `items` de `/login` (compañía, organizaciones, ajustes, rol, permisos, tableros, preferencias) leído en ese momento de la BD. Usuario borrado o desactivado → 401.
- `/login` y `/session/me` comparten `sessionItems()` en `services/iot/auth.js`. Sin cambios de BD.

## 2026-12-07 — Identificador público de tablero

- **SQL: YA APLICADO en Render** (aditivo): `mes_dashboards_group.public_id TEXT NOT NULL DEFAULT ('t' || substr(md5(gen_random_uuid()::text), 1, 9))` + índice único `ux_dashboards_group_public_id`. Los 14 tableros existentes recibieron el suyo; los nuevos lo toman del valor por defecto. En `assets/db/indices.sql`.
- `GET /dashboardsGroup/resolve?keys=…` (sesión): convierte id numérico ↔ `public_id`, solo de tableros que el usuario puede ver.
- `GET /dashboardsGroup/byOrganizations` y `GET /dashboards/group/:groupId` devuelven `public_id`.
- Las rutas siguen recibiendo el id numérico; el `public_id` es para la dirección que ve el usuario (`/dashboard/t3140989a1`).

## 2026-12-06 — Eventos: notificación en la app (push)

- Los eventos ya mandaban correo (`actions.sendEmail`); ahora también push con `actions.sendPush`: al dispararse (`⚠️ <regla>` con máquina · sensor, valor y condición), en cada repetición y al resolverse (`✅ Resuelto: <regla>`).
- Destinatarios: los mismos del correo de alertas (usuarios de la organización con el área «Eventos») que tengan teléfono registrado. La notificación abre `/events`.
- `iot/notifications.js`: `sendPushToOrg(organization, { title, body, data, tag, channelId })`; `sendNotification` (alertas de paro) la usa y se comporta igual.
- Las 3 reglas existentes quedaron con `sendPush: true` (ver bitácora).

## 2026-12-06 — `/customNotification` arreglado y protegido

- Antes no pedía sesión y siempre respondía 500 (usaba `failure_id`, que no existe).
- Ahora requiere sesión. Sin `token` manda la prueba a los teléfonos registrados del propio usuario; con `token` solo un Super Administrador. Título ≤ 100 y cuerpo ≤ 300 caracteres. Respuesta con `errorsExistFlag`, `sent` y `failed`.

## 2026-12-06 — Dependencias: sin avisos de paquetes obsoletos

- `firebase-admin` 13 → 14.5.1. `iot/notifications.js` usa la API modular (`firebase-admin/app`, `firebase-admin/messaging`); la v14 quitó `admin.credential` y `admin.messaging()`.
- `package.json`: `overrides` (npm) y `resolutions` (yarn, el que usa Render) para lo que arrastra `exceljs` 4.4.0: `uuid` 11, `unzipper` 0.12 (sin `fstream`/`rimraf`), `fast-csv` 5 (sin `lodash.isequal`) y `glob` 15 (sin `inflight`). `archiver` se queda en 5: con la 7 falla el escritor por flujo de exceljs.
- `vendor/node-domexception`: sustituto local de una línea (`globalThis.DOMException`) para el paquete obsoleto que pide `node-fetch`.
- Probado: xlsx en memoria y por flujo, lectura por flujo, csv; envío de prueba a FCM (`dryRun`) autenticó bien; `yarn install` y `npm install` sin avisos de paquetes.

## 2026-12-06 — Broker MQTT: sin puerto TCP en Render y errores resumidos

- En Render ya no se abre el 1883 (escuchar en loopback no bastó: el error seguía). `MQTT_BROKER_HOST` lo abre.
- `connectionError`/`clientError` muestran vía (tcp/ws) y origen; los repetidos se resumen una vez por minuto.

## 2026-12-05 — Broker MQTT: TCP solo interno en Render

- `iot/mqtt_broker.js`: con la variable `RENDER` el puerto 1883 escucha en `127.0.0.1`. El sondeo de puertos de Render le mandaba HTTP cada segundo y llenaba el log de `connectionError … puback`.
- `MQTT_BROKER_HOST` fuerza otra interfaz. En local no cambia nada; `/mqtt` (WebSocket) sigue igual.

## 2026-12-05 — Consumo de datos, control «Entrada de valor» y simuladores ESP32

- `GET /admin/usage` (`services/iot/usage.js`, solo SuperAdmin, solo lectura): peso estimado de lo guardado por planta, dispositivo, sensor, tablero y usuario. El conteo por sensor tarda ~15–20 s; se guarda 30 min en memoria por compañía (`?refresh=1` recalcula, máx. una vez por minuto).
- `control.js`: tipo de widget `input` — acepta cualquier número finito (|v| ≤ 1e12) dentro de `min`/`max` si el widget los define.
- `examples/esp32/`: `simulador_http` y `simulador_mqtt` (datos simulados y contadores de tráfico) + README. Sin tokens reales.
- Sin cambios de esquema.

## 2026-12-05 — Contraseña inicial y cambio obligatorio por correo
- **SQL: YA APLICADO en Render**: `mes_users.must_reset` (ver bitácora). Los 17 usuarios existentes (todos menos el 1) quedaron marcados.
- Alta de usuario: nace con la contraseña inicial (`DEFAULT_USER_PASSWORD`, omisión `space123`) y `must_reset`; ya no se manda invitación al crearlo.
- Login con `must_reset`: no entrega sesión; manda el enlace de restablecer y responde 403 `PASSWORD_RESET_REQUIRED`. La contraseña inicial no sirve para entrar ni se acepta como contraseña nueva.
- `POST /users/:id/reset-password`: manda el enlace, marca `must_reset` y cierra sus sesiones. `PUT /users/:id` ya no cambia la contraseña de otro usuario.
- `GET /users`: `must_reset` por usuario y `defaultPassword` solo para SuperAdmin.
- Probado con un usuario de prueba y el correo apagado (alta, 403 al entrar, cambio por enlace, entrada normal, PUT sin efecto).

## 2026-12-05 — Ingesta de sensores: cuerpos, respuesta única e índices
- **SQL: YA APLICADO en Render** (aditivo): únicos `uq_machines_token` y `uq_sensors_machine_var` (ver bitácora).
- `handlers/sensor_data_handler.js` reescrito: lote compacto `values: {var: valor}` además de `items`; `ts` opcional (ISO o epoch, −30 días…+5 min) por lectura o en la raíz; valores numéricos en texto y booleanos; tope de 200 lecturas; cada lectura se guarda por separado; el relleno de histórico (>2 min) no dispara tiempo real ni reglas.
- **Respuesta única** en `POST /sensorData` y `POST /sensorsData`: `{errorsExistFlag, message, accepted, rejected, server_time, items:[{sensor_var, status, code, value, time, message}]}`. Solo agrega campos: el firmware anterior sigue funcionando. Lote sin nada válido → 422.
- Token también por cabecera `X-Device-Token` o `Authorization: Bearer`.
- MQTT (`sensores/batch/<id>`, `sensores/<var>/data`): aceptan `values` y `ts`.
- `docs/api.md`: sección «Ingesta desde dispositivos» con ejemplo por defecto en ESP32.
- Probado contra la BD con la máquina 144 (datos de prueba borrados).

## 2026-12-05 — Varios enlaces por tablero (hasta 5)
- **SQL: YA APLICADO en Render**: `mes_dashboard_shares` gana `name`, pierde el único por tablero y tiene índice por tablero (ver bitácora).
- `dashboard_share.js`: las rutas de administración pasan a `GET/POST /dashboardsGroup/:id/shares` y `PUT/DELETE /dashboardsGroup/:id/shares/:token` (reemplazan a `/share`, que duró un commit). Tope de 5 revisado en el mismo INSERT. Las rutas públicas no cambian.

## 2026-12-05 — Tableros compartidos por enlace (solo lectura)
- **SQL: YA APLICADO en Render** (aditivo): tabla `mes_dashboard_shares` (ver `docs/bitacora-bd.md`).
- `services/iot/dashboard_share.js`: `GET/PUT/DELETE /dashboardsGroup/:id/share` (con sesión) y, sin sesión, `GET /public/dashboards/:token` y `POST /public/dashboards/:token/data`. El token es un uuid; los datos públicos se limitan a los sensores que usan los widgets de ese tablero. Caché de 20 s por token.
- `dashboard_data.js`: la lógica del lote pasa a `runBatch(requests, filterAccessible)` (misma respuesta de siempre).

## 2026-12-05 — Planta de demostración más completa (simulador y sembrado)
- `scripts/simulador-planta.js`: tres equipos nuevos — **llenadora** (tanque de mezcla, agitador, dosificación, válvula, banda, botellas), **caldera** (quemador, presión y temperatura de vapor, nivel, alimentación, gas, chimenea) y **chiller** (agua helada, retorno, recirculación, torre). `SIM_ONLY=llenadora,caldera` limita los tipos que manda. Exporta `MODELS` para reutilizarlos.
- `scripts/sembrar-planta-demo.js <organization_id> [--dias 21] [--paros 30]` (nuevo): crea los dispositivos y sensores que falten, rellena histórico simulado (una lectura cada 5 min, solo antes de la primera lectura de cada sensor) y agrega paros de andón pasados ya cerrados. Solo agrega; se puede repetir sin duplicar.
- **Sin SQL de esquema en Render.** Los datos ya se sembraron en la organización 15 (ver `bitacora-bd.md`).

## 2026-12-05 — Correos con plantilla, avisos por rol y contraseñas por enlace
- **SQL: YA APLICADO en Render** (aditivo): tablas `mes_email_templates` y `mes_password_resets` + índice. Al final de `assets/db/indices.sql`.
- **Hay que configurar** (ver [correos-y-acceso.md](correos-y-acceso.md)): `SMTP_PORT` (hoy `87`, debe ser `465` o `587`), `APP_URL`; opcionales `MAIL_BRAND`, `MAIL_FROM`, `MAIL_TZ`.
- `lib/mail_templates.js` (+ pruebas): una maqueta HTML adaptable y seis redacciones (`alert_new`, `alert_repaired`, `event_fired`, `event_recovered`, `password_reset`, `user_invite`) con variables `{{así}}`.
- `services/email/mailer.js`: `sendTemplate` (redacción de la compañía si la cambió; un correo por destinatario; nunca lanza), `alertRecipients` (usuarios activos de la organización con el área **Eventos**) y `sendAlertEmail`.
- `services/iot/email_templates.js`: `GET/PUT/DELETE /email-templates[/:key]` y `POST /email-templates/:key/preview`.
- `services/iot/password_reset.js`: `POST /auth/forgot-password`, `GET /auth/reset-password/:token`, `POST /auth/reset-password`. Token de un solo uso; en la BD solo su hash.
- `users.js`: `POST /users` sin contraseña = invitación por correo (si hay SMTP); `POST /users/:id/invite` reenvía el enlace.
- `alerts.js`: el correo de **paro nuevo** se activa (estaba comentado) y el de resuelto usa la plantilla nueva; ya no frenan la respuesta. Siguen dependiendo de `EMAIL_FLAG`.
- `notifications.js`: la notificación al móvil va solo a quienes tienen el área Eventos (antes a toda la organización).
- No se tocó `services/email/email.js` ni el motor de eventos.

## 2026-12-05 — KPIs de paros (`GET /kpis/summary`)
- **SQL: no hace falta nada en Render** (solo lectura de `mes_alerts`, `mes_failures` y `mes_machines`).
- `lib/kpis.js` (`computeKpis`, puro, con pruebas en `lib/kpis.test.js`: `node lib/kpis.test.js`). Definiciones: paro programado = fallas de tipo «Paro programado»; disponibilidad = tiempo operando / tiempo planeado; paros = no programados que empezaron en el periodo; MTTR = paro no programado / paros; MTBF = tiempo operando / paros; MTTA = promedio de (atención − inicio). Un paro abierto llega hasta «ahora». Rendimiento, calidad y OEE van en `null` (no hay conteo de piezas).
- `services/iot/kpis.js`: `GET /kpis/summary?organization=&start=&end=[&machines=][&tz=][&bucket=]` (sesión; el usuario debe tener la organización; máximo 400 días).
- `PUT /failures/:id`: la comprobación de nombre repetido ya no cuenta a la propia falla (antes no dejaba cambiar solo el tipo o el área).

## 2026-12-05 — Organizaciones: icono, imagen y edición
- **SQL: no hace falta nada en Render** (las columnas `mes_organizations.icon` / `image` ya estaban aplicadas).
- `GET /admin/organizations` agrega `Icon`, `Image` y `Coordinates`.
- `PUT /admin/organizations/:id` (SuperAdmin, nuevo): `name`, `location`, `work_method`, `icon`, `image`; solo cambia lo que llega.
- `POST /admin/organizations` acepta `icon` / `image`.
- Imagen: data URL png/jpeg/webp de hasta 200 000 caracteres (la app la reduce a 256 px); icono: nombre de ionicon.

## 2026-12-04 — Histórico con varios sensores: estadísticas y Excel
- **SQL: no hace falta nada en Render** (solo lecturas).
- Nuevo `services/iot/history_report.js` (montado en `index.js` antes de `exportEndpoints`):
  - `GET /sensorsData/stats?sensors=&start=&end=` — por sensor: registros, mín, máx, promedio, desviación, primer/último valor y fecha. Exactas (no dependen de los puntos que pinta la gráfica).
  - `GET /sensorsData/exportMulti?sensors=&start=&end=[&period=&aggregation=][&tz=]` — Excel con hojas «Resumen» y «Datos» (con `period`: una fila por lapso y una columna por sensor; sin él: una fila por lectura, tope 200 000).
  - Ambos con token y permiso `history:view`; máximo 24 sensores.

## 2026-12-04 — Tiempo real de cambios, WebSocket con latido, apariencia de dispositivos y color de sensores

- **SQL: YA APLICADO en Render** (aditivo, al final de `assets/db/indices.sql`): `mes_machines.icon/image/latitude/longitude`, `mes_sensors.color`, `mes_organizations.icon/image`.
- **Avisos de cambios** (`middleware/changeNotifier.js`, montado una vez en `index.js`): al terminar bien un POST/PUT/PATCH/DELETE de tableros, dispositivos/sensores, usuarios/roles, organizaciones o fallas se manda por WebSocket `{ typews:'change', area, scope, action, origin }` a los clientes suscritos con `{ typews:'changes', company_id, client_id }`. No lleva datos. Cabeceras opcionales del frontend: `X-Client-Id` (no se le avisa a quien hizo el cambio), `X-Change-Company`, `X-Change-Scope` (tablero abierto). No avisan: `/dashboards/data`, `/dashboards/dateRange`, `/sensors/formula/*`.
- **WebSocket** (`services/websocket/websocket.js`): latido del servidor cada 30 s (cierra sockets muertos), responde `pong` al `{ typews:'ping' }` del navegador, y los cortes normales (`ECONNRESET`…) ya no ensucian la consola. Nuevo `notifyChange(area, payload)`.
- `machines.js`: los listados devuelven `machine_icon`, `machine_image`, `latitude`, `longitude` y `sensor_color`; `POST /machines` y `PUT /machines/:id` los guardan (imagen: data URL png/jpeg/webp ≤ 200 000 caracteres; ubicación validada; `undefined` = no tocar, `null` = borrar). `sensors.js`: `color` en POST/PUT.

## 2026-12-04 — Consola limpia y conexión a la BD más estable

- **No requiere SQL en Render.**
- `database/pool.js`: keep-alive, conexiones ociosas se sueltan a los 10 s, `pool.on('error')` y **un reintento para lecturas** (`SELECT`/`WITH`) cuando la conexión se cortó («Connection terminated unexpectedly»). Las escrituras no se reintentan.
- SMTP (`services/email/email.js`): tiempos de espera de 10–20 s y un solo aviso corto si no conecta (antes imprimía la pila completa). Ojo: en `.env` local `SMTP_PORT=87` no es un puerto SMTP (587 o 465); no se cambió.
- Cliente MQTT (`services/mqtt/mqtt_client.js`): avisa solo al perder y al recuperar la conexión (antes repetía «Error / Desconectado / Reintentando» cada 5 s).
- Se quitaron `console.log` de depuración (`tokenService` imprimía el id de usuario al cerrar sesión; `sensors.js` el cuerpo de la petición; `shifts.js`).

## AAAA-MM-DD — título` · qué cambió · por qué · archivos clave · ¿requiere SQL en Render?


## 2026-12-04 — Tema general por usuario

- **SQL: YA APLICADO en Render** (aditivo): `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS preferences JSONB`. Al final de `assets/db/indices.sql`.
- `PUT /preferences` (sesión): guarda `{ theme, mode: light|dark, dashboards: own|theme }` del usuario (solo claves y valores conocidos). `/login` devuelve `Preferences` (tolerante si falta la columna).
- `services/iot/auth.js`.

## 2026-12-04 — Rol Master y plantillas editables

- **SQL: YA APLICADO en Render** (datos): plantilla `master` (role_id 19, todas las áreas en admin) y asignada al usuario 1. Ver `docs/bitacora-bd.md`.
- `permissions.js`: plantilla `master` e `isMaster(access)`. `/login` y `/permissions/me` devuelven `RoleKey`.
- `PUT /roles/:id`: un Master edita las plantillas (valen para todas las compañías, sin alcance); la de Master no se edita. Los cambios se aplican a sus usuarios en ≤ 30 s (caché) y el frontend los toma al navegar.
- Solo un Master asigna el rol Master; a un usuario Master solo lo edita, desactiva o borra otro Master.
- `apply-roles.js` y `migrate-user-roles.js` ya no pisan plantillas existentes (ediciones del Master); `--reset` las regresa a las del código.

## 2026-12-04 — Permisos propios por usuario (rol + ajustes)

- **SQL: YA APLICADO en Render** (aditivo): `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS permissions JSONB`. Al final de `assets/db/indices.sql`.
- `mes_users.permissions` = ajustes sobre el rol, p. ej. Integrador + `{ "dashboards": "edit" }`. NULL = solo el rol. Pueden subir o bajar un área.
- `accessForUser`: permisos = rol (o rol viejo) con los ajustes encima; devuelve también `custom`. Login y `/permissions/me` ya traen los finales.
- `GET /users` agrega `custom_permissions`; `POST/PUT /users` aceptan `permissions` (solo si viene). Cada ajuste ≤ el nivel de quien edita; nadie se ajusta a sí mismo.

## 2026-12-04 — Roles y permisos por área, fase 4 (usuarios, histórico, alertas y migración)

- **SQL: no hay DDL.** Migración de datos **APLICADA en Render** (2026-12-04, 18 usuarios; ver bitácora): `node scripts/db/migrate-user-roles.js` (prueba en seco) y `--apply` (actualiza plantillas y asigna `role_id` a quien no tiene). SuperAdmin/Admin → Administrador, Viewer → Visualizador, Andon → Andon; AccessManager se queda con el rol viejo. `mes_users.role` se conserva como rol base.
- **Seguridad**: `DELETE /sensorData/:id` no pedía sesión; ahora pide sesión e Histórico: Administrar.
- Usuarios: `GET /users` = Usuarios: Ver; crear, editar, activar y cerrar sesiones = Editar; borrar = Administrar. Nadie edita, desactiva ni borra a alguien con más permisos, ni da un rol base mayor que el suyo. Reglas de SuperAdmin sin cambio.
- Alertas: atender, finalizar y ligar falla = Eventos: Editar; borrar = Administrar. Fallas: crear, editar y borrar = Mantenimiento: Editar.
- Plantilla Andon = lo que el rol Andon ya hacía (dispositivos: editar, histórico: administrar, eventos y mantenimiento: editar); `LEGACY_MATRIX` de Andon: histórico administrar (hoy borra datos).

## 2026-12-04 — Roles y permisos por área, fase 3 (roles por compañía)

- **Sin SQL** (usa `mes_roles`, `mes_users.role_id` y `mes_users.dashboards` de la fase 1).
- `services/iot/roles.js` (montado dentro de `users.js`): `GET /roles` (Usuarios: Ver) = plantillas + roles de mi compañía con número de usuarios; `POST/PUT/DELETE /roles` (Usuarios: Administrar). Las plantillas no se editan ni borran; un rol con usuarios no se borra (409).
- Nadie da más de lo que tiene: cada área ≤ la del editor; si el editor tiene tableros limitados, el rol (o usuario) solo lleva tableros de su lista y no «todos». Los tableros de otra compañía se descartan.
- `GET /users` agrega `role_id`, `role_name` y `dashboards`. `POST/PUT /users` aceptan `role_id` (null = rol viejo) y `dashboards` (null = los del rol) solo si vienen; nadie cambia su propio rol ni sus tableros.
- Al editar un rol se limpia la caché de permisos; al editar un usuario, la suya.

## 2026-12-04 — Roles y permisos por área, fase 2 (rutas)

- **Sin SQL.**
- `middleware/permissions.js`: `requirePermission(area, nivel)` (403 «No tienes permiso para esta acción») y `requireDashboardScope(param)` (403 «Sin acceso a este tablero»), después de `authenticateToken`. Caché de 30 s por usuario.
- Tableros: ver = `dashboards:view` (+ alcance); crear/editar widgets, tableros, secciones, distribución y estilo = `edit`; borrar tablero, migrar/restaurar y estilo de la organización = `admin`. `byOrganizations` y `company/:id` devuelven solo los tableros del alcance (vacío sin `dashboards:view`).
- Máquinas y sensores: crear/editar = `devices:edit`; borrar = `devices:admin`.
- `/control/command`: con rol nuevo, Control en Editar opera siempre y en Ver solo con «Permitir a operadores»; sin rol nuevo, igual que antes.
- Matriz del rol viejo (`LEGACY_MATRIX`) igual al menú de hoy: Viewer = tableros y control (ver); Andon = dispositivos, histórico, eventos y mantenimiento (editar); AccessManager = Viewer + usuarios (ver). Admin/SuperAdmin todo.
- Probado en local con tokens de prueba: Andon recibe 403 en tableros, Viewer 403 al borrar tablero o máquina, SuperAdmin pasa.

## 2026-12-04 — Roles y permisos por área, fase 1

- **SQL: YA APLICADO en Render** (aditivo; `node scripts/db/apply-roles.js`, idempotente): tabla `mes_roles` (matriz `permissions` JSONB, alcance `dashboards INTEGER[]`, `company_id` NULL = plantilla) y columnas `mes_users.role_id` y `mes_users.dashboards`. Bloque en `assets/db/indices.sql`.
- **Plantillas del sistema** (ids 1–6): Administrador, Administrador de tableros, Operador, Visualizador, Andon, Integrador. Áreas: `dashboards, control, devices, history, events, maintenance, manufacturing, users, api`; niveles `none < view < edit < admin`.
- `services/iot/permissions.js`: `accessForUser` (rol nuevo si hay `role_id`; si no, el rol viejo con su plantilla equivalente), alcance = intersección rol ∩ usuario, `can()`. Tolera que la tabla o columnas no existan.
- **`POST /login`** agrega `RoleId`, `RoleName`, `Permissions` y `Dashboards` (null = todos). Si algo falla al calcularlos, el login sigue igual que antes.
- **`GET /permissions/me`** (con sesión): los mismos datos para refrescar sin volver a entrar.
- Nada cambia de acceso todavía: nadie tiene `role_id` y ninguna ruta usa la matriz (fase 2).

## 2026-12-04 — MQTT sobre WebSocket (`/mqtt`)

- El broker propio (Aedes) también atiende en `wss://<host>/mqtt`, sobre el mismo puerto HTTP: en Render el TCP 1883 no es accesible desde fuera, así que los dispositivos no podían conectarse directo. Mismo token, topics y reglas que por TCP (`sensores/<var>/data`, `sensores/batch/<id>`, `comandos/<machine_id>/#`).
- `websocket.js`: un solo manejador de `upgrade`; `/mqtt` va al broker (`handleWsUpgrade`) y cualquier otra ruta al WebSocket de sensores/alertas como antes.
- `MQTT_WS_ENABLED=false` lo apaga. Mensajes de hasta 256 KB.
- Probado en local con mqtt.js por WebSocket: token inválido rechazado, dato guardado y avisado en vivo, comando recibido, comandos de otra máquina no llegan.
- Sin SQL.

## 2026-12-04 — Icono del tablero

- `settings.icon` en `/dashboardsGroup/:id/settings`: nombre tipo ionicon (`pulse-outline`; `sanitizeIcon`, máx. 40). Un PUT **sin** la clave `icon` conserva el guardado (Configuración del tablero no la manda); `icon: ''` lo quita.
- `GET /dashboardsGroup/byOrganizations` devuelve `icon` (`settings->>'icon'`) para el menú.
- Sin cambios de esquema (usa la columna `settings`). Datos: tablero 32 "Catálogo de widgets" (ver bitácora).

## 2026-12-04 — Estilo de tablero: fondo con manchas difuminadas

- `style_sanitizer.js`: nuevas propiedades solo de tablero `pagePattern` (`none` | `blobs`), `pageAccent` y `pageAccent2` (colores). Las usan las plantillas Aurora, Atardecer, Océano y Bosque del frontend.
- Aditivo: el frontend anterior las ignora. Misma lista que `mes/src/app/widgets/widget-style.ts`. Sin SQL.

## 2026-12-03 — Tableros: tema automático (claro/oscuro)

- `appearance.theme` acepta `auto` (organización y tablero): el tablero sigue el modo claro/oscuro de la app.
- `PUT /dashboardsGroup/:id/settings` acepta `styleDark`: mismas propiedades que `style`, para cuando la app está en modo oscuro (vacío = usa `style`). Los errores se reportan con prefijo `styleDark:`.
- Aditivo: el frontend anterior ignora `styleDark` y trata `auto` como claro.
- `services/iot/organization_dashboard_settings.js` (`sanitizeSettings`), `services/iot/dashboard_group_settings.js` (`sanitizeGroupSettings`). Sin SQL (va dentro del JSONB `settings`).

## 2026-12-03 — Render: Node 24 (`.node-version`)

- El deploy de `main` (3dec2cf) falló al instalar: Render corre `yarn` sin `yarn.lock`, así que baja siempre lo más nuevo, y `@firebase/database-compat 2.1.8` (vía `firebase-admin`) ahora exige Node ≥ 24.12 (Render usaba 22.23).
- `.node-version` = `24`: Render toma la última 24.x. Local ya corre en Node 24.
- No lo causó ningún cambio de código ni de `package.json`. Sin SQL.
- Segundo intento: `package.json` tenía `engines.node: "22.x"` (fijado para el asistente, que necesita al menos Node 22) y yarn rechazaba Node 24. Se cambió a `">=22"`: mantiene el mínimo y acepta 24.

## 2026-12-03 — App Android: simulador de planta

- `tools/simulador-android/`: app nativa sencilla (Kotlin, sin Compose) que hace lo mismo que `scripts/simulador-planta.js` desde el teléfono. Se abre en Android Studio.
- Varios dispositivos (token) con varias variables. Cada variable tiene su modo: aleatorio, onda, fijo, encendido/apagado o contador. El intervalo va por dispositivo, y opcionalmente uno propio por variable.
- Envía en segundo plano (servicio con notificación fija) y vuelve a arrancar tras reiniciar el teléfono. La configuración se guarda en el teléfono, con *Restaurar predefinido* por dispositivo y *Restaurar todo*.
- Muestra lo que manda: registro de envíos, JSON del último envío (token oculto) y el valor actual de cada variable.
- Predefinidos de *Planta Demo*: `assets/planta.example.json`. Los tokens van en `assets/planta.json`, que está en `.gitignore`.
- Probada en emulador (Android 9) contra Render: envía con la app cerrada y la pantalla apagada.
- Sin cambios de backend ni SQL.

## 2026-12-03 — Tamaño de widgets del tablero

- `services/iot/dashboard_group_settings.js`: `sanitizeView` acepta `zoom` (50–150, redondeado a 5; 100 no se guarda). Lo usa el control *Tamaño* del modo Organizar.
- Sin SQL: se guarda dentro de `mes_dashboards_group.settings`.

## 2026-12-03 — Simulador de planta

- `scripts/simulador-planta.js`: manda lecturas cada 10 s a `POST /api/sensorsData`, como lo haría un ESP32. Es Node 18+ sin dependencias, así que corre en PC o en Android con Termux.
- Simula dos equipos:
  - Envasadora: motor, velocidad, piezas, temperatura de sellado, vibración, potencia y paros con alarma.
  - Servicios: compresor con histéresis 6.0–7.5 bar, tanque de agua con bomba (20–90 %), flujo, temperatura y humedad ambiente.
- Configuración en `scripts/simulador.local.json` (ignorado por git; contiene los tokens) o con `SIM_URL`, `SIM_INTERVAL`, `SIM_ENVASADORA_TOKEN` y `SIM_SERVICIOS_TOKEN`. `--once` manda una sola lectura.
- Datos de prueba creados en la BD (organización 15 "Planta Demo", tablero 30): ver [bitácora](bitacora-bd.md). No requiere SQL.

## 2026-12-03 — Último valor de sensores mucho más rápido

- `sensor_queries.getLatest` (lote `POST dashboards/data`, kind `latest`) y `GET sensorsLatest`: la consulta `DISTINCT ON` recorría **todo el historial** de cada sensor; ahora `LATERAL … LIMIT 1` lee solo la última fila con `idx_sensor_data_sensor_time`.
- Medido: lote de 2 sensores **4.6–6.2 s → ~0.19 s**; `sensorsLatest` **2.2 s → 0.1 s**. Respuesta idéntica (comparada campo por campo).
- Afecta a On/Off, Métrica, Indicador, tablas de sensores y todo widget que pide el último valor. No requiere SQL (el índice ya existe).

## 2026-12-03 — Widgets de control (comandos a equipos por MQTT)

- Nuevo `services/iot/control.js`: `POST /control/command { widget_id, value }` y `GET /control/commands?widget_id=&limit=`.
  - Valida el widget (switch/button/slider), que el usuario sea de la organización de la máquina y el valor permitido (encendido/apagado, valor del botón, rango y paso del deslizador).
  - Permisos: Admin/SuperAdmin siempre; Visualizador/Andon solo si el widget tiene `operators = 'Y'`.
  - Límite: 1 comando cada 700 ms por usuario y sensor (429). Sin broker disponible: 503.
  - Publica en `comandos/<machine_id>/<var>` (broker propio y externo si está conectado) y guarda cada comando en `mes_control_commands`.
- `iot/mqtt_broker.js`: cada equipo solo se suscribe a `comandos/<su machine_id>/…` (lo demás se rechaza sin desconectar) y ningún cliente puede publicar en `comandos/`. Exporta `getBroker()`.
- `mqtt/mqtt_routes.js`: `POST /mqtt/publish` ahora pide sesión de **SuperAdmin** (antes estaba abierto); `MQTT_PUBLISH_OPEN=true` deja el comportamiento anterior. `/mqtt/status` pide sesión.
- BD: tabla `mes_control_commands` **ya aplicada** en la BD de Render (ver bitácora). No requiere SQL.

## 2026-12-03 — Seguridad de usuarios

- **Contraseñas con hash** (`lib/passwords.js`, scrypt de Node, sin dependencias). Altas y cambios guardan el hash; el login acepta hash y contraseñas anteriores.
- `GET /users` ya **no devuelve la contraseña** (`password: ''`). `PUT /users/:id`: vacía o igual a la guardada = se conserva.
- **Permisos** (`middleware/roles.js`): ver usuarios = Admin/SuperAdmin/AccessManager de su compañía; crear/editar/estado/eliminar = Admin/SuperAdmin, solo dentro de su compañía; solo SuperAdmin toca el rol SuperAdmin; nadie se cambia el rol, se desactiva ni se elimina a sí mismo; correo único (409). `force-logout` ahora pide sesión de admin.
- `/getToken` (token de SuperAdmin sin login) **solo funciona en la configuración inicial** (sin ningún SuperAdmin) y dura 30 min. `POST /companies`: solo en configuración inicial o SuperAdmin.
- Organizaciones (`services/fusion/organizations.js`): crear/editar = Admin/SuperAdmin; eliminar = SuperAdmin.
- **Login**: mensaje único "Usuario o contraseña incorrectos" y 8 intentos fallidos → espera de 15 min (en memoria, por correo + IP).
- **Orden para Render**: 1) desplegar este backend, 2) desplegar el frontend, 3) `node scripts/hash-passwords.js --apply` (pasa a hash las 18 contraseñas actuales), 4) opcional `PASSWORD_REHASH_ON_LOGIN=true`. Mientras un backend anterior use la misma BD, no correr el paso 3: no podría validar los hashes (los usuarios creados o con contraseña cambiada desde esta versión tampoco).

## 2026-12-03 — Organizaciones para el SuperAdmin

- Nuevo `services/iot/org_admin.js` (montado tras `users`): `GET /admin/company`, `GET/POST /admin/organizations`, `PUT /admin/organizations/:id/members`. Solo SuperAdmin (403 a otros), solo dentro de su compañía.
- `users.js`: `PUT /users/:id` conserva la contraseña si llega vacía (compatible con el frontend anterior, que siempre la manda).
- BD: se resincronizó la secuencia de `mes_organizations` (fallaba el alta con "duplicate key"). Ver bitácora. La BD del `.env` es la de Render: ya quedó aplicado, **no requiere SQL**.

## 2026-12-03 — settings.view.fit

- `dashboard_group_settings.js`: `view.fit = 'screen' | 'fixed'` (alto de fila adaptable o fijo). No requiere SQL.

## 2026-12-03 — Secciones (Fase 4) y migración con respaldo (Fase 7)

- Nuevo `services/iot/dashboard_sections.js` (antes de `dashboards.js`): `GET/POST /api/dashboards/sections`, `PUT /dashboards/sections/order`, `PUT /dashboards/sections/assign` (mueve un widget, con layout opcional), `PUT/DELETE /dashboards/sections/:id` (al borrar, sus widgets pasan a la principal).
- Nuevo `services/iot/dashboard_migration.js`: `GET /api/dashboardsGroup/:id/migration`, `POST /dashboardsGroup/:id/migrate` (respaldo + layout de todos los widgets + `version = 2`, en una transacción) y `POST /dashboardsGroup/:id/backups/:backupId/restore`.
- `dashboard_transfer.js`: duplicar copia también secciones y versión (si existen las tablas).
- `GET /dashboards/group/:id` no cambió de código; ahora cada widget trae además `section_id` (columna nueva, null = principal).
- SQL **ya aplicado** (2026-12-03, ver `bitacora-bd.md`): `mes_dashboard_sections`, `mes_dashboards.section_id`, `mes_dashboards_group.version`, `mes_dashboard_backups` (+ índices). Copiado en `indices.sql` y `tables.sql`.
- Sin las tablas: GET responde `available:false` y el front se ve como antes.

## 2026-12-03 — Vista por tablero en settings

- `dashboard_group_settings.js`: nuevo `settings.view = { density: 'compact'|'normal'|'comfortable', refreshSec: 0|30|60|300|900 }` (`sanitizeView`). Lo demás igual. No requiere SQL (va en la columna JSONB `settings`).
## 2026-12-03 — Duplicar e importar tableros

- Nuevo `services/iot/dashboard_transfer.js`, montado en `index.js` antes de `dashboards.js`:
  - `POST /api/dashboardsGroup/:id/duplicate` (body `{ name? }`): copia tablero + `settings` + widgets en una transacción.
  - `POST /api/dashboardsGroup/:id/import` (body `{ widgets: [...] }`, máx. 200, `parameters` ≤ 64 KB c/u): inserta todo o nada; layout acotado a la cuadrícula.
- Acceso: usuario de la organización del tablero (`mes_users_org`). Sin cambios de esquema. No requiere SQL.

## 2026-12-03 — Estilo por tablero: GET/PUT /api/dashboardsGroup/:id/settings
- `services/iot/dashboard_group_settings.js` (montado antes de `dashboardGroups.js`): guarda `{ appearance, style }` en `mes_dashboards_group.settings`. `appearance` se valida con `sanitizeSettings` (mismas claves que la organización) y `style` con `style_sanitizer.js` (lista cerrada; misma que el front `widget-style.ts`).
- Acceso: usuario de la organización del tablero; PUT solo Admin/SuperAdmin. Lo descartado se devuelve en `discarded`.
- SQL **ya aplicado** (2026-12-03, ver `bitacora-bd.md`): `ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'`.

## 2026-12-03 — Imágenes de widgets: POST/GET /api/assets + tabla mes_assets
- `services/iot/assets.js`: `POST /api/assets` (auth + acceso a la organización; PNG/JPG/WebP/GIF verificados por firma; máx. 2 MB; sin SVG) y `GET /api/assets/:key` (público por clave aleatoria de 24 caracteres; caché 1 año `immutable`, `nosniff`).
- Se monta en `index.js` **antes** de `express.json()` global (límite 100 KB) con su propio parser de 4 MB; no cambia el límite del resto de rutas.
- SQL **ya aplicado** (2026-12-03, ver `bitacora-bd.md`): `CREATE TABLE mes_assets` + `idx_assets_organization`. Copiado en `assets/db/tables.sql` e `indices.sql`.
- Lo usan los widgets Banner e Imagen del front.

## 2026-12-03 — Bitácora de BD
- **Nuevo** `docs/bitacora-bd.md` (registro de todas las operaciones en la BD) y `scripts/db/schema-snapshot.js` (foto del esquema, solo lectura).

## 2026-12-03 — SQL aplicado: mes_organizations.dashboard_settings
- Ejecutado `ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS dashboard_settings JSONB NOT NULL DEFAULT '{}'::jsonb;` (12 organizaciones con `{}` = apariencia por defecto). Autorizado por el usuario; todo es aún de prueba.

## 2026-12-03 — Esquema real documentado
- `docs/esquema-bd.md` generado con consultas de solo lectura. La BD del `.env` es la única (datos de prueba). En producción ya existen `idx_sensor_data_sensor_time` y las tablas `mes_event_*`; falta `mes_organizations.dashboard_settings`.

## 2026-12-03 — Apariencia de dashboards por organización
- **Nuevo** `services/iot/organization_dashboard_settings.js` (GET/PUT `/organizations/:id/dashboard-settings`), montado en `index.js`.
- **Requiere SQL en Render** (aditivo): `ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS dashboard_settings JSONB NOT NULL DEFAULT '{}'::jsonb;` (en `indices.sql`; también en `tables.sql` para instalaciones nuevas). Sin la columna el endpoint responde valores por defecto / 409, sin errores.

## 2026-12-03 — Dashboards Fase 3: PUT /dashboards/layout
- **Nuevo** `services/iot/dashboard_layout.js` montado en `index.js` antes de `dashboards.js`: guarda `parameters.layout` {x,y,w,h} + `col_size` + `index` de varios widgets en una transacción, con control de acceso por organización.
- **No requiere SQL** (sin cambios de esquema). Probado con BD simulada (`normalizeItem`, 400/403, skipped, merge de `parameters`).

## 2026-12-03 — Dashboards Fase 1: batch, WS multi-sensor, envelope
- **Nuevo** `POST /api/dashboards/data` (`services/iot/dashboard_data.js` + `services/iot/sensor_queries.js`): datos de todos los widgets en una llamada, con auth y validación de acceso por organización. Montado en `index.js`.
- **WebSocket**: `sensor-subscribe` / `sensor-unsubscribe` con lista de sensores por socket; `notifySensorData` atiende ambos esquemas. `sensor` (uno por socket) sin cambios.
- **dashboards.js**: donde había `existError` se agrega `errorsExistFlag` con el mismo valor (no se quitó nada).
- **No-ruptura**: rutas y payloads existentes intactos. Verificado: suscripción legado recibe igual; batch `latest` == `sensorsLatest` y `series` crudo == `sensorsData` (mismo JSON); sensores ajenos rechazados; sin token → 401. Solo SELECT contra la BD.
- **SQL en Render**: no requiere (el índice del punto 1 sigue pendiente y acelera también el batch).

## 2026-12-03 — Dashboards Fase 1, punto 1: índice + downsampling opcional
- **Qué**: `GET /sensorsData` acepta el parámetro opcional `maxPoints` (10–5000) que agrupa la serie en buckets automáticos según el rango (`aggregation` opcional, default `avg`) y agrega `downsampling` a la respuesta. Nuevo índice `idx_sensor_data_sensor_time (sensor_id, date_time DESC)`.
- **Por qué**: las gráficas de rangos largos descargaban todos los puntos crudos; las consultas por rango no tenían índice adecuado.
- **No-ruptura**: sin `maxPoints` la respuesta es byte a byte igual a la anterior (verificado comparando versión vieja vs nueva con los mismos requests en `sensorsData` raw/limit/agrupado, `sensorData/:id` y `sensorsLatest`). Ingesta sin cambios. El `for` de una query por sensor se dejó igual a propósito.
- **Archivos**: `services/iot/sensor_data.js`, `assets/db/indices.sql`, `assets/db/tables.sql`.
- **SQL en Render**: ⚠️ pendiente — ejecutar el `CREATE INDEX CONCURRENTLY` de `indices.sql` (fuera de transacción) y verificar `indisvalid`.

## 2026-12-03 — Documentación inicial
- Se crea `docs/` (README, api, base-de-datos, CHANGELOG). Sin cambios de código.
- Estado al documentar: módulo Eventos sin commit (`services/iot/events.js`, `services/handlers/rule_engine.js`, tablas `MES_EVENT_*` pendientes de aplicar en Render).
