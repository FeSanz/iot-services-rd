# Bitácora de operaciones en la BD

Registro de **toda** operación hecha por el asistente contra la BD (Render Postgres `mes_kj12`, la del `.env`, que también usa el backend desplegado). Una entrada por sesión de trabajo, la más reciente arriba.

Tipos: **LECTURA** (SELECT / catálogo) · **ESQUEMA** (DDL) · **DATOS** (INSERT/UPDATE/DELETE) · **SIMULADA** (prueba con BD falsa, no toca la BD).

Reglas: solo DDL aditivo sin confirmación; nada destructivo sin preguntar; cada DDL se copia también en `assets/db/indices.sql` y en el [CHANGELOG](CHANGELOG.md).

---

## 2026-12-03

### DATOS — Mapas de calor en Planta Demo (historia simulada + 3 widgets)
- `INSERT INTO mes_sensor_data (sensor_id, value, comment, date_time)` con `generate_series` cada 10 min del 2026-11-26 06:00 UTC al 2026-12-04 01:20 UTC: 1125 lecturas por sensor (2250 en total), `comment = 'historia simulada (heatgrid)'`.
  - Sensor 298 (Ambiente): 25 ± 6 °C con ciclo diario.
  - Sensor 289 (Sellado): ~172 °C de 6 a 22 h (hora de México), ~128 °C el resto.
  - Quitar: `DELETE FROM mes_sensor_data WHERE comment = 'historia simulada (heatgrid)'`.
- `INSERT INTO mes_dashboards` (script temporal `addheat.js`, en una transacción) de widgets `heatgrid`, ventana 7 días:
  - 358 en el tablero 30 (sellado, 12 × 8, abajo);
  - 359 y 360 en el tablero 31 (sellado y ambiente, 6 × 6 cada uno).
  - Quitar: `DELETE FROM mes_dashboards WHERE dashboard_id IN (358, 359, 360)`.

### DATOS — Tema claro/oscuro: tablero 30 y copia compacta (tablero 31)
- Tablero 30: `UPDATE mes_dashboards_group SET settings = …` con `jsonb_set`:
  - `styleDark` = el `style` oscuro anterior (entrada de abajo);
  - `style` = colores claros del tema *Noche* (página `#eef3f9` → `#e3ebf5`, tarjetas `#ffffff` → `#f7faff`, texto `#0f172a`, borde 1 px `#0891b233`; mismo radio, fuente y título);
  - `appearance.theme` = `auto`.
  - Revertir: `style` = `styleDark`, quitar `styleDark` y poner `theme` = `dark`.
- Tablero 31 "Monitoreo de planta (compacto)", org 15 (script temporal `copy30.js`, en una transacción):
  - `INSERT INTO mes_dashboards_group (…, settings)` copiando nombre/organización/creador del 30; `index` = máximo + 1.
  - `settings`: tema *Limpio* (sin bordes; claro `#f3f5f9`/`#ffffff`, oscuro `#111318`/`#1b1e26`), `theme auto`, `headerStyle none`, `cardRadius 14`, `view.density compact`.
  - 21 `INSERT INTO mes_dashboards` (337–357) copiando los widgets 316–336 con `parameters.layout` más pequeño (fichas de 2 columnas, 6 por fila; alto total 29 filas, antes 40) y `parameters.dashboard_id` = id nuevo.
  - Después, `UPDATE` de `layout.y/h` en 15 widgets: los separadores con 1 fila se iban al final (mínimo 2).
  - Para quitarlo: `DELETE FROM mes_dashboards WHERE dashboard_group_id = 31`, luego el grupo 31.
- Los valores también los acepta el backend: `appearance.theme = 'auto'` y `settings.styleDark` (validado igual que `style`). Sin cambios de esquema.

### DATOS — Tablero 30: estilo propio sin toolbar de color
- `UPDATE mes_dashboards_group SET settings = … WHERE dashboard_group_id = 30`. Antes: `{"view":{},"style":{},"appearance":{}}`.
- `appearance`: `theme dark`, `headerStyle none` (sin barra de color), `titleAlign left`, `cardRadius 18`.
- `style` (validado con `style_sanitizer.js`, sin errores):
  - página: degradado `#0a0f1a` → `#101a2c` a 160°;
  - tarjetas: degradado `#131c2e` → `#0e1524`;
  - texto `#e8eef8`, secundario `#8b9ab3`;
  - encabezado transparente con texto `#9fb3d1`;
  - borde 1 px `#22d3ee33`, radio 18, sombra suave, fuente redondeada, título 13 px / 700, relleno 12.
- Para revertir: poner otra vez el valor de "Antes" (o cambiarlo desde *Configuración del tablero*).

### DATOS — Planta Demo (organización de prueba) y tablero de referencia
Scripts temporales `seed_org.js`, `seed_dash.js` y `q.js` (scratchpad), cada uno en una transacción:
- `INSERT INTO mes_organizations (company_id 1, code 'DEMO', name 'Planta Demo (prueba)', location 'Simulador', work_method 'PROCESOS')` → organización **15**.
- `INSERT INTO mes_users_org (user_id 1, organization_id 15)`.
- `INSERT INTO mes_machines` (token = `crypto.randomUUID()`, `is_active 'Y'`):
  - **142** `L1-ENV` "Línea 1 · Envasadora";
  - **143** `SRV-CM` "Servicios · Cuarto de máquinas".
- `INSERT INTO mes_sensors`:
  - 286–292 en la máquina 142: `motor, speed, pzs, temp, vib, power, alarm`;
  - 293–299 en la máquina 143: `comp, pres, level, pump, flow, tamb, hum`.
- `INSERT INTO mes_dashboards_group` → tablero **30** "Monitoreo de planta" (org 15).
- `INSERT INTO mes_dashboards` → 21 widgets con `parameters.layout` (ids 316–336). `UPDATE` para:
  - poner `dashboard_id` en `parameters`;
  - color de encabezado `#1e3a5f`;
  - separadores con `h = 2` (el mínimo del tablero) y las filas de abajo recorridas.
- Lecturas: `scripts/simulador-planta.js` manda datos a `POST /api/sensorsData` en Render cada 10 s (14 filas en `mes_sensor_data` por envío, unas 120 mil al día mientras corra).
- Para quitarlo todo: borrar los widgets del tablero 30, el tablero, `mes_sensor_data` de los sensores 286–299, los sensores, las máquinas 142–143, el vínculo en `mes_users_org` y la organización 15 (pedir confirmación antes).

### LECTURA — lentitud del último valor (On/Off)
Script temporal `latest_plan.js` (scratchpad), solo SELECT y `EXPLAIN (ANALYZE, BUFFERS)`:
```sql
SELECT sensor_id, count(*) FROM mes_sensor_data WHERE sensor_id = ANY('{49,2}') GROUP BY 1;   -- 3,154 y 21,313
-- consulta anterior: DISTINCT ON (sd.sensor_id) … ORDER BY sd.sensor_id, sd.date_time DESC  → 3.4–5.4 s, 24,465 filas, 13,292 bloques leídos
-- consulta nueva: mes_sensors CROSS JOIN LATERAL (… ORDER BY date_time DESC LIMIT 1)        → 0.05 ms, 2 filas, 11 bloques (idx_sensor_data_sensor_time)
```
Mismo resultado en ambas. Luego, pruebas de `POST dashboards/data` y `GET sensorsLatest` contra el backend local (3000) y uno temporal (3005) con el cambio: solo lectura. Sin cambios en la BD.

### DATOS — prueba de widgets de control (servidor temporal 3005 + broker 1884)
- Scripts temporales `ctl_e2e.js` y `ctl_device.js` (scratchpad). Datos creados, todos marcados `claude-prueba`:
  - `INSERT INTO mes_sensors (name, var, machine_id, created_by) VALUES ('ZZ Control prueba', 'zzctl', 1, 'claude-prueba')` → sensor **285**.
  - `INSERT INTO mes_dashboards (…)` → widget **315** (Interruptor) en el tablero 7.
  - Vía `POST /control/command`: 3 filas en `mes_control_commands`. Vía `POST /sensorData` (equipo simulado): 3 lecturas en `mes_sensor_data`.
- Limpieza (una transacción):
```sql
DELETE FROM mes_dashboards WHERE dashboard_id = 315;           -- 1
DELETE FROM mes_control_commands WHERE sensor_id = 285;       -- 3
DELETE FROM mes_sensor_data WHERE sensor_id = 285;            -- 3
DELETE FROM mes_sensors WHERE sensor_id = 285;                -- 1
```
- Verificado (LECTURA): sensor 285 y widget 315 no existen; `mes_control_commands` = 0 filas; lecturas del sensor 285 = 0.
- Prueba de autoscroll en el tablero 7: solo en vista de 1 columna, que **no guarda** el acomodo. Sin cambios en la BD.

### ESQUEMA — registro de comandos de control (`mes_control_commands`)
Revisado antes (LECTURA): no existía ninguna tabla `mes_control_%`.
```sql
CREATE TABLE IF NOT EXISTS mes_control_commands (command_id SERIAL PRIMARY KEY, dashboard_id INTEGER,
  sensor_id INTEGER NOT NULL, machine_id INTEGER NOT NULL, organization_id INTEGER, user_id INTEGER NOT NULL,
  user_name TEXT, widget_type TEXT NOT NULL, value NUMERIC NOT NULL, topic TEXT NOT NULL,
  published_local BOOLEAN NOT NULL DEFAULT FALSE, published_external BOOLEAN NOT NULL DEFAULT FALSE,
  created_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_control_commands_sensor ON mes_control_commands (sensor_id, created_date DESC);
```
Aditivo; ya aplicado en la BD de Render. Copiado en `tables.sql` e `indices.sql`.

### DATOS — prueba de seguridad de usuarios (servidor temporal, puerto 3005)
- Se creó el usuario de prueba `ZZ Prueba Seguridad` (Viewer, org 2) con contraseña con hash (`scrypt$…`), se probó login, edición sin contraseña (hash conservado) y permisos; se **eliminó** al final (`DELETE FROM mes_users_org/mes_users WHERE user_id = <id>` vía `DELETE /users/:id`). Verificado: 0 usuarios con ese correo.
- `node scripts/hash-passwords.js` en modo de solo lectura: `SELECT user_id, password FROM mes_users` → 18 contraseñas sin hash. **No se aplicó** (ver CHANGELOG: correr con `--apply` cuando Render tenga esta versión).
- Lecturas: usuarios por compañía, conteo de SuperAdmin, login.

### DATOS — secuencia de organizaciones y prueba de organizaciones (servidor temporal, puerto 3005)
- **Secuencia**: al crear una organización de prueba, `INSERT` falló con `duplicate key (organization_id)=(13)`: la secuencia iba un paso atrás del máximo (también afectaba al alta de Registros → Organizaciones). Se resincronizó:
  ```sql
  SELECT setval('public.mes_organizations_organization_id_seq', (SELECT MAX(organization_id) FROM mes_organizations), true); -- → 13
  ```
  Las demás secuencias revisadas (`mes_users_org`, `mes_users`, `mes_companies`) ya coincidían con su máximo.
- **Prueba de `/admin/organizations`** (usuario SuperAdmin de pruebas): se creó `ZZ_PRUEBA` (id 14) con los usuarios 1 y 19, se probó código duplicado (409), cambio de miembros (quitar/agregar al 19) y se **borró** al final:
  ```sql
  DELETE FROM mes_users_org WHERE organization_id = 14;   -- 2 filas
  DELETE FROM mes_organizations WHERE organization_id = 14; -- 1 fila
  ```
  Verificado: 0 organizaciones `ZZ_PRUEBA`. El id 14 queda consumido en la secuencia (normal).
- Lecturas: `GET /admin/company`, `GET /admin/organizations`, `GET users?company_id=1`, `GET organizations/1`.

### DATOS — prueba del tamaño de contenido (UI, tablero 7)
Botones − / + del widget 88 (termómetro) en "Organizar" → `PUT /dashboards/88` (UPDATE de `parameters` con `contentScale`): 80 % y de vuelta a normal. Estado final: `parameters.contentScale = ''` (equivale a normal); el resto de `parameters` sin cambios.

### DATOS — prueba de secciones y migración (servidor temporal, puerto 3005)
Rutas nuevas montadas en un servidor temporal con la BD real (el backend local aún no las tenía). Todo sobre **copias**, el tablero 7 no se tocó:
- `POST /dashboardsGroup/7/duplicate` → tablero **28** (19 widgets).
- Secciones en 28: `INSERT INTO mes_dashboard_sections` (ids 1 y 2), `UPDATE ... SET index` (orden), `UPDATE ... SET name, collapsed, settings`, `UPDATE mes_dashboards SET section_id, parameters || layout` (widgets 292–294 y uno más), `DELETE` de la sección 1 (su widget → `section_id = NULL`).
- `POST /dashboardsGroup/28/migrate` (2 veces: script y UI) → `INSERT INTO mes_dashboard_backups` (1 y 2), `UPDATE mes_dashboards SET parameters || layout, col_size, index`, `UPDATE mes_dashboards_group SET version = 2`.
- `POST /dashboardsGroup/28/backups/1/restore` → `UPDATE mes_dashboards SET parameters, col_size, index, section_id` (19) y `version = NULL`.
- `POST /dashboardsGroup/28/duplicate` → tablero **29** (copió 2 secciones y versión).
- Limpieza: `DELETE /dashboardsGroup/28` y `/29` (widgets y tablero; secciones y respaldos por `ON DELETE CASCADE`). Verificado (LECTURA): `GET dashboards/group/28|29` → 404 y conteos `mes_dashboard_sections = 0`, `mes_dashboard_backups = 0`, `mes_dashboards.section_id NOT NULL = 0`, `version NOT NULL = 0`.

### ESQUEMA — secciones (Fase 4) y versión/respaldos (Fase 7)
Revisado antes (LECTURA): `information_schema.columns` de `mes_dashboards` (13 columnas, sin `section_id`) y `mes_dashboards_group` (8, sin `version`); sin tablas de secciones ni respaldos; 134 widgets, 11 tableros. Script temporal `ddl_sections.js` (scratchpad).
```sql
CREATE TABLE IF NOT EXISTS mes_dashboard_sections (section_id SERIAL PRIMARY KEY,
  dashboard_group_id INT NOT NULL REFERENCES mes_dashboards_group(dashboard_group_id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '', index INT NOT NULL DEFAULT 0, collapsed BOOLEAN NOT NULL DEFAULT false,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb, created_by TEXT, created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_dashboard_sections_group ON mes_dashboard_sections (dashboard_group_id);
ALTER TABLE mes_dashboards ADD COLUMN IF NOT EXISTS section_id INT REFERENCES mes_dashboard_sections(section_id) ON DELETE SET NULL;
ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS version INT;
CREATE TABLE IF NOT EXISTS mes_dashboard_backups (backup_id SERIAL PRIMARY KEY,
  dashboard_group_id INT NOT NULL REFERENCES mes_dashboards_group(dashboard_group_id) ON DELETE CASCADE,
  reason TEXT NOT NULL, payload JSONB NOT NULL, created_by TEXT, created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_dashboard_backups_group ON mes_dashboard_backups (dashboard_group_id);
```
Verificación (LECTURA): las columnas y tablas nuevas aparecen en `information_schema.columns`; conteos sin cambio (134 / 11).

### DATOS — prueba de duplicar e importar (Fase 6, pedido por el usuario)
Desde la UI (`localhost:8100` + backend local), con el usuario de pruebas:
- `POST /dashboardsGroup/7/duplicate` → transacción: `INSERT INTO mes_dashboards_group (...)` → **tablero 27** "Dashboard 1 (copia)" (copia `settings`), e `INSERT INTO mes_dashboards (...) SELECT ... FROM mes_dashboards WHERE dashboard_group_id = 7` → 18 widgets.
- `POST /dashboardsGroup/27/import` → transacción con 2 `INSERT INTO mes_dashboards` → widgets **273** ("Importado: gráfica") y **274** ("Importado: gauge sin sensor").
- El tablero 7 no se modificó.
- Limpieza (pedida por el usuario): `DELETE /dashboardsGroup/27` → `DELETE FROM mes_dashboards WHERE dashboard_group_id = 27` (20 widgets, incl. 273 y 274) y `DELETE FROM mes_dashboards_group WHERE dashboard_group_id = 27`. Verificado: `GET dashboards/group/27` → 404.

### DATOS — estilo de prueba en el tablero 7 (pedido por el usuario)
Desde la UI (Configuración general → Estilo de este tablero → Guardar estilo) → `PUT /api/dashboardsGroup/7/settings` (200). Equivale a:
```sql
UPDATE mes_dashboards_group
   SET settings = '{"appearance":{},"style":{"bg":"#05022e","pageBg":"#e9ecf3","radius":6,"shadow":"none","headerBg":"#05022e","textColor":"#ffffff","headerText":"#ffffff","mutedColor":"#9aa3c7"}}'::jsonb
 WHERE dashboard_group_id = 7;
```
Verificación (LECTURA): `SELECT dashboard_group_id, settings FROM mes_dashboards_group WHERE dashboard_group_id = 7;` y `count(*) FILTER (WHERE settings <> '{}')` → 1 tablero con estilo. Tras recargar, el tablero se ve con el estilo guardado.
Revertir: "Quitar todo" + "Guardar estilo", o `UPDATE mes_dashboards_group SET settings = '{}'::jsonb WHERE dashboard_group_id = 7;`

### LECTURA — revisión del estilo personalizado en el navegador
Vista previa del estilo del tablero (modo CSS y campos) y del estilo por widget en el editor. El backend local aún no tenía la ruta nueva (404 en `GET dashboardsGroup/7/settings`), así que el editor quedó en vista previa. **No se guardó nada**: `mes_dashboards_group.settings` sigue `{}` en los 11 tableros.

### ESQUEMA — estilo personalizado por tablero (`mes_dashboards_group.settings`)
Motivo: estilos tipo Ubidots a nivel tablero (Fase 6). Revisado antes (LECTURA): `information_schema.columns` de `mes_dashboards_group` → 7 columnas, sin `settings`; 11 filas. Comando `node -e` desde `iot-services-rd` (sin archivo).
```sql
ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;
```
Verificación (LECTURA):
```sql
SELECT column_name, udt_name, is_nullable, column_default FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'mes_dashboards_group' AND column_name = 'settings';
SELECT count(*) total, count(*) FILTER (WHERE settings = '{}'::jsonb) vacias FROM mes_dashboards_group;
```
Resultado: `jsonb NOT NULL DEFAULT '{}'`; 11 tableros, todos `{}` (sin estilo propio). Ningún dato existente modificado. Copiado en `assets/db/indices.sql`.

### LECTURA — revisión de On/Off y Contador en el navegador
Recarga de "Dashboard 1 - INVENTARIOS PLANTA 1" (backend local ya reiniciado) y vistas previas de On/Off en el editor. Solo lecturas: `POST dashboards/data` con `latest` y `series` agregadas (`aggregation: sum`, 40 buckets, ventana "Hoy"), catálogos y `GET organizations/2/dashboard-settings`. Los cambios de tamaño se probaron solo en el DOM (sin modo edición). **No se guardó nada.**

### LECTURA — revisión de widgets de contenido en el navegador
Recarga de "Dashboard 1 - INVENTARIOS PLANTA 1" (`localhost:8100` + backend local) y vistas previas de Banner, Texto, Imagen, Reloj y Separador en el editor. Solo las lecturas habituales de la página (`GET dashboards/group/7`, catálogos, `POST dashboards/data`). **No se guardó ningún widget ni se subió ninguna imagen**: `mes_assets` sigue con 0 filas y `mes_dashboards` sin cambios.

### ESQUEMA — tabla de imágenes de widgets (`mes_assets`)
Motivo: widgets Banner e Imagen (Fase 7); Render no conserva archivos en disco. Revisado antes contra la estructura real: no existía ninguna tabla de imágenes ni columnas `bytea`. Script: `create_assets.js` (temporal).
```sql
CREATE TABLE IF NOT EXISTS mes_assets (
    asset_id SERIAL PRIMARY KEY,
    public_key TEXT NOT NULL UNIQUE,
    organization_id INTEGER REFERENCES mes_organizations(organization_id),
    name TEXT,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    bytes BYTEA NOT NULL,
    created_by INTEGER,
    created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_assets_organization ON mes_assets (organization_id);
```
Verificación (LECTURA): `information_schema.columns` y `pg_indexes` de `mes_assets`; `SELECT count(*) FROM mes_assets`.
Resultado: 9 columnas, índices `mes_assets_pkey`, `mes_assets_public_key_key`, `idx_assets_organization`; 0 filas. No toca tablas existentes.

### ESQUEMA — columna de apariencia por organización
Autorizado por el usuario ("alteremos lo necesario, todo es prueba aún"). Script: `alter_org_settings.js` (temporal).
```sql
ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS dashboard_settings JSONB NOT NULL DEFAULT '{}'::jsonb;
```
Verificación (LECTURA):
```sql
SELECT column_name, udt_name, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'mes_organizations' AND column_name = 'dashboard_settings';
SELECT count(*) total, count(*) FILTER (WHERE dashboard_settings = '{}'::jsonb) vacias FROM mes_organizations;
```
Resultado: columna `jsonb NOT NULL DEFAULT '{}'`; 12 organizaciones, todas con `{}` (apariencia por defecto). Ningún dato existente modificado.

### LECTURA — estructura completa (para `esquema-bd.md`)
Script reutilizable: [`scripts/db/schema-snapshot.js`](../scripts/db/schema-snapshot.js).
```sql
SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, ordinal_position
  FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position;
-- llaves primarias
SELECT tc.table_name, kcu.column_name FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
 WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY';
-- llaves foráneas
SELECT tc.table_name, kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_column
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
  JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
 WHERE tc.table_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY';
SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname;
SELECT current_database(), version(), (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE');
SELECT relname, n_live_tup FROM pg_stat_user_tables ORDER BY relname;
```
Resultado: 27 tablas, 277 columnas, 36 FKs, 67 índices → [esquema-bd.md](esquema-bd.md).

### LECTURA — sesión en el navegador (`localhost:8100` + backend local)
Login con el usuario de pruebas y apertura de "Dashboard 1 - INVENTARIOS PLANTA 1". Solo endpoints de lectura: `POST /login` (SELECT de usuario y compañía), `GET dashboardsGroup/byOrganizations`, `GET dashboards/group/7`, `GET machinesAndSensorsByOrganizations`, `GET machinesByOrganizations`, `GET alertsByOrganizations/pendings`, `GET organizations/1`, `POST dashboards/data` (SELECT). Se abrieron el editor y la vista previa de apariencia **sin guardar**; no se movieron widgets en modo edición.

### SIMULADA — endpoints nuevos
- `PUT /dashboards/layout` (`test_layout.js`): pool falso; se verificó 400/403, `skipped`, orden de `index` y que el UPDATE hace merge (`parameters || jsonb_build_object('layout', …)`). **No tocó la BD.**
- `sanitizeSettings` de `/organizations/:id/dashboard-settings`: pool falso. **No tocó la BD.**

### LECTURA — Fase 1: comparación de endpoints viejos vs nuevos
Scripts `compare.js` y `test_phase1.js` (temporales), con `SET statement_timeout = '20s'` (solo afecta la sesión):
```sql
SELECT sensor_id, date_time FROM mes_sensor_data ORDER BY sensor_data_id DESC LIMIT 200;
SELECT uo.user_id, m.organization_id FROM mes_sensor_data sd
  JOIN mes_sensors s ON s.sensor_id = sd.sensor_id JOIN mes_machines m ON m.machine_id = s.machine_id
  JOIN mes_users_org uo ON uo.organization_id = m.organization_id ORDER BY sd.sensor_data_id DESC LIMIT 1;
SELECT s.sensor_id FROM mes_sensors s JOIN mes_machines m ON m.machine_id = s.machine_id WHERE m.organization_id = $1 ORDER BY s.sensor_id LIMIT 3;
SELECT s.sensor_id FROM mes_sensors s JOIN mes_machines m ON m.machine_id = s.machine_id
 WHERE m.organization_id NOT IN (SELECT organization_id FROM mes_users_org WHERE user_id = $1) LIMIT 1;
SELECT max(date_time) FROM mes_sensor_data WHERE sensor_id = ANY($1::int[]);
```
Más las consultas internas (solo SELECT) de `GET sensorData/:id`, `sensorsData`, `sensorsLatest`, `sensorsDataHM` y `POST dashboards/data`, llamadas para comparar respuestas. Resultado: respuestas idénticas; acceso denegado a sensores de otra organización.

## 2026-12-04 — Widget 328 guardado por error y revertido (desde la app)
Al probar las plantillas del widget de texto, un clic de prueba guardó el widget 328 ("Indicaciones del turno", tablero 30) con `parameters.textStyle = 'board'`. Se revirtió en seguida desde el editor (plantilla "Nota", que quita la clave). Mismo `PUT dashboards/:id` de la app (`UPDATE mes_dashboards SET name, color, border_flag, parameters ...`). Verificado:
```sql
SELECT dashboard_id, parameters->>'textStyle' AS text_style FROM mes_dashboards WHERE dashboard_id = 328; -- text_style = null
```

---

## 2026-12-04 — Tablero "Catálogo de widgets" (Planta Demo) e icono de tableros

Pedido del usuario: un tablero nuevo con todos los widgets existentes. Org 15 (Planta Demo), `created_by` 1.

- **LECTURA**: widgets del tablero 30 (parámetros y sensores de base), tipos usados en la org 15, sensores de las máquinas 142 y 143, columnas de `mes_assets`, `settings` del tablero 30.
- **LECTURA**: prueba del SQL nuevo del icono sin escribir: `SELECT settings->>'icon', '{"view":{}}'::jsonb || CASE WHEN true AND settings ? 'icon' THEN jsonb_build_object('icon', settings->'icon') ELSE '{}'::jsonb END FROM mes_dashboards_group WHERE dashboard_group_id IN (26,30)`.
- **DATOS** (una transacción, script `insert-catalogo.js` del asistente):
  - `INSERT mes_assets` → asset 2, `plano-planta.png` (PNG 1200×720 generado, 36 KB), key `SWbB51f_NOp6-7tCuNYVrA`.
  - `INSERT mes_dashboards_group` → **tablero 32** "Catálogo de widgets", index 2, `settings` = estilo propio *carbono y ámbar* (`style` claro, `styleDark` oscuro, `appearance: { theme: 'auto', headerStyle: 'none' }`) e `icon: 'layers-outline'`.
  - `INSERT mes_dashboards` × 32 (ids 361–392): los 25 tipos de widget, con sensores reales (286–299) y `parameters.layout` en 6 secciones (separadores pill / tab / band / fade / title).
- **DATOS** (ajustes tras verlo en la app):
  - `UPDATE mes_dashboards` 365 (Número): `size` 50px, un solo sensor (Potencia) y nombre "Potencia".
  - `UPDATE mes_dashboards` 372 (mapa de calor clásico): `rules` Baja / Normal / Alta para la presión.
  - `UPDATE mes_dashboards` 390 y 391: imagen a 6 columnas (`fit: contain`), mapa de planta a 3.
- Para quitarlo: `DELETE FROM mes_dashboards WHERE dashboard_group_id = 32; DELETE FROM mes_dashboards_group WHERE dashboard_group_id = 32; DELETE FROM mes_assets WHERE asset_id = 2;`

## 2026-12-04 — Widget SCADA de ejemplo en el tablero 32 (Planta Demo)

- **LECTURA**: nombres de los sensores 286–299, último valor y rango de las últimas 300 lecturas de cada uno (para elegir mín./máx. y umbrales); `layout` y orden de los últimos widgets del tablero 32; `parameters` del widget 391 (forma de referencia).
- **DATOS** (script `insert-scada.js` del asistente): `INSERT mes_dashboards` → **widget 393** "Proceso en vivo (SCADA)", tablero 32, `index` 31, `col_size` '12', color `#f59e0b`, `parameters = { widgetType: 'scada', showTitle: 'Y', scada: {…18 nodos, 3 tuberías…}, layout: { x: 0, y: 69, w: 12, h: 13 } }`. Sensores ligados: 286–298.
- **DATOS**: `UPDATE mes_dashboards SET parameters = jsonb_set(parameters, '{layout,h}', '11') WHERE dashboard_id = 393` (sobraba alto).
- Para quitarlo: `DELETE FROM mes_dashboards WHERE dashboard_id = 393;`

## 2026-12-04 — Pruebas de redimensionar y de Duplicar a otro tablero (desde la app)

- **DATOS** (app, modo Organizar del tablero 32): al probar el redimensionado, el widget 393 se guardó con `layout.h` 17, 19, 4 y 32 (mismo `PUT dashboards/...` de la app). Se restauró el tamaño que había dejado el usuario: `UPDATE mes_dashboards SET parameters = jsonb_set(parameters, '{layout}', '{"x":0,"y":68,"w":4,"h":16}') WHERE dashboard_id = 393`.
- **DATOS** (app, *Duplicar → En otro tablero → Copiar*): `POST dashboardsGroup/31/import` creó el widget 394 (copia del 393) en el tablero 31. Verificado con `SELECT … FROM mes_dashboards WHERE dashboard_group_id = 31 AND parameters->>'widgetType' = 'scada'` y borrado después: `DELETE FROM mes_dashboards WHERE dashboard_id = 394 AND dashboard_group_id = 31`.
- **LECTURA**: tableros de la organización 15 con su número de widgets.

## 2026-12-04 — Prueba de MQTT sobre WebSocket (servidor local)

- **LECTURA**: `SELECT token FROM mes_machines WHERE machine_id = 1` (token del dispositivo de prueba) y sensores de la máquina 1.
- **DATOS**: el dispositivo de prueba publicó dos veces en `sensores/rand/data` → `INSERT mes_sensor_data` (sensor 3, valor 42.5, comentario "prueba MQTT por WebSocket", ids 10517371 y 10517415). Borradas al terminar: `DELETE FROM mes_sensor_data WHERE sensor_id = 3 AND comment = 'prueba MQTT por WebSocket'`.

## 2026-12-04 — Roles y permisos, fase 1 (tabla `mes_roles` y columnas en `mes_users`)

- **LECTURA**: `information_schema.columns` de `mes_users`, `mes_companies`, `mes_dashboards_group`, `mes_roles`, `mes_users_org` (no existía `mes_roles` ni columnas de rol por id). `SELECT role, COUNT(*) FROM mes_users GROUP BY role` → Admin 7, Andon 4, SuperAdmin 6, Viewer 1.
- **ESQUEMA** (aditivo, con `node scripts/db/apply-roles.js`; SQL en `assets/db/indices.sql`, bloque "Roles y permisos por área"):
  - `CREATE TABLE IF NOT EXISTS mes_roles (role_id SERIAL PK, company_id → mes_companies ON DELETE CASCADE, key, name, description, permissions JSONB, dashboards INTEGER[], is_system, created_by, created_date, updated_date)`.
  - `CREATE UNIQUE INDEX IF NOT EXISTS ux_mes_roles_company_name ON mes_roles (COALESCE(company_id, 0), lower(name))` y `ux_mes_roles_system_key ON mes_roles (key) WHERE company_id IS NULL`.
  - `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS role_id INTEGER REFERENCES mes_roles(role_id) ON DELETE SET NULL` y `ADD COLUMN IF NOT EXISTS dashboards INTEGER[]`.
- **DATOS**: `INSERT … ON CONFLICT (key) WHERE company_id IS NULL DO UPDATE` de las 6 plantillas del sistema → role_id 1 administrador, 2 admin_tableros, 3 operador, 4 visualizador, 5 andon, 6 integrador. Se corrió dos veces para confirmar que es idempotente (mismos ids). Ningún usuario tiene `role_id` todavía: todos siguen con su rol viejo.
- **LECTURA**: verificación (`information_schema` de `role_id`/`dashboards`; `COUNT(*)` de `mes_roles` = 6, todas de sistema) y `accessForUser` para un usuario de cada rol (`SELECT DISTINCT ON (role) user_id, role FROM mes_users` + el `SELECT` de `permissions.js`): Admin/SuperAdmin → Administrador, Viewer → Visualizador, Andon → Andon, sin límite de tableros.

## 2026-12-04 — Roles fase 2: pruebas de permisos por ruta (servidor local)

- **LECTURA**: `SELECT user_id, role, role_id FROM mes_users` (elegir un usuario por rol; nadie tiene `role_id`) y `SELECT user_id, organization_id FROM mes_users_org WHERE user_id IN (1, 9, 17)`. Un `SELECT` a `mes_dashboard_groups` falló (la tabla es `mes_dashboards_group`).
- **LECTURA**: `GET /permissions/me` y rutas protegidas con tokens de prueba (SuperAdmin, Viewer, Andon). Los `DELETE` de prueba usaron ids inexistentes (999999) y solo con roles que debían recibir 403: no se escribió nada.

## 2026-12-04 — Roles fase 3: consulta de `GET /roles`

- **LECTURA**: la consulta de `GET /roles` para la compañía 1 (`mes_roles` + conteo de `mes_users` por `role_id`): 6 plantillas, 0 usuarios con rol nuevo. Sin escrituras: la pantalla se revisó con respuestas simuladas en el navegador.

## 2026-12-04 — Roles fase 4: prueba en seco de la migración de usuarios

- **LECTURA**: `node scripts/db/migrate-user-roles.js` (sin `--apply`): `mes_roles` de sistema y 18 usuarios con `role_id` NULL → 13 a Administrador (1), 4 a Andon (5), 1 a Visualizador (4); ninguno cambia de permisos. No se escribió nada.

## 2026-12-04 — Roles fase 4: migración de usuarios aplicada

- **DATOS**: `node scripts/db/migrate-user-roles.js --apply`:
  - upsert de las 6 plantillas (`ON CONFLICT (key) WHERE company_id IS NULL DO UPDATE`); cambia solo Andon (role_id 5): descripción «Alertas, mantenimiento, dispositivos e histórico» y permisos `devices: edit, history: admin, events: edit, maintenance: edit`;
  - `UPDATE mes_users SET role_id = … WHERE user_id = … AND role_id IS NULL` a 18 usuarios: SuperAdmin 6 y Admin 7 → 1 Administrador, Andon 4 → 5 Andon, Viewer 1 → 4 Visualizador. `mes_users.role` no cambia.
- **LECTURA**: conteo por `role` y rol nuevo, y `accessForUser` de los usuarios 1, 3, 9 y 17: misma matriz que su rol viejo, sin límite de tableros.
- Deshacer: `UPDATE mes_users SET role_id = NULL WHERE role_id IN (1, 4, 5);`

## 2026-12-04 — Permisos propios por usuario (`mes_users.permissions`)

- **ESQUEMA** (aditivo): `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS permissions JSONB` (también en `assets/db/indices.sql`).
- **LECTURA**: `information_schema.columns` de `mes_users` → `role_id` integer, `dashboards` ARRAY, `permissions` jsonb. Ningún usuario tiene ajustes todavía.

## 2026-12-04 — Rol Master (plantilla nueva) asignado al usuario 1

- **LECTURA**: usuarios con `role` SuperAdmin/Admin y el correo pedido → usuario 1 (SuperAdmin, role_id 1). Hay 6 SuperAdmin y 7 Admin con Administrador.
- **DATOS**: `INSERT INTO mes_roles (company_id, key, name, description, permissions, is_system) VALUES (NULL, 'master', 'Master', 'Control total de la plataforma', <todas las áreas en admin>, TRUE) ON CONFLICT DO NOTHING` → role_id 19.
- **DATOS**: `UPDATE mes_users SET role_id = 19 WHERE user_id = 1 AND email = …` (`role` sigue en SuperAdmin).
- Deshacer: `UPDATE mes_users SET role_id = 1 WHERE user_id = 1; DELETE FROM mes_roles WHERE key = 'master' AND company_id IS NULL;`

## 2026-12-04 — Tema general por usuario (`mes_users.preferences`)

- **ESQUEMA** (aditivo): `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS preferences JSONB` (también en `assets/db/indices.sql`).
- **LECTURA**: `information_schema.columns` → `preferences` jsonb. Ningún usuario la tiene llena todavía.

## 2026-12-04 — Fórmulas con interruptor (`mes_sensors.formula_enabled`)

- **LECTURA**: `information_schema.columns` de `mes_sensors` (10 columnas; `formula` text).
- **ESQUEMA** (aditivo): `ALTER TABLE mes_sensors ADD COLUMN IF NOT EXISTS formula_enabled BOOLEAN NOT NULL DEFAULT TRUE` (también en `assets/db/indices.sql`).
- **LECTURA**: sensores con fórmula → 2 (275 `sensor_value + 1`, 280 `sensor_value * sensor_value`), ambos habilitados; siguen evaluando igual con el motor nuevo.
- **SIMULADA**: `POST /sensors/formula/test` en proceso (no toca la BD).

## 2026-12-04 — Apariencia de dispositivos, color de sensores e icono de organizaciones

- **LECTURA**: `information_schema.columns` de `mes_machines`, `mes_sensors`, `mes_organizations`, `mes_users`, `mes_companies`.
- **ESQUEMA** (aditivo, también en `assets/db/indices.sql`):
  - `ALTER TABLE mes_machines ADD COLUMN IF NOT EXISTS icon TEXT, ADD COLUMN IF NOT EXISTS image TEXT, ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION`
  - `ALTER TABLE mes_sensors ADD COLUMN IF NOT EXISTS color TEXT`
  - `ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS icon TEXT, ADD COLUMN IF NOT EXISTS image TEXT`
- **LECTURA**: `mes_event_rules` (1 regla, organización 12) y `mes_event_logs` (0) para probar la pantalla de Eventos.
- **SIMULADA**: avisos de cambios por WebSocket con un servidor de prueba en memoria (no toca la BD).

## 2026-12-04 — Histórico con varios sensores

- **LECTURA**: `GET /sensorsData/stats` y `GET /sensorsData/exportMulti` solo hacen `SELECT` sobre `mes_sensor_data`, `mes_sensors` y `mes_machines` (agregados por sensor y por lapso). Probados con los 14 sensores de «Planta Demo (prueba)».
- Sin cambios de esquema ni de datos.

## 2026-12-05 — Organizaciones con icono e imagen

- **LECTURA**: `select organization_id, code, name, location, coordinates, icon, length(image) from mes_organizations` — para ver el formato de `coordinates` (hay dos: `(lng,lat)` y `{ "x": lng, "y": lat }`; la app lee ambos) y confirmar que `icon`/`image` existen y están vacías.
- **LECTURA**: `GET /admin/organizations` ahora también trae `icon`, `image` y `coordinates::text`.
- **SIMULADA**: `PUT /admin/organizations/:id` (UPDATE de `name`, `location`, `work_method`, `icon`, `image`) solo se probó contra el backend de pruebas con escrituras bloqueadas: **no se modificó ninguna fila**.
- Sin cambios de esquema.

## 2026-12-05 — KPIs, alertas y fallas

- **LECTURA**: columnas de `mes_alerts`, `mes_failures` y `mes_machines` (`information_schema.columns`) y conteos de alertas por organización y por estado, para definir los KPIs con el esquema real.
- **LECTURA**: `GET /kpis/summary` hace `SELECT` de las máquinas de la organización y de sus alertas (con la falla) que tocan el periodo. Probado con las organizaciones 2 y 13.
- **LECTURA**: `alertsByOrganizations/pendings|finaliced` y `failuresByCompany` desde las páginas nuevas (mismas consultas de antes).
- **SIMULADA**: atender/finalizar/asignar falla y alta/edición/borrado de fallas **no se ejecutaron** (backend de pruebas con escrituras bloqueadas): no se modificó ninguna fila.
- Código: `PUT /failures/:id` excluye la propia fila al buscar nombre repetido (`AND failure_id <> $3`). Sin cambios de esquema.

## 2026-12-05 — Correos con plantilla y contraseñas por enlace

- **ESQUEMA (aplicado)**: `CREATE TABLE IF NOT EXISTS mes_email_templates (…)`, `CREATE TABLE IF NOT EXISTS mes_password_resets (…)` y `CREATE INDEX IF NOT EXISTS idx_password_resets_user`. Texto completo al final de `assets/db/indices.sql`. Aditivo: no toca tablas existentes.
- **LECTURA**: `information_schema` para confirmar que las dos tablas no existían y que quedaron creadas (10 y 7 columnas); columnas de `mes_users`.
- **LECTURA**: usuarios activos por rol y cuántos tienen token de notificaciones (Admin 7/2, Andon 3/1, SuperAdmin 10/3), para ver a quién afecta el filtro por rol.
- **LECTURA**: `GET /email-templates` y la vista previa leen `mes_email_templates` (vacía).
- **Sin datos escritos**: `POST /auth/forgot-password` se probó con un correo inexistente y `POST /auth/reset-password` con un token inválido (no cambian filas). Crear usuario sin contraseña, invitar y guardar plantillas **no se ejecutaron**. Las dos tablas nuevas siguen vacías.

## 2026-12-05 — SCADA de ejemplo actualizado (widget 393)
- **LECTURA**: `SELECT dashboard_id, dashboard_group_id, name, parameters->'scada', parameters->'layout' FROM mes_dashboards WHERE parameters->>'widgetType'='scada'` (solo existe el 393) y `SELECT * FROM mes_sensors WHERE sensor_id BETWEEN 286 AND 298`.
- **DATOS** (scripts `upd-scada.js` y `upd2.js` del asistente): `UPDATE mes_dashboards SET parameters = jsonb_set(parameters, '{scada}', …) WHERE dashboard_id = 393`, dos veces. Cambios en el diagrama: `p2` pasa de bomba a **compresor**; la tarjeta `n2` (presión) se sustituye por el **medidor en línea** `g1` (sensor 294, alarma bajo 5) con tubería nueva `l4` (pulmón → medidor) y texto `x4`; `n1` (flujo) pasa a forma **etiqueta**; tuberías de agua con material Agua y de aire con Acero; alto de la vista 480 → 500. Sin cambios de esquema.

## 2026-12-05 — Planta Demo (org 15): dispositivos, histórico y paros sembrados; SCADA completo
- **LECTURA**: columnas y valores por omisión de `mes_machines`, `mes_sensors`, `mes_alerts`, `mes_sensor_data`; máquinas, sensores y conteo de lecturas y paros de la organización 15 (no tenía paros); catálogo `mes_failures` de la compañía 1; widgets del tablero 32.
- **DATOS** (`node scripts/sembrar-planta-demo.js 15`):
  - `INSERT mes_machines` → **144** «Línea 2 · Llenadora» (`L2-LLE`), **145** «Servicios · Caldera» (`SRV-CAL`), **146** «Servicios · Chiller» (`SRV-CHI`), con ubicación junto a la 142. `UPDATE mes_machines` → ubicación de la **143** (no tenía).
  - `INSERT mes_sensors` → **300–323** (10 de la llenadora, 7 de la caldera, 7 del chiller), `created_by = 'demo'`.
  - `INSERT mes_sensor_data` → 219 208 lecturas simuladas, una cada 5 min desde el 14-nov-2026: 37 028 (máq. 142), 37 028 (143), 60 480 (144), 42 336 (145), 42 336 (146). En los sensores que ya tenían datos solo se rellenó **antes** de su primera lectura.
  - `INSERT mes_alerts` → **422 paros** cerrados (`status = 'completed'`) de los últimos 30 días en las máquinas 142–146, con fallas del catálogo de la compañía 1 (≈18 % programados).
- **DATOS** (en vivo): el simulador corrió desde la PC del asistente con `SIM_ONLY=llenadora,caldera,chiller` (lecturas cada 10 s por `POST /api/sensorsData` en las máquinas 144–146) durante la sesión de trabajo.
- **DATOS** (script `scada-planta.js` del asistente): `UPDATE mes_dashboards SET col_size = '12', parameters = jsonb_set(… '{scada}' …, '{layout}' = {x:0,y:61,w:12,h:16}) WHERE dashboard_id = 393` → diagrama de planta con 54 símbolos y 16 tuberías (agua de proceso, línea 2, vapor, aire comprimido, agua helada, línea 1).
- Para deshacer lo sembrado: borrar `mes_alerts` y `mes_sensor_data` de las máquinas/sensores citados y las máquinas 144–146 con sus sensores 300–323.

- **LECTURA** (2026-12-05, prueba en teléfono): `SELECT user_id, model, length(token), created_at FROM mes_user_push_tokens ORDER BY created_at DESC LIMIT 5` → el teléfono registró su token al iniciar sesión. Sin cambios.

- **DATOS** (2026-12-05, a pedido del usuario): `UPDATE mes_users SET email = '<correo corporativo>' WHERE user_id = 1` → 1 fila; cambia el correo de acceso del usuario 1 (SuperAdmin) del Gmail personal al corporativo. Antes se verificó que el correo nuevo no existía en otra cuenta. Contraseña, rol y permisos sin cambios.

- **LECTURA** (2026-12-05, Eventos): esquema de `mes_event_*`, reglas y bitácora existentes, y frecuencia y duración de la señal «Paro / alarma» (sensor 292) en 48 h para elegir un disparo poco frecuente.
- **DATOS** (2026-12-05, a pedido del usuario): `INSERT mes_event_rules` → regla **3** «Prueba: alarma prolongada en Línea 1» (organización 15, `sendEmail` al correo del usuario 1, sin repetición ni correo de recuperación) e `INSERT mes_event_conditions` → sensor 292 `== 1` con retardo de 30 min (≈6 avisos al día con los datos simulados). Para quitarla: `DELETE FROM mes_event_rules WHERE event_id = 3` (o apagarla en Sensores → Eventos).

## 2026-12-05 — Tableros compartidos por enlace

### LECTURA
- Columnas de `mes_dashboards_group` y `mes_dashboards`; `settings` del tablero 30 y `parameters->appearance/style` de sus widgets (ninguno con apariencia propia); claves con «sensor» dentro de `parameters` (solo `sensors[]` y `sensor_id`); extensiones instaladas y `gen_random_uuid()` disponible.

### ESQUEMA (aditivo, aplicado)
```sql
CREATE TABLE IF NOT EXISTS mes_dashboard_shares (
  share_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dashboard_group_id integer NOT NULL UNIQUE REFERENCES mes_dashboards_group(dashboard_group_id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by integer,
  created_date timestamptz NOT NULL DEFAULT now(),
  updated_date timestamptz NOT NULL DEFAULT now()
);
```

### ESQUEMA (aplicado) — varios enlaces por tablero
```sql
ALTER TABLE mes_dashboard_shares ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE mes_dashboard_shares DROP CONSTRAINT IF EXISTS mes_dashboard_shares_dashboard_group_id_key; -- era «un enlace por tablero»
CREATE INDEX IF NOT EXISTS idx_dashboard_shares_group ON mes_dashboard_shares (dashboard_group_id);
```
Quitar la restricción no borra datos (la tabla tenía 1 fila). Al probar se crearon y eliminaron enlaces de prueba en el tablero 30; queda solo el original.

### DATOS
- Una fila en `mes_dashboard_shares` para el tablero **30** (Planta Demo), creada con `PUT /dashboardsGroup/30/share` al probar: activo, opciones por defecto más `png`. Se quita desde Configuración del tablero → Compartir.

## 2026-12-05 — Revisión y mejora de la ingesta de sensores

- **LECTURA**: columnas, restricciones e índices de `mes_machines`, `mes_sensors`, `mes_sensor_data`; tamaños y uso de índices (`pg_stat_user_indexes`); conteo de tokens y de `(machine_id, var)` repetidos (ninguno); tipo de los valores recientes (todos numéricos). `mes_sensor_data`: ≈3.28 M filas, tabla 483 MB; índices: PK 186 MB, `idx_sensor_data_sensor_datetime` 219 MB, `idx_sensor_data_historical` 100 MB, `idx_sensor_data_sensor_time` 99 MB, `idx_sensor_data_sensor` 55 MB.
- **ESQUEMA (aditivo, aplicado)**:
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS uq_machines_token ON mes_machines (token) WHERE token IS NOT NULL AND token <> '';
  CREATE UNIQUE INDEX IF NOT EXISTS uq_sensors_machine_var ON mes_sensors (machine_id, var);
  ```
- **DATOS (prueba, ya limpiados)**: para probar los cuerpos nuevos se insertaron 4 lecturas en la máquina 144 (`mixer` ×3, `mix_level` ×1 con 42.5) y el lote creó el sensor `no_existe_zz` con 1 lectura. Se borraron las 5 lecturas por `sensor_id` + `date_time` exactos y el sensor de prueba. No queda nada de la prueba.
- **No hecho (no aditivo, lo decide el usuario)**: quitar los índices repetidos de `mes_sensor_data` (`idx_sensor_data_historical` o `idx_sensor_data_sensor_time`, que son idénticos; `idx_sensor_data_sensor`; y elegir entre ASC y DESC). Sugerido, fuera de horas de carga:
  ```sql
  DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_sensor;
  DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_historical;
  -- y, tras confirmar que las consultas de último valor siguen rápidas con el ASC:
  -- DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_sensor_datetime;
  ```

## 2026-12-05 — Contraseña inicial y cambio obligatorio

- **LECTURA**: columnas de `mes_users` y `mes_password_resets`; lista de usuarios (id, rol, activo) para ubicar la cuenta del dueño (usuario 1).
- **ESQUEMA (aditivo, aplicado)**: `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS must_reset boolean NOT NULL DEFAULT false;`
- **DATOS (pedido por el usuario)**: `UPDATE mes_users SET must_reset = true WHERE user_id <> 1 AND must_reset = false;` → 17 usuarios marcados; el usuario 1 queda fuera. Tiene efecto cuando se despliegue el backend de este día. Para revertir: `UPDATE mes_users SET must_reset = false;`
- **DATOS (prueba, ya limpiados)**: se crearon y borraron dos usuarios de prueba (`prueba.*@example.invalid`, ids 21 y 22) con sus enlaces; no queda ninguno.

### LECTURA — consumo de datos (2026-12-05)

- Catálogo: tamaños por tabla (`pg_class`, `pg_total_relation_size`), columnas de `mes_sensor_data`, `mes_sensors`, `mes_machines`, `mes_dashboards`, `mes_dashboards_group`, `mes_organizations`, `mes_users`, `mes_users_org`; índices de `mes_sensor_data` y su tamaño.
- `EXPLAIN ANALYZE` del conteo por sensor (`GROUP BY sensor_id`): ~13 s con recorrido solo de índice (`idx_sensor_data_sensor_time`). Por eso `GET /admin/usage` guarda el resultado 30 min.
- `SELECT created_by, count(*) FROM mes_dashboards GROUP BY 1` (es el `user_id` como texto).
- Prueba de `GET /admin/usage` contra la BD: 1,21 GB en total; `mes_sensor_data` ≈ 3,28 M filas, 1,2 GB con índices (≈ 366 B por lectura; 507 MB de datos + 692 MB de índices).
- Sin escrituras ni DDL.

## 2026-12-06 — Eventos: notificación en la app

### LECTURA
- `mes_event_rules` (id, organización, nombre, `actions`) y conteo de disparos en `mes_event_logs` (24 h y 7 días); columnas de `mes_event_logs`; nombre de sensor y máquina de una condición.

### DATOS — `mes_event_rules.actions.sendPush = true` en las 3 reglas existentes
```sql
update mes_event_rules
set actions = jsonb_set(coalesce(actions::jsonb,'{}'::jsonb), '{sendPush}', 'true'::jsonb)
where coalesce(actions::jsonb->>'sendPush','') <> 'true';
```
Filas: 1 («1», org 12), 2 («Temperatura alta», org 15), 3 («Prueba: alarma prolongada en Línea 1», org 15). Sin cambio de esquema: es una clave nueva dentro del JSON.
Revertir: `update mes_event_rules set actions = actions::jsonb - 'sendPush' where event_id in (1,2,3);`

## 2026-12-07 — Eventos: se quita la notificación de prueba

### DATOS — se retira `sendPush` de las 3 reglas (a pedido del usuario, ya probado)
```sql
update mes_event_rules set actions = actions::jsonb - 'sendPush' where event_id in (1,2,3);
```
Filas: 1, 2 y 3 quedan sin la clave `sendPush` (no mandan notificación a la app). Correo y demás acciones sin cambio. Para activarla de nuevo: interruptor «Notificación en la app» en el editor del evento.

## 2026-12-07 — Identificador público de tablero y pruebas de compartir

### LECTURA
- Columnas e índices de `mes_dashboards_group`; conteo (14 filas) y versión de PostgreSQL (16.14). `settings` del tablero 31 (revisión de contraste). Conteo de `mes_dashboard_shares` por tablero.

### DDL (aditivo)
```sql
alter table mes_dashboards_group add column if not exists public_id text not null
  default ('t' || substr(md5(gen_random_uuid()::text), 1, 9));
create unique index if not exists ux_dashboards_group_public_id on mes_dashboards_group (public_id);
```
Las 14 filas existentes quedaron con su `public_id` (el valor por defecto se evalúa por fila). Revertir: `drop index ux_dashboards_group_public_id; alter table mes_dashboards_group drop column public_id;`

### DATOS (prueba, sin rastro)
- Enlace compartido «Enlace 1» creado y editado en el tablero 32 desde la interfaz de prueba, y borrado después:
  `delete from mes_dashboard_shares where dashboard_group_id = 32 and name = 'Enlace 1' and created_date > now() - interval '15 minutes'` (1 fila).

## 2026-12-07 — Todos los tableros al formato nuevo (sin borde, compactos)

### LECTURA
- `mes_dashboards_group` (versión, `settings`), `mes_dashboards` (tipo, layout, `col_size`, `border_flag`, máquinas de cada widget), `mes_machines` (nombres), `mes_users_org` (qué usuarios ven cada organización, para la sesión de prueba), columnas de `mes_dashboards` y `mes_dashboard_backups`.

### DATOS (a pedido del usuario; sin cambio de esquema)
Los 14 tableros, cada uno en una transacción y con respaldo previo en `mes_dashboard_backups` (`reason = 'reorganizar-2026-12-07'`, `backup_id` 3 a 16; el `payload` guarda versión, `settings` y todos los widgets):
- `mes_dashboards_group`: `version = 2`; `settings.style.borderWidth = 0` (y en `styleDark` cuando existía), sin `borderColor`. Los que no tenían estilo (14, 15, 17, 18, 19, 22, 23, 25, 26) quedan con tarjeta suave (`radius 12`, sombra suave, `padding 8`) y `appearance = { theme: auto, headerStyle: none, titleAlign: left }`.
- `mes_dashboards`: `border_flag = 'N'`, `parameters.layout` nuevo (más chico y acomodado por filas), `col_size` e `index` acordes, `updated_by = 'reorganizar-2026-12-07'`. 7, 14, 15, 17, 18, 19, 20, 22 y 23 se acomodaron a mano (medidores 2×5, gráficas a lo ancho, pares termómetro + gráfica, bloques por máquina en 20 y 22); 30 y 32 solo bajaron el alto de cada fila; 31 conserva su acomodo.
- Widgets nuevos (`created_by = 'reorganizar-2026-12-07'`): 7 banners (14, 15, 18, 19, 20, 22, 23) y 16 separadores (7: 2, 18: 2, 20: 5, 22: 5, 23: 2; por sección o por máquina).
- Ajuste posterior en el 20: en tres máquinas los dos números van apilados (4×3) junto a los medidores (2×6).

Revertir un tablero: Configuración del tablero → respaldos → restaurar (regresa `parameters`, `col_size`, `index`, sección y versión), y además
`delete from mes_dashboards where created_by = 'reorganizar-2026-12-07' and dashboard_group_id = <id>;` y
`update mes_dashboards_group set settings = (select payload->'settings' from mes_dashboard_backups where backup_id = <n>) where dashboard_group_id = <id>;`

## 2026-12-07 — Tableros con el asistente (lecturas y prueba)

- Lecturas: ejemplo de `parameters` por tipo (tableros 31 y 32), `settings` de 31 y 32, `column_default` de `mes_dashboards_group.version`, máquinas y sensores de la organización 15, `mes_settings` con `AI_FLAG` (sin filas). `mes_ai_credentials` **no existe** en esta base.
- Sin DDL.
- Datos de prueba: se crearon por la app los tableros 33 y 34 («PRUEBA IA (borrar)», 11 widgets cada uno, organización 15) y se borraron por la app (`DELETE /dashboardsGroup/:id`). Comprobado: 0 tableros y 0 widgets con id de tablero > 32.

## 2026-12-07 — Tablas del asistente de IA (DDL aditivo, aplicado)

- Lectura previa: no había tablas `mes_ai%`, ni vistas `v_%`, ni el rol `condor_ai_ro`; `mes_companies` existe.
- DDL aplicado en una transacción, tal cual `assets/db/ai_credentials.sql`, `ai_audit.sql` y `ai_report_schedules.sql`, **sin** sus líneas `REVOKE … FROM condor_ai_ro` (el rol no existe; al crearlo no tendrá permisos sobre estas tablas mientras no se le den).
- Resultado: `mes_ai_credentials` (14 columnas), `mes_ai_audit` (10), `mes_ai_report_schedules` (12), con sus índices. Las tres vacías.
- No aplicado: `vistas_bot.sql` (8 vistas), el rol de solo lectura ni `ai_flag.sql` (dato por compañía; lo pone la pantalla al encender el asistente).

- 2026-12-07 · Datos de prueba: por la app se crearon los tableros 36 y 37 («PRUEBA REORG (borrar)», 4 widgets de contenido, organización 15), se reorganizaron/deshicieron (`PUT /dashboards/layout`, `import`, `DELETE /dashboards/:id`) y se borraron por la app. Lectura de comprobación: `SELECT dashboard_group_id FROM mes_dashboards_group WHERE dashboard_group_id >= 35` → 0 filas. Sin DDL. Lectura: restricciones de `mes_ai_credentials` (`pg_constraint`) → sin CHECK sobre `provider`; `anthropic` no necesita cambio de esquema.

## 2026-12-07 — Vista previa de tableros (solo lecturas)

- Lecturas: columnas de `mes_dashboards` (`information_schema.columns`); conteo de widgets por tablero; `parameters` de algunos widgets del tablero 30; llaves de `mes_dashboards_group.settings` y `settings->'style'`/`appearance` de los tableros 22, 30 y 32. Para decidir qué devuelve `GET /dashboardsGroup/previews`.
- Sin DDL ni cambios de datos.

## 2026-12-07 — Actividad, equipos y tema de usuarios (DDL aditivo, aplicado)

- Lecturas: columnas de `mes_users`, `mes_companies` y `mes_user_push_tokens`. Usuarios con rol `master` y sus `preferences`. Tokens de notificaciones por usuario y modelo (sin mostrar los tokens).
- DDL:
  - `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS created_at timestamptz, last_login_at timestamptz, last_seen_at timestamptz, login_count integer NOT NULL DEFAULT 0, password_changed_at timestamptz`.
  - `ALTER TABLE mes_companies ADD COLUMN IF NOT EXISTS default_preferences jsonb`.
  - `CREATE TABLE IF NOT EXISTS mes_user_devices (id serial PK, user_id FK mes_users ON DELETE CASCADE, device_key, platform, model, manufacturer, os, app_version, browser, first_seen, last_seen, login_count, UNIQUE(user_id, device_key))`.
- Datos de prueba, ya revertidos:
  - Tema del usuario 24 → `preferences = NULL`.
  - Tema por defecto de la compañía 1 → `NULL`.
  - Un equipo del navegador de pruebas (usuario 1) → borrado.
- Quedó del arnés: `last_seen_at` del usuario 1.

## 2026-12-07 — Prueba de respaldos de tablero

- Lectura: tableros con `version = 2` y conteo de respaldos; widgets de los tableros 26, 30, 31, 32.
- Datos de prueba (tablero 31, widget 337): respaldo #19 (edit), `parameters.layout.x` 0 → 9, restaurar #19 (regresó a 0, creó #20 before-restore). Tablero 26: respaldo #18.
- Revertido: `DELETE FROM mes_dashboard_backups WHERE backup_id IN (18,19,20)`. Sin DDL.

## 2026-12-07 — Sesiones de usuario

- Lectura: `login_count` y equipos de brando.rubio (usuario 1); tablas `mes_user%`.
- DDL (aditivo): `CREATE TABLE mes_user_sessions (session_id text PK, user_id → mes_users ON DELETE CASCADE, device_key, platform, os, browser, model, app_version, ip, user_agent, created_at, last_seen, expires_at, revoked_at, revoked_by, revoked_reason)` e índice `mes_user_sessions_user_idx (user_id, revoked_at)`.
- Datos: borrados 26 equipos del usuario 1 en `mes_user_devices` (Chrome 158 del navegador de pruebas, 2026-12-08 00:56–01:38 UTC); queda el #5.
- Pruebas: 4 sesiones de prueba (user_agent `prueba-arnes`) creadas, cerradas y borradas.

## 2026-12-07 — Consulta: sensor con más lecturas

- Lectura: `count(*)` por sensor en `mes_sensor_data` (el mayor, 293, con ~41 mil) para probar el tope del dato crudo. Sin cambios.

## 2026-12-07 — Prueba de sesiones por inactividad

- Datos de prueba (user_agent `prueba-arnes`, usuario 1): sesiones con `last_seen` de 49 h y 47 h, dos ligadas a un equipo ficticio y una al equipo #5; cerradas y borradas (`DELETE … WHERE user_agent = 'prueba-arnes'`). Sin DDL.

## 2026-12-07 — Prueba de texto de sesiones

- Sesión de prueba `prueba-arnes-4` (usuario 1) creada y borrada. Sin DDL.

## 2026-12-08 — Tablero 32 «Catálogo de widgets» reorganizado (todos los tipos y variantes)

- Lecturas: `mes_dashboards_group` (public_id → 32), `mes_dashboards` del grupo 32, `mes_sensors`/`mes_machines` de la organización 15 y rangos de `mes_sensor_data` del último día (máquinas 142–143 con datos vivos; 144–146 sin datos desde el 2026-12-05).
- Respaldo previo: `mes_dashboard_backups` #21 (reason `edit`, 32 widgets).
- Datos (una transacción, script del arnés `catalogo32.js`): 32 widgets existentes con nueva posición (`parameters.layout`, `index`, `col_size`); 29 nuevos: KPI (disponibilidad, paros), métrica, contador «Suma 1 por dato», gráficas (barras, escalón, punteada, con puntos), mapa de calor frío, gauge carátula y «Un color», termómetro plano y carátula, tanque cilindro/circular/plano, barra horizontal con meta, On/Off piloto/icono/etiqueta, separadores «Control» y «Planta», **Entrada de valor** ×2, interruptor, textos aviso/pasos y reloj LCD. Rango de Velocidad (sensor 287) en 0–150 en métrica e indicador.
- Ajuste: `placeholder` = «Nuevo valor» en los 2 widgets `input` (498, 499).
- Para revertir: restaurar el respaldo #21 desde «Restaurar copia» del tablero.

## 2026-12-08 — Prueba de logo y coordenadas en la organización 15 (DEMO), revertida

- Lecturas: columnas de `mes_organizations` (ya tiene `icon`, `image`, `coordinates` texto) y sus filas (código, nombre, coordenadas, tamaño de imagen).
- Escrituras de prueba desde el arnés (org 15 «Planta Demo (prueba)»): `PUT /admin/organizations/15 {coordinates}` → `(-99.65,19.29)`; guardado desde Registros (`PUT /organizations/15`, mismos datos) y logo de prueba (`PUT /admin/organizations/15 {image}`, 10 770 caracteres).
- Revertido: `UPDATE mes_organizations SET image = NULL, icon = NULL, coordinates = NULL WHERE organization_id = 15` (quedó como estaba: «Simulador», PROCESOS, sin coordenadas ni imagen).
- Sin cambios de esquema.

## 2026-12-08 — Solicitudes de acceso: esquema, dueños y pruebas (borradas)

- Lecturas: columnas de `mes_users`, `mes_companies`, `mes_organizations`, `mes_users_org`, `mes_roles` (administrador = 1, master = 19).
- DDL aplicado (aditivo, en `assets/db/indices.sql`): `ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS platform_role TEXT`; `CREATE TABLE IF NOT EXISTS mes_access_requests (...)`; índices `mes_access_requests_email_idx` (lower(email)) y `mes_access_requests_status_idx` (status, created_at DESC).
- Datos: `UPDATE mes_users SET platform_role='owner' WHERE role_id=19 AND enabled_flag='Y'` → usuarios 1 y 2.
- Pruebas desde el arnés (sin correo real, push simulado): solicitud #1 (borrada); solicitud #2 aprobada → compañía 5, organización 16 `PLANTA_NORTE`, usuario 25 y su enlace de invitación.
- Prueba de «unir a existente» y «compañía propia»: solicitudes #3 y #4 insertadas directo como `pending` (correos `@example.com`). #3 unida a la organización 6 (compañía 3 «AO») con rol Visualizador → usuario 26; #4 compañía propia → compañía 6, organización 17, usuario 27. Lecturas: `mes_roles`, compañías y organizaciones de las compañías 3 y 4.
- Borrado: `mes_password_resets`, `mes_users_org` y `mes_users` de 26 y 27; organización 17; compañía 6; solicitudes 3 y 4.
- Borrado de pruebas: `mes_password_resets` del usuario 25, `mes_users_org` y `mes_users` 25, organización 16, compañía 5 y solicitud 2. `mes_access_requests` quedó vacía.

## 2026-12-08 — Lentitud de widgets: mediciones y ANALYZE

- Lecturas: consultas del tablero 32 (catálogo) medidas una por una y en paralelo (series, mapas de calor, últimos valores de 38 sensores); `EXPLAIN (ANALYZE, BUFFERS)` del mapa de calor (sensor 294, 42 654 lecturas: 812 ms, ordenamiento en disco); `pg_indexes`, `pg_stat_user_indexes`, `pg_stat_user_tables` de `mes_sensor_data` (2.9 M filas, 1160 MB); `SHOW work_mem` (1654 kB); índices y conteo de `mes_alerts` (975).
- Mantenimiento: `ANALYZE mes_sensor_data` (sin DDL ni cambio de datos; tenía 136 mil cambios desde el último análisis automático, 2026-12-07).
- Hallazgo (sin aplicar): índices repetidos en `mes_sensor_data`, ver `pendientes.md`.

## 2026-12-08 — Índices repetidos de mes_sensor_data quitados (con visto bueno)

- Antes: `pg_index` de `mes_sensor_data` (5 índices, todos válidos); tamaño total 1160 MB.
- DDL (uno por uno, fuera de transacción): `DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_historical`; `… idx_sensor_data_sensor_datetime`; `… idx_sensor_data_sensor`.
- Después: quedan `mes_sensor_data_pkey` (186 MB) e `idx_sensor_data_sensor_time` (108 MB); total 777 MB.
- Verificación: `EXPLAIN ANALYZE` del último valor (Index Scan Backward, 1.2 ms), de un `DELETE … WHERE sensor_id = -1` (usa el índice, 1.5 ms, sin filas) y de series por minuto (0.9 y 81 ms); las 13 consultas del tablero 32 con tiempos iguales.
- Para revertir: `CREATE INDEX CONCURRENTLY idx_sensor_data_sensor_datetime ON mes_sensor_data (sensor_id, date_time DESC)` (y los otros si hicieran falta).

## 2026-12-08 — Consumo por periodo: mediciones y VACUUM

- Lecturas: sensores por compañía y planta; `EXPLAIN ANALYZE` de conteos por sensor y día (30 días de la compañía 1: 833 mil lecturas, 6.2 s con 366 mil visitas a la tabla; tras VACUUM 5.2 s con 818) y del conteo histórico por sensor (15 s; por sensor y día 23–42 s, se descartó juntarlos).
- Mantenimiento: `VACUUM (ANALYZE) mes_sensor_data` (sin DDL ni cambio de datos).
- Pruebas de `GET /admin/usage/traffic` (solo lectura) con 7, 30 y 1–2 días y con otra compañía.

## 2026-12-09 — Eventos: columna threshold_max y operadores de rango

- Lecturas: columnas de `mes_event_conditions`, operadores en uso (`>` ×2, `==` ×1), reglas existentes (1, 2, 3) y `pg_get_constraintdef` de `mes_event_conditions_operator_check`.
- DDL (aditivo): `ALTER TABLE mes_event_conditions ADD COLUMN IF NOT EXISTS threshold_max numeric NULL`.
- DDL (en una transacción): `DROP CONSTRAINT mes_event_conditions_operator_check` y se vuelve a crear con `between` y `outside` además de los 6 de antes. Ningún dato cambia.
- Datos de prueba: regla 5 «Prueba rango (borrar)» en la org 15, **en pausa**, creada desde el formulario y borrada al terminar (con sus 2 condiciones). Un intento previo falló por la restricción (sin filas guardadas).
- Para revertir: `ALTER TABLE mes_event_conditions DROP COLUMN threshold_max` y volver a la restricción de 6 operadores (antes, cambiar o borrar las condiciones con rango).

## 2026-12-10 — Conector MCP: tabla de tokens, permiso «ai» y vistas del bot

- Lecturas: `to_regclass('mes_mcp_tokens')` (no existía), `mes_roles` (7 plantillas), roles por usuario, columnas de `mes_ai_audit` y `mes_users`, `pg_views` (sin vistas `v_*`), roles `condor%` (ninguno).
- DDL (aditivo): `CREATE TABLE mes_mcp_tokens` y dos índices (`assets/db/mcp_tokens.sql`).
- DDL (aditivo, una transacción): `assets/db/vistas_bot.sql` completo: 8 vistas `CREATE OR REPLACE VIEW` + comentarios. Solo lectura; ningún dato cambia.
- Dato: `UPDATE mes_roles SET permissions = permissions || '{"ai":"view"}'` en las plantillas `master` (19) y `administrador` (1).
- Prueba (datos que se quitaron): fila `MCP_FLAG` de la compañía 1 creada y dejada en `'false'`; token 1 «Prueba MCP (borrar)» creado, revocado y borrado. Quedan 8 renglones `[MCP] …` en `mes_ai_audit` (bitácora de esas llamadas).
- Para revertir: `DROP TABLE mes_mcp_tokens`; `UPDATE mes_roles SET permissions = permissions - 'ai'`; las vistas con `DROP VIEW v_…` (el chat las necesita).

## 2026-12-11 — Conector MCP: cupo diario

- Lecturas: columnas y filas de `mes_mcp_tokens` (1 activa, la del usuario), `mes_settings` `MCP_FLAG`/`MCP_DAILY_LIMIT` (compañía 1 en `true`, sin límite propio).
- DDL (aditivo): `assets/db/mcp_tokens_cupo.sql` — `ADD COLUMN IF NOT EXISTS calls_day date`, `calls_count int NOT NULL DEFAULT 0`, `daily_limit int`.
- Prueba (dato que se quitó): token 3 «Prueba cupo (borrar)» (usuario 1, compañía 1, límite 3 → 20) con 4 llamadas `turno_vigente`; borrado al terminar. Quedan 3 renglones `[MCP] turno_vigente` en `mes_ai_audit`. La conexión real (token 2) no se tocó.
- Para revertir: `ALTER TABLE mes_mcp_tokens DROP COLUMN calls_day, DROP COLUMN calls_count, DROP COLUMN daily_limit`.

## 2026-12-12 — Iconos del dispositivo 148 (SEEED)

- Lectura: `mes_machines` por token → máquina 148 «SEEED» (org 15); sus 7 sensores (creados por `Auto`) tenían `help-outline`. Rangos de valores por variable para elegir el icono.
- Dato (a pedido del usuario): `UPDATE mes_sensors SET icon, updated_date, updated_by = 'Claude (iconos)'` en machine_id 148, solo donde `icon = 'help-outline'`: luz → `sunny-outline`, sonido → `volume-high-outline`, accel_x/y/z → `mes-vibration`, pantalla → `power-outline`, intervalo → `timer-outline` (7 filas).
- Sin cambios de esquema.

## Pendiente en la BD
Nada pendiente al 2026-12-04. (El índice `idx_sensor_data_sensor_time` y las tablas `mes_event_*` ya existían.)
