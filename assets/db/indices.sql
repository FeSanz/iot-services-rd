--Asignar secuencia de indices según el último
SELECT setval(
  pg_get_serial_sequence('mes_sensor_data', 'sensor_data_id'),
  (SELECT MAX(sensor_data_id) FROM mes_sensor_data)
);

--Consultar la secuencia actual de inidices de la tabla
SELECT last_value FROM mes_sensor_data_sensor_data_id_seq;

/*** Modificaciones ***/
ALTER TABLE MES_DASHBOARDS
ADD COLUMN BORDER_FLAG CHAR(1) DEFAULT 'Y';

/**********************/
/*** Rendimiento de consultas por rango de tiempo (plan dashboards, Fase 1) ***/
-- Pendiente de aplicar en Render. CONCURRENTLY no bloquea inserciones; NO correr dentro de una transacción.
-- Acelera sensorData, sensorsLatest, sensorsData, sensorsDataHM y export (todas filtran sensor_id + date_time).
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sensor_data_sensor_time
    ON mes_sensor_data (sensor_id, date_time DESC);
-- Verificar al terminar (indisvalid debe ser true; si falló, DROP INDEX CONCURRENTLY y reintentar):
-- SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid = 'idx_sensor_data_sensor_time'::regclass;


-- 2026-12-03 · Dashboards: ajustes generales de apariencia por organización (aditivo, no afecta lo existente)
ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS dashboard_settings JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 2026-12-03 · Dashboards: imágenes de widgets (Banner, Imagen). Aditivo.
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

-- 2026-12-03 · Dashboards: estilo personalizado por tablero (apariencia + propiedades de estilo validadas). Aditivo. APLICADO.
ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 2026-12-03 · Dashboards Fase 4 (secciones) y Fase 7 (versión + respaldos). Aditivo. APLICADO.
CREATE TABLE IF NOT EXISTS mes_dashboard_sections (
    section_id SERIAL PRIMARY KEY,
    dashboard_group_id INT NOT NULL REFERENCES mes_dashboards_group(dashboard_group_id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    index INT NOT NULL DEFAULT 0,
    collapsed BOOLEAN NOT NULL DEFAULT false,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by TEXT,
    created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_dashboard_sections_group ON mes_dashboard_sections (dashboard_group_id);
ALTER TABLE mes_dashboards ADD COLUMN IF NOT EXISTS section_id INT REFERENCES mes_dashboard_sections(section_id) ON DELETE SET NULL;
ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS version INT;
CREATE TABLE IF NOT EXISTS mes_dashboard_backups (
    backup_id SERIAL PRIMARY KEY,
    dashboard_group_id INT NOT NULL REFERENCES mes_dashboards_group(dashboard_group_id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_by TEXT,
    created_date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_dashboard_backups_group ON mes_dashboard_backups (dashboard_group_id);

/**********************/
/*** Widgets de control: registro de comandos — 2026-12-03 (YA APLICADO en Render) ***/
CREATE TABLE IF NOT EXISTS mes_control_commands (
    command_id SERIAL PRIMARY KEY,
    dashboard_id INTEGER,
    sensor_id INTEGER NOT NULL,
    machine_id INTEGER NOT NULL,
    organization_id INTEGER,
    user_id INTEGER NOT NULL,
    user_name TEXT,
    widget_type TEXT NOT NULL,
    value NUMERIC NOT NULL,
    topic TEXT NOT NULL,
    published_local BOOLEAN NOT NULL DEFAULT FALSE,
    published_external BOOLEAN NOT NULL DEFAULT FALSE,
    created_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_control_commands_sensor ON mes_control_commands (sensor_id, created_date DESC);
