/**
 * Duplicar e importar tableros (Fase 6 del plan de dashboards). Sin cambios de esquema.
 *
 *   POST /api/dashboardsGroup/:id/duplicate   body: { name? }
 *     Copia el tablero (nombre, descripción, organización, settings, versión y secciones) y todos sus widgets
 *     (parameters con layout, date_range, col_size, color, border_flag) en una transacción.
 *     → { errorsExistFlag:false, group: { dashboard_group_id, group_name, organization_id }, widgets: n }
 *
 *   POST /api/dashboardsGroup/:id/import      body: { widgets: [{ name, color, borderFlag, dateRange, colSize, parameters }] }
 *     Agrega los widgets de un archivo exportado al tablero :id, en una transacción (todos o ninguno).
 *     El remapeo de sensores y la posición (parameters.layout) los resuelve el front.
 *     → { errorsExistFlag:false, created: n }
 *
 * Acceso: el usuario debe pertenecer a la organización del tablero (mes_users_org).
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission, requireDashboardScope } = require('../../middleware/permissions');
const pool = require('../../database/pool');

const MAX_WIDGETS = 200;
const MAX_PARAMS_BYTES = 64 * 1024;
const COLS = 12;
const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const int = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);

/** Valida y limpia un widget importado; null si no es válido. Exportado para pruebas. */
function normalizeImportWidget(w) {
    if (!w || typeof w !== 'object') return null;
    const p = w.parameters;
    if (!p || typeof p !== 'object' || Array.isArray(p) || typeof p.widgetType !== 'string' || !p.widgetType) return null;
    const json = JSON.stringify(p);
    if (json.length > MAX_PARAMS_BYTES) return null;
    const parameters = JSON.parse(json);
    if (parameters.layout && typeof parameters.layout === 'object') {
        const l = parameters.layout;
        const ww = clamp(int(l.w, 4), 1, COLS);
        parameters.layout = { x: clamp(int(l.x, 0), 0, COLS - ww), y: clamp(int(l.y, 0), 0, 5000), w: ww, h: clamp(int(l.h, 6), 1, 48) };
    } else delete parameters.layout;
    const colSize = Number(w.colSize);
    return {
        name: String(w.name ?? '').slice(0, 200),
        color: typeof w.color === 'string' ? w.color.slice(0, 40) : null,
        border_flag: w.borderFlag === 'Y' ? 'Y' : 'N',
        date_range: typeof w.dateRange === 'string' && w.dateRange ? w.dateRange.slice(0, 40) : null,
        col_size: Number.isFinite(colSize) ? clamp(colSize, 1, COLS) : (parameters.layout?.w ?? 4),
        parameters,
    };
}

/** organization_id del tablero si el usuario tiene acceso; null = no existe; false = sin acceso. */
async function groupForUser(client, groupId, userId) {
    const r = await client.query(
        `SELECT g.*, EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id) AS allowed
           FROM mes_dashboards_group g WHERE g.dashboard_group_id = $1`, [groupId, userId]);
    if (r.rows.length === 0) return null;
    return r.rows[0].allowed ? r.rows[0] : false;
}

function guard(req, res) {
    const userId = req.user?.user_id || req.user?.userId;
    const groupId = parseId(req.params.id);
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return null; }
    if (groupId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Tablero inválido' }); return null; }
    return { userId, groupId };
}

router.post('/dashboardsGroup/:id/duplicate', authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id'), async (req, res) => {
    const g = guard(req, res); if (!g) return;
    const client = await pool.connect();
    try {
        const group = await groupForUser(client, g.groupId, g.userId);
        if (group === null) return res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' });
        if (group === false) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' });
        const name = (typeof req.body?.name === 'string' && req.body.name.trim()) ? req.body.name.trim().slice(0, 200) : `${group.name} (copia)`;

        await client.query('BEGIN');
        const idx = await client.query(
            'SELECT COALESCE(MAX(index), 0) + 1 AS next FROM mes_dashboards_group WHERE organization_id = $1', [group.organization_id]);
        const created = await client.query(
            `INSERT INTO mes_dashboards_group (name, description, created_by, created_date, organization_id, index, settings)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4, $5, COALESCE($6::jsonb, '{}'::jsonb))
             RETURNING dashboard_group_id, name AS group_name, organization_id`,
            [name, group.description, g.userId, group.organization_id, idx.rows[0].next, group.settings ? JSON.stringify(group.settings) : null]);
        const newId = created.rows[0].dashboard_group_id;
        // Secciones y versión (Fases 4 y 7), solo si la BD ya tiene esas columnas.
        const hasSections = (await client.query(
            `SELECT to_regclass('public.mes_dashboard_sections') IS NOT NULL AS ok`)).rows[0].ok;
        let copied;
        if (hasSections) {
            await client.query(
                'UPDATE mes_dashboards_group SET version = (SELECT version FROM mes_dashboards_group WHERE dashboard_group_id = $2) WHERE dashboard_group_id = $1',
                [newId, g.groupId]);
            const oldIds = [], newIds = [];
            const sections = await client.query('SELECT * FROM mes_dashboard_sections WHERE dashboard_group_id = $1 ORDER BY index, section_id', [g.groupId]);
            for (const s of sections.rows) {
                const r = await client.query(
                    `INSERT INTO mes_dashboard_sections (dashboard_group_id, name, index, collapsed, settings, created_by)
                     VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING section_id`,
                    [newId, s.name, s.index, s.collapsed, JSON.stringify(s.settings || {}), String(g.userId)]);
                oldIds.push(s.section_id); newIds.push(r.rows[0].section_id);
            }
            copied = await client.query(
                `INSERT INTO mes_dashboards (dashboard_group_id, index, col_size, date_range, name, color, parameters,
                                             created_date, created_by, updated_date, updated_by, border_flag, section_id)
                 SELECT $1, d.index, d.col_size, d.date_range, d.name, d.color, d.parameters, CURRENT_TIMESTAMP, $2, CURRENT_TIMESTAMP, $2, d.border_flag, m.new_id
                   FROM mes_dashboards d
                   LEFT JOIN unnest($4::int[], $5::int[]) AS m(old_id, new_id) ON m.old_id = d.section_id
                  WHERE d.dashboard_group_id = $3 ORDER BY d.index`,
                [newId, String(g.userId), g.groupId, oldIds, newIds]);
        } else {
            copied = await client.query(
                `INSERT INTO mes_dashboards (dashboard_group_id, index, col_size, date_range, name, color, parameters,
                                             created_date, created_by, updated_date, updated_by, border_flag)
                 SELECT $1, index, col_size, date_range, name, color, parameters, CURRENT_TIMESTAMP, $2, CURRENT_TIMESTAMP, $2, border_flag
                   FROM mes_dashboards WHERE dashboard_group_id = $3 ORDER BY index`,
                [newId, String(g.userId), g.groupId]);
        }
        await client.query('COMMIT');
        res.status(201).json({ errorsExistFlag: false, message: 'OK', group: created.rows[0], widgets: copied.rowCount });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Error al duplicar tablero:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al duplicar el tablero' });
    } finally {
        client.release();
    }
});

router.post('/dashboardsGroup/:id/import', authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id'), async (req, res) => {
    const g = guard(req, res); if (!g) return;
    const list = req.body?.widgets;
    if (!Array.isArray(list) || list.length === 0) return res.status(400).json({ errorsExistFlag: true, message: 'Sin widgets' });
    if (list.length > MAX_WIDGETS) return res.status(400).json({ errorsExistFlag: true, message: `Máximo ${MAX_WIDGETS} widgets` });
    const widgets = list.map(normalizeImportWidget);
    const bad = widgets.findIndex(w => w === null);
    if (bad !== -1) return res.status(400).json({ errorsExistFlag: true, message: `Widget ${bad + 1} inválido` });

    const client = await pool.connect();
    try {
        const group = await groupForUser(client, g.groupId, g.userId);
        if (group === null) return res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' });
        if (group === false) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' });

        await client.query('BEGIN');
        const base = await client.query('SELECT COALESCE(MAX(index), -1) + 1 AS next FROM mes_dashboards WHERE dashboard_group_id = $1', [g.groupId]);
        let index = Number(base.rows[0].next);
        for (const w of widgets) {
            await client.query(
                `INSERT INTO mes_dashboards (dashboard_group_id, name, color, border_flag, parameters, index, col_size, date_range,
                                             created_date, created_by, updated_date, updated_by)
                 VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, CURRENT_TIMESTAMP, $9, CURRENT_TIMESTAMP, $9)`,
                [g.groupId, w.name, w.color, w.border_flag, JSON.stringify(w.parameters), index++, w.col_size, w.date_range, String(g.userId)]);
        }
        await client.query('COMMIT');
        res.status(201).json({ errorsExistFlag: false, message: 'OK', created: widgets.length });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Error al importar tablero:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al importar el tablero' });
    } finally {
        client.release();
    }
});

module.exports = router;
module.exports.normalizeImportWidget = normalizeImportWidget;
