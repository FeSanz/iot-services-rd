# Base de datos (Postgres en Render)

Esquema de referencia en `assets/db/tables.sql` (no se aplica solo). Índices en `tables.sql` (final) e `indices.sql` (ajustes/modificaciones). Columnas `snake_case`; la API las expone en PascalCase vía alias.

## Tablas

| Tabla | Clave / relaciones | Propósito |
|---|---|---|
| `mes_companies` | `company_id` | Empresa (tenant) |
| `mes_settings` | → company | Config por empresa (`type`: Fusion, MQTT, …; name/value) |
| `mes_users` | `user_id` | Usuarios (`role`, `level`, `rfid`, password en texto plano hoy) |
| `mes_organizations` | → company | Plantas/organizaciones (`coordinates`, `bu_id`, `icon`, `image`) |
| `mes_users` (actividad) | — | 2026-12-07: `created_at`, `last_login_at`, `last_seen_at`, `login_count`, `password_changed_at`. `mes_companies.default_preferences` = tema por defecto |
| `mes_user_devices` | → user (CASCADE) | 2026-12-07: equipo desde el que se usa la app (web/android/ios, modelo, sistema, versión, navegador, primera y última vez, ingresos). Único por usuario y `device_key`. Solo un inicio de sesión crea equipo nuevo |
| `mes_user_sessions` | → user (CASCADE) | 2026-12-07: una fila por inicio de sesión (`session_id` = `sid`/`jti` del token): equipo, ip, user_agent, creada, última actividad, vence, `revoked_at/by/reason`. Índice (user_id, revoked_at) |
| `mes_users_org` | user ↔ organization | Acceso de usuario a organización |
| `mes_roles` | → company (NULL = plantilla) | Roles con matriz `permissions` JSONB y alcance `dashboards INTEGER[]`; `mes_users.role_id`, `mes_users.dashboards` (recorte por usuario) y `mes_users.permissions` JSONB (ajustes del usuario sobre su rol). Plantilla `master` (role_id 19): control total, edita plantillas. `mes_users.preferences` JSONB: tema general del usuario. 2026-12-04 |
| `mes_user_push_tokens` | → user | Tokens FCM (no está en `tables.sql`, sí en uso) |
| `mes_failures` | → company | Catálogo de fallas |
| `mes_items` | → company | Artículos |
| `mes_shifts`, `mes_resources` | → organization | Turnos, recursos |
| `mes_machines` | → organization | Máquinas (`token` = credencial del dispositivo, `work_center_*`; `icon`, `image` data URL reducida, `latitude`, `longitude` desde 2026-12-04) |
| `mes_users.must_reset` | — | `BOOLEAN NOT NULL DEFAULT false` (2026-12-05): el usuario debe crear su contraseña con el enlace que le llega al intentar entrar; se apaga al guardarla |
| `mes_sensors` | → machine | Sensores (`var` = nombre de variable en la ingesta, `icon`, `formula` + `formula_enabled`: valor calculado al recibir, ver `lib/formula.js`; `color` = color propio del sensor, NULL = tema) |
| `mes_sensor_data` | → sensor | **Serie de tiempo** (`value NUMERIC`, `date_time TIMESTAMPTZ`, `comment`) |

**Ingesta (2026-12-05).** Únicos nuevos: `uq_machines_token` (`mes_machines.token`, parcial: no nulo ni vacío) y `uq_sensors_machine_var` (`mes_sensors (machine_id, var)`), que es además el índice con el que la ingesta resuelve token → máquina y variable → sensor, y lo que hace segura la creación automática de sensores (`ON CONFLICT DO NOTHING`).

`mes_sensor_data` (≈3.28 M filas, 483 MB de tabla) carga **cuatro índices sobre `sensor_id`** además de la PK (186 MB): `idx_sensor_data_sensor_datetime (sensor_id, date_time DESC)` 219 MB, `idx_sensor_data_historical (sensor_id, date_time)` 100 MB, `idx_sensor_data_sensor_time (sensor_id, date_time)` 99 MB (idéntico al anterior) e `idx_sensor_data_sensor (sensor_id)` 55 MB (prefijo de los otros). **Pendiente de decidir (no aditivo, no se tocó):** bastaría uno `(sensor_id, date_time)`; quitar los otros tres libera ≈370 MB y abarata cada inserción.
| `mes_alerts` | → machine, failure | Alertas andon (status, tiempos de respuesta/reparación) |
| `mes_work_orders` | → org, machine, item | OTs |
| `mes_work_execution`, `mes_work_dispatch` | → work_order | Avance y despacho |
| `mes_kpis` | → machine, work_order | KPIs (disponibilidad, performance, calidad, MTTA/MTBF/MTTR) |
| `mes_dashboards_group` | → organization | **Dashboard** (página) — `name`, `index` |
| `mes_dashboards` | → dashboards_group | **Widget** — `index`, `col_size`, `date_range`, `color`, `border_flag`, `parameters JSONB` |
| `mes_event_rules` / `_conditions` / `_active_states` / `_logs` | → organization, sensor | Módulo Eventos (ya creadas en producción) |

### Correos y contraseñas (2026-12-05)
- `mes_email_templates` (`company_id`, `key`, `subject`, `title`, `body`, `button`, `accent`, `updated_by`, `updated_at`; único `company_id + key`): redacción de correos cambiada por la compañía. Campo `NULL` = texto de omisión de `lib/mail_templates.js`.
- `mes_password_resets` (`user_id`, `token_hash` único, `kind` reset|invite, `expires_at`, `used_at`, `created_at`): enlaces de un solo uso. Solo se guarda el sha256 del token.

### Tableros compartidos por enlace (2026-12-05)

`mes_dashboard_shares`: `share_id uuid PK` (el token del enlace), `dashboard_group_id` (FK con borrado en cascada; índice `idx_dashboard_shares_group`), `name`, `enabled`, `options jsonb`, `created_by`, `created_date`, `updated_date`. Hasta 5 enlaces por tablero (lo limita la API).

### Solicitudes de acceso (2026-12-08)

- `mes_users.platform_role TEXT`: `'owner'` = equipo de la plataforma (aprueba altas, ve consumo global, MQTT libre). `NULL` en los demás.
- `mes_access_requests`: `request_id`, `name`, `email`, `phone`, `company_name`, `organization_name`, `notes`, `status` (unconfirmed → pending → approved|rejected), `confirm_hash` (sha256), `confirm_expires_at`, `confirmed_at`, `reviewed_by`, `reviewed_at`, `review_note`, `company_id`/`organization_id`/`user_id` creados al aprobar, `ip`, `created_at`. Índices por `lower(email)` y `(status, created_at DESC)`.

## Índices relevantes

- `mes_sensor_data`: solo `mes_sensor_data_pkey` e `idx_sensor_data_sensor_time (sensor_id, date_time)` (en producción es ASC; Postgres lo recorre hacia atrás para «último valor»). El 2026-12-08 se quitaron los repetidos `idx_sensor_data_historical`, `idx_sensor_data_sensor_datetime` e `idx_sensor_data_sensor`.
- Índices simples por FK en casi todas las tablas.

## Notas

- La BD del `.env` es la única (Render `mes_kj12`, la usa también el backend desplegado). Por ahora **solo hay datos de prueba**; los cambios de esquema necesarios se aplican de forma aditiva y se registran aquí y en el CHANGELOG.

- Tablas usadas por el código que **no** están en `tables.sql`: `mes_user_push_tokens`, `mes_campaigns`, `mes_verification_codes`, `mes_work_centers`, `mes_user_machines`. Antes de asumir su esquema, verificar contra la BD real. (`mes_resources` y `mes_kpis` están en `tables.sql` pero el código no las consulta directamente.)
- `mes_organizations.dashboard_settings JSONB NOT NULL DEFAULT '{}'` (apariencia de dashboards) — **aplicada 2026-12-03** (en `indices.sql` y `tables.sql`).
- `mes_dashboards_group.public_id TEXT NOT NULL` con valor por defecto (`t` + 9 hex) e índice único — identificador que se ve en la dirección del tablero en lugar del id — **aplicada 2026-12-07**.
- `mes_dashboards_group.settings JSONB NOT NULL DEFAULT '{}'` (estilo del tablero: `{ appearance, style }`) — **aplicada 2026-12-03** (en `indices.sql`).
- Tabla `mes_assets` (imágenes de widgets, BYTEA, clave pública aleatoria) — **creada 2026-12-03** (en `indices.sql` y `tables.sql`).
- `indices.sql` contiene `ALTER TABLE mes_dashboards ADD COLUMN border_flag` (ya aplicado) y el `setval` de la secuencia de `mes_sensor_data`.

## Asistente de IA — aplicado 2026-12-07

- `mes_ai_credentials`: llave del proveedor por compañía, cifrada (AES-256-GCM); única por `(company_id, provider)`.
- `mes_ai_audit`: un renglón por turno del asistente (pregunta, respuesta, herramientas, tokens, tiempo).
- `mes_ai_report_schedules`: reportes programados por compañía.
- Vistas de `assets/db/vistas_bot.sql`: aplicadas el 2026-12-10. Falta el rol de solo lectura (`AI_DATABASE_URL`).
- `mes_mcp_tokens` (2026-12-10): tokens del conector MCP, guardados como SHA-256 (`assets/db/mcp_tokens.sql`). Cupo diario desde 2026-12-11: `calls_day`, `calls_count`, `daily_limit` (`assets/db/mcp_tokens_cupo.sql`); límite de la empresa en `mes_settings` `MCP_DAILY_LIMIT`.
