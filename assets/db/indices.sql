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

-- Pendiente de aplicar en Render: módulo de Eventos (reglas de alerta por sensor).
-- Ver el CREATE TABLE de MES_EVENT_RULES / MES_EVENT_CONDITIONS / MES_EVENT_ACTIVE_STATES /
-- MES_EVENT_LOGS en tables.sql. Reemplaza al MES_EVENTS anterior, que nunca se aplicó.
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

/**********************/
/*** Roles y permisos por área — fase 1, 2026-12-04 (YA APLICADO en Render; plantillas con scripts/db/apply-roles.js) ***/
CREATE TABLE IF NOT EXISTS mes_roles (
    role_id SERIAL PRIMARY KEY,
    company_id INTEGER REFERENCES mes_companies(company_id) ON DELETE CASCADE, -- NULL = plantilla del sistema
    key TEXT,                                   -- plantillas: administrador, admin_tableros, operador, visualizador, andon, integrador
    name TEXT NOT NULL,
    description TEXT,
    permissions JSONB NOT NULL DEFAULT '{}',    -- { "dashboards": "admin", "control": "edit", ... } (none|view|edit|admin)
    dashboards INTEGER[],                       -- NULL = todos; lista = solo esos dashboard_group_id
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    created_by INTEGER,
    created_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_date TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mes_roles_company_name ON mes_roles (COALESCE(company_id, 0), lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS ux_mes_roles_system_key ON mes_roles (key) WHERE company_id IS NULL;
ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS role_id INTEGER REFERENCES mes_roles(role_id) ON DELETE SET NULL;
ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS dashboards INTEGER[]; -- NULL = los del rol; lista = recorta más
ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS permissions JSONB; -- 2026-12-04 (YA APLICADO): ajustes del usuario sobre su rol, p. ej. {"dashboards":"edit"}; NULL = solo el rol
ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS preferences JSONB; -- 2026-12-04 (YA APLICADO): tema general del usuario {theme, mode, dashboards}
ALTER TABLE mes_sensors ADD COLUMN IF NOT EXISTS formula_enabled BOOLEAN NOT NULL DEFAULT TRUE; -- 2026-12-04 (YA APLICADO): FALSE = la fórmula queda guardada pero no se aplica
-- 2026-12-04 (YA APLICADO): apariencia y ubicación de dispositivos, color de sensores, icono/imagen de organizaciones
ALTER TABLE mes_machines ADD COLUMN IF NOT EXISTS icon TEXT, ADD COLUMN IF NOT EXISTS image TEXT, ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION; -- image = data URL reducida (≤150 KB)
ALTER TABLE mes_sensors ADD COLUMN IF NOT EXISTS color TEXT; -- #rrggbb; NULL = color del tema
ALTER TABLE mes_organizations ADD COLUMN IF NOT EXISTS icon TEXT, ADD COLUMN IF NOT EXISTS image TEXT;
-- 2026-12-05 (YA APLICADO): redacción de correos por compañía y enlaces de un solo uso para contraseñas
CREATE TABLE IF NOT EXISTS mes_email_templates (template_id SERIAL PRIMARY KEY, company_id INTEGER NOT NULL, key TEXT NOT NULL, subject TEXT, title TEXT, body TEXT, button TEXT, accent TEXT, updated_by INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (company_id, key)); -- campo NULL = redacción de omisión (lib/mail_templates.js)
CREATE TABLE IF NOT EXISTS mes_password_resets (reset_id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'reset', expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()); -- solo el hash (sha256) del token; kind = reset | invite
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON mes_password_resets (user_id);

-- 2026-12-07: identificador público del tablero (lo que se ve en /dashboard/<public_id>)
ALTER TABLE mes_dashboards_group ADD COLUMN IF NOT EXISTS public_id TEXT NOT NULL DEFAULT ('t' || substr(md5(gen_random_uuid()::text), 1, 9));
CREATE UNIQUE INDEX IF NOT EXISTS ux_dashboards_group_public_id ON mes_dashboards_group (public_id);

-- 2026-12-08: solicitudes de acceso (registro público con aprobación) y marca de plataforma
ALTER TABLE mes_users ADD COLUMN IF NOT EXISTS platform_role TEXT;  -- 'owner' = recibe y aprueba solicitudes de acceso
CREATE TABLE IF NOT EXISTS mes_access_requests (
    request_id         SERIAL PRIMARY KEY,
    name               TEXT NOT NULL,
    email              TEXT NOT NULL,
    phone              TEXT,
    company_name       TEXT NOT NULL,
    organization_name  TEXT NOT NULL,
    notes              TEXT,
    status             TEXT NOT NULL DEFAULT 'unconfirmed',  -- unconfirmed | pending | approved | rejected
    confirm_hash       TEXT,
    confirm_expires_at TIMESTAMPTZ,
    confirmed_at       TIMESTAMPTZ,
    reviewed_by        INTEGER,
    reviewed_at        TIMESTAMPTZ,
    review_note        TEXT,
    company_id         INTEGER,
    organization_id    INTEGER,
    user_id            INTEGER,
    ip                 TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mes_access_requests_email_idx ON mes_access_requests (lower(email));
CREATE INDEX IF NOT EXISTS mes_access_requests_status_idx ON mes_access_requests (status, created_at DESC);

/**********************/
/*** Índices repetidos en mes_sensor_data — APLICADO en Render 2026-12-08 ***/
-- Los tres eran iguales o los cubre idx_sensor_data_sensor_time (sensor_id, date_time). ~380 MB menos y una
-- escritura de índice menos ×3 por lectura. Uno por uno, fuera de transacción.
DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_historical;
DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_sensor_datetime;
DROP INDEX CONCURRENTLY IF EXISTS idx_sensor_data_sensor;

-- 2026-12-09 · Eventos: rangos «entre» y «fuera de». YA APLICADO en Render.
ALTER TABLE mes_event_conditions ADD COLUMN IF NOT EXISTS threshold_max numeric NULL;
BEGIN;
ALTER TABLE mes_event_conditions DROP CONSTRAINT mes_event_conditions_operator_check;
ALTER TABLE mes_event_conditions ADD CONSTRAINT mes_event_conditions_operator_check
    CHECK (operator IN ('>','<','>=','<=','==','!=','between','outside'));
COMMIT;
