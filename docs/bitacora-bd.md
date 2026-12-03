# Bitácora de operaciones en la BD

Registro de **toda** operación hecha por el asistente contra la BD (Render Postgres `mes_kj12`, la del `.env`, que también usa el backend desplegado). Una entrada por sesión de trabajo, la más reciente arriba.

Tipos: **LECTURA** (SELECT / catálogo) · **ESQUEMA** (DDL) · **DATOS** (INSERT/UPDATE/DELETE) · **SIMULADA** (prueba con BD falsa, no toca la BD).

Reglas: solo DDL aditivo sin confirmación; nada destructivo sin preguntar; cada DDL se copia también en `assets/db/indices.sql` y en el [CHANGELOG](CHANGELOG.md).

---

## 2026-12-03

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

---

## Pendiente en la BD
Nada pendiente al 2026-12-03. (El índice `idx_sensor_data_sensor_time` y las tablas `mes_event_*` ya existían.)
