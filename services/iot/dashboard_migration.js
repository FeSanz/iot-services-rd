/**
 * Migración de tableros al formato nuevo y respaldos (Fase 7 del plan de dashboards).
 * Columnas/tablas: mes_dashboards_group.version (null/1 = legado, 2 = nuevo) y mes_dashboard_backups
 * (aplicadas 2026-12-03).
 *
 *   GET  /api/dashboardsGroup/:id/migration
 *        → { available, version, backups: [{ backup_id, reason, created_date, widgets }] }
 *   POST /api/dashboardsGroup/:id/backups                  body: { reason?: 'edit' }
 *        Respalda el estado actual (al salir de edición). Si es igual al último respaldo no crea otro.
 *        → { backup_id, skipped }
 *   POST /api/dashboardsGroup/:id/migrate                  body: { items: [{ dashboard_id, x, y, w, h }] }
 *        Respalda todos los widgets (fila completa) y luego guarda parameters.layout de cada item y version = 2,
 *        en una transacción. → { backup_id, updated, version: 2 }
 *   POST /api/dashboardsGroup/:id/backups/:backupId/restore
 *        Antes respalda el estado actual (reason 'before-restore') para poder deshacer.
 *        Regresa parameters, col_size, index, section_id y la versión de los widgets que siguen existiendo.
 *        No borra widgets creados después ni recrea los borrados. → { restored, missing }
 *
 * Acceso: usuario de la organización del tablero (mes_users_org).
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission, requireDashboardScope } = require('../../middleware/permissions');
const pool = require('../../database/pool');
const { normalizeItem } = require('./dashboard_layout');

const CURRENT_VERSION = 2;
const MAX_ITEMS = 300;
const toId = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
const missing = (e) => e && (e.code === '42P01' || e.code === '42703');

async function access(db, groupId, userId) {
    const r = await db.query(
        `SELECT g.version, EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id) AS ok
           FROM mes_dashboards_group g WHERE g.dashboard_group_id = $1`, [groupId, userId]);
    if (!r.rows.length) return null;
    return r.rows[0].ok ? r.rows[0] : false;
}

async function guard(req, res, db) {
    const userId = req.user?.user_id || req.user?.userId;
    const groupId = toId(req.params.id);
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return null; }
    if (groupId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Tablero inválido' }); return null; }
    const g = await access(db, groupId, userId);
    if (g === null) { res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' }); return null; }
    if (g === false) { res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' }); return null; }
    return { userId, groupId, version: g.version };
}

const REASONS = new Set(['edit', 'manual']);

/** Respalda los widgets actuales del tablero; si son iguales al último respaldo no crea otro. */
async function snapshot(db, g, reason) {
    const rows = await db.query(
        `SELECT dashboard_id, index, col_size, date_range, name, color, parameters, border_flag, section_id
           FROM mes_dashboards WHERE dashboard_group_id = $1 ORDER BY index, dashboard_id`, [g.groupId]);
    const payload = JSON.stringify({ version: g.version ?? 1, widgets: rows.rows });
    const last = await db.query(
        `SELECT backup_id, payload = $2::jsonb AS same FROM mes_dashboard_backups
          WHERE dashboard_group_id = $1 ORDER BY backup_id DESC LIMIT 1`, [g.groupId, payload]);
    if (last.rows[0]?.same) return { backup_id: last.rows[0].backup_id, skipped: true };
    const ins = await db.query(
        `INSERT INTO mes_dashboard_backups (dashboard_group_id, reason, payload, created_by)
         VALUES ($1, $2, $3::jsonb, $4) RETURNING backup_id`, [g.groupId, reason, payload, String(g.userId)]);
    return { backup_id: ins.rows[0].backup_id, skipped: false };
}

function fail(res, error, what) {
    if (missing(error)) return res.status(409).json({ errorsExistFlag: true, message: 'Faltan columnas de migración en la BD' });
    console.error(`Error al ${what}:`, error);
    res.status(500).json({ errorsExistFlag: true, message: `Error al ${what}` });
}

router.get('/dashboardsGroup/:id/migration', authenticateToken, requirePermission('dashboards', 'view'), requireDashboardScope('id'), async (req, res) => {
    try {
        const g = await guard(req, res, pool); if (!g) return;
        const b = await pool.query(
            `SELECT backup_id, reason, created_date, jsonb_array_length(payload->'widgets') AS widgets
               FROM mes_dashboard_backups WHERE dashboard_group_id = $1 ORDER BY backup_id DESC LIMIT 10`, [g.groupId]);
        res.json({ errorsExistFlag: false, available: true, version: g.version ?? 1, current: CURRENT_VERSION, backups: b.rows });
    } catch (error) {
        if (missing(error)) return res.json({ errorsExistFlag: false, available: false, version: 1, current: CURRENT_VERSION, backups: [] });
        fail(res, error, 'consultar la migración');
    }
});

router.post('/dashboardsGroup/:id/backups', authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id'), async (req, res) => {
    const reason = REASONS.has(req.body?.reason) ? req.body.reason : 'edit';
    try {
        const g = await guard(req, res, pool); if (!g) return;
        const r = await snapshot(pool, g, reason);
        res.json({ errorsExistFlag: false, message: 'OK', ...r });
    } catch (error) { fail(res, error, 'respaldar el tablero'); }
});

router.post('/dashboardsGroup/:id/migrate', authenticateToken, requirePermission('dashboards', 'admin'), requireDashboardScope('id'), async (req, res) => {
    const raw = req.body?.items;
    if (!Array.isArray(raw)) return res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar items' });
    if (raw.length > MAX_ITEMS) return res.status(400).json({ errorsExistFlag: true, message: `Máximo ${MAX_ITEMS} items` });
    const items = raw.map(normalizeItem);
    if (items.some(i => i === null)) return res.status(400).json({ errorsExistFlag: true, message: 'Cada item requiere dashboard_id, x, y, w, h' });
    const client = await pool.connect();
    try {
        const g = await guard(req, res, client); if (!g) return;
        await client.query('BEGIN');
        const rows = await client.query(
            `SELECT dashboard_id, index, col_size, date_range, name, color, parameters, border_flag, section_id
               FROM mes_dashboards WHERE dashboard_group_id = $1 ORDER BY index, dashboard_id`, [g.groupId]);
        const backup = await client.query(
            `INSERT INTO mes_dashboard_backups (dashboard_group_id, reason, payload, created_by)
             VALUES ($1, 'migrate-v2', $2::jsonb, $3) RETURNING backup_id`,
            [g.groupId, JSON.stringify({ version: g.version ?? 1, widgets: rows.rows }), String(g.userId)]);
        const owned = new Set(rows.rows.map(r => r.dashboard_id));
        const valid = items.filter(i => owned.has(i.dashboard_id)).sort((a, b) => a.y - b.y || a.x - b.x);
        for (let index = 0; index < valid.length; index++) {
            const it = valid[index];
            await client.query(
                `UPDATE mes_dashboards
                    SET parameters = COALESCE(parameters, '{}'::jsonb) || jsonb_build_object('layout', $1::jsonb),
                        col_size = $2, index = $3, updated_date = CURRENT_TIMESTAMP, updated_by = $4
                  WHERE dashboard_id = $5`,
                [JSON.stringify({ x: it.x, y: it.y, w: it.w, h: it.h }), it.w, index, String(g.userId), it.dashboard_id]);
        }
        await client.query('UPDATE mes_dashboards_group SET version = $1 WHERE dashboard_group_id = $2', [CURRENT_VERSION, g.groupId]);
        await client.query('COMMIT');
        res.json({ errorsExistFlag: false, message: 'OK', backup_id: backup.rows[0].backup_id, updated: valid.length, version: CURRENT_VERSION });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        fail(res, error, 'migrar el tablero');
    } finally { client.release(); }
});

router.post('/dashboardsGroup/:id/backups/:backupId/restore', authenticateToken, requirePermission('dashboards', 'admin'), requireDashboardScope('id'), async (req, res) => {
    const backupId = toId(req.params.backupId);
    if (backupId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Respaldo inválido' });
    const client = await pool.connect();
    try {
        const g = await guard(req, res, client); if (!g) return;
        const b = await client.query('SELECT payload FROM mes_dashboard_backups WHERE backup_id = $1 AND dashboard_group_id = $2', [backupId, g.groupId]);
        if (!b.rows.length) return res.status(404).json({ errorsExistFlag: true, message: 'Respaldo no encontrado' });
        const payload = b.rows[0].payload || {};
        const widgets = Array.isArray(payload.widgets) ? payload.widgets : [];
        await client.query('BEGIN');
        const before = await snapshot(client, g, 'before-restore');
        let restored = 0;
        for (const w of widgets) {
            const r = await client.query(
                `UPDATE mes_dashboards SET parameters = $1::jsonb, col_size = $2, index = $3,
                        section_id = (SELECT s.section_id FROM mes_dashboard_sections s WHERE s.section_id = $4::int AND s.dashboard_group_id = $7),
                        updated_date = CURRENT_TIMESTAMP, updated_by = $5
                  WHERE dashboard_id = $6 AND dashboard_group_id = $7`,
                [JSON.stringify(w.parameters ?? {}), w.col_size, w.index, w.section_id ?? null, String(g.userId), w.dashboard_id, g.groupId]);
            restored += r.rowCount;
        }
        const version = Number(payload.version) === CURRENT_VERSION ? CURRENT_VERSION : null;
        await client.query('UPDATE mes_dashboards_group SET version = $1 WHERE dashboard_group_id = $2', [version, g.groupId]);
        await client.query('COMMIT');
        res.json({ errorsExistFlag: false, message: 'OK', restored, missing: widgets.length - restored, version: version ?? 1, before_backup_id: before.backup_id });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        fail(res, error, 'restaurar el respaldo');
    } finally { client.release(); }
});

module.exports = router;
module.exports.CURRENT_VERSION = CURRENT_VERSION;
