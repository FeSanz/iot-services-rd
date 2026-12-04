/**
 * Secciones de un tablero (Fase 4 del plan de dashboards). Tabla mes_dashboard_sections y
 * columna mes_dashboards.section_id (null = sección principal, sin encabezado). Aplicadas 2026-12-03.
 *
 *   GET    /api/dashboards/sections?dashboard_group_id=7     → { available, items: [...] }
 *   POST   /api/dashboards/sections          body: { dashboard_group_id, name, settings? }
 *   PUT    /api/dashboards/sections/order    body: { dashboard_group_id, ids: [section_id...] }
 *   PUT    /api/dashboards/sections/assign   body: { dashboard_group_id, dashboard_id, section_id|null, layout? }
 *   PUT    /api/dashboards/sections/:id      body: { name?, collapsed?, settings? }
 *   DELETE /api/dashboards/sections/:id      → sus widgets pasan a la sección principal
 *
 * settings: { color: '#rrggbb', icon: 'nombre-ionicon' }.
 * Acceso: usuario de la organización del tablero (mes_users_org). Sin la tabla: GET → available:false, resto → 409.
 * Se monta antes de dashboards.js.
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');

const UNDEFINED_TABLE = '42P01';
const UNDEFINED_COLUMN = '42703';
const MAX_SECTIONS = 30;
const COLS = 12;
const toId = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const missing = (e) => e && (e.code === UNDEFINED_TABLE || e.code === UNDEFINED_COLUMN);

/** Ajustes visuales permitidos de una sección. Exportado para pruebas. */
function sanitizeSectionSettings(input) {
    const s = input && typeof input === 'object' ? input : {};
    const out = {};
    if (typeof s.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.color)) out.color = s.color.toLowerCase();
    if (typeof s.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(s.icon)) out.icon = s.icon;
    return out;
}

const cleanName = (v) => (typeof v === 'string' ? v.trim().slice(0, 120) : '');

/** Layout opcional al mover un widget de sección. Exportado para pruebas. */
function sanitizeLayout(l) {
    if (!l || typeof l !== 'object') return null;
    const n = ['x', 'y', 'w', 'h'].map(k => Number(l[k]));
    if (n.some(v => !Number.isFinite(v))) return null;
    const w = clamp(Math.round(n[2]), 1, COLS);
    return { x: clamp(Math.round(n[0]), 0, COLS - w), y: clamp(Math.round(n[1]), 0, 2000), w, h: clamp(Math.round(n[3]), 1, 48) };
}

const userOf = (req) => req.user?.user_id || req.user?.userId;

/** true si el usuario pertenece a la organización del tablero; null si el tablero no existe. */
async function canAccess(db, groupId, userId) {
    const r = await db.query(
        `SELECT EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id) AS ok
           FROM mes_dashboards_group g WHERE g.dashboard_group_id = $1`, [groupId, userId]);
    return r.rows.length ? r.rows[0].ok : null;
}

async function checkGroup(res, db, groupId, userId) {
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return false; }
    if (groupId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar dashboard_group_id' }); return false; }
    const ok = await canAccess(db, groupId, userId);
    if (ok === null) { res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' }); return false; }
    if (!ok) { res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' }); return false; }
    return true;
}

/** Sección + verificación de acceso a su tablero. */
async function sectionFor(res, db, sectionId, userId) {
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return null; }
    if (sectionId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Sección inválida' }); return null; }
    const r = await db.query('SELECT * FROM mes_dashboard_sections WHERE section_id = $1', [sectionId]);
    if (!r.rows.length) { res.status(404).json({ errorsExistFlag: true, message: 'Sección no encontrada' }); return null; }
    if (!(await canAccess(db, r.rows[0].dashboard_group_id, userId))) {
        res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' }); return null;
    }
    return r.rows[0];
}

const view = (row) => ({
    section_id: row.section_id, dashboard_group_id: row.dashboard_group_id, name: row.name,
    index: row.index, collapsed: row.collapsed, settings: sanitizeSectionSettings(row.settings),
});

function fail(res, error, what) {
    if (missing(error)) return res.status(409).json({ errorsExistFlag: true, message: 'Faltan las tablas de secciones en la BD' });
    console.error(`Error al ${what}:`, error);
    res.status(500).json({ errorsExistFlag: true, message: `Error al ${what}` });
}

router.get('/dashboards/sections', authenticateToken, requirePermission('dashboards', 'view'), async (req, res) => {
    const groupId = toId(req.query.dashboard_group_id);
    try {
        if (!(await checkGroup(res, pool, groupId, userOf(req)))) return;
        const r = await pool.query('SELECT * FROM mes_dashboard_sections WHERE dashboard_group_id = $1 ORDER BY index, section_id', [groupId]);
        res.json({ errorsExistFlag: false, available: true, items: r.rows.map(view) });
    } catch (error) {
        if (missing(error)) return res.json({ errorsExistFlag: false, available: false, items: [] });
        fail(res, error, 'consultar secciones');
    }
});

router.post('/dashboards/sections', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const groupId = toId(req.body?.dashboard_group_id);
    try {
        if (!(await checkGroup(res, pool, groupId, userOf(req)))) return;
        const count = await pool.query('SELECT count(*)::int AS n, COALESCE(MAX(index), -1) + 1 AS next FROM mes_dashboard_sections WHERE dashboard_group_id = $1', [groupId]);
        if (count.rows[0].n >= MAX_SECTIONS) return res.status(400).json({ errorsExistFlag: true, message: `Máximo ${MAX_SECTIONS} secciones` });
        const r = await pool.query(
            `INSERT INTO mes_dashboard_sections (dashboard_group_id, name, index, settings, created_by)
             VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING *`,
            [groupId, cleanName(req.body?.name) || 'Nueva sección', count.rows[0].next, JSON.stringify(sanitizeSectionSettings(req.body?.settings)), String(userOf(req))]);
        res.status(201).json({ errorsExistFlag: false, message: 'OK', item: view(r.rows[0]) });
    } catch (error) { fail(res, error, 'crear la sección'); }
});

router.put('/dashboards/sections/order', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const groupId = toId(req.body?.dashboard_group_id);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(toId) : null;
    if (!ids || !ids.length || ids.some(i => i === null)) return res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar ids' });
    const client = await pool.connect();
    try {
        if (!(await checkGroup(res, client, groupId, userOf(req)))) return;
        await client.query('BEGIN');
        let updated = 0;
        for (let i = 0; i < ids.length; i++) {
            const r = await client.query('UPDATE mes_dashboard_sections SET index = $1 WHERE section_id = $2 AND dashboard_group_id = $3', [i, ids[i], groupId]);
            updated += r.rowCount;
        }
        await client.query('COMMIT');
        res.json({ errorsExistFlag: false, message: 'OK', updated });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        fail(res, error, 'ordenar secciones');
    } finally { client.release(); }
});

router.put('/dashboards/sections/assign', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const groupId = toId(req.body?.dashboard_group_id);
    const widgetId = toId(req.body?.dashboard_id);
    const raw = req.body?.section_id;
    const sectionId = raw === null || raw === undefined || raw === '' ? null : toId(raw);
    if (widgetId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar dashboard_id' });
    if (sectionId === null && raw !== null && raw !== undefined && raw !== '') return res.status(400).json({ errorsExistFlag: true, message: 'Sección inválida' });
    const layout = sanitizeLayout(req.body?.layout);
    try {
        if (!(await checkGroup(res, pool, groupId, userOf(req)))) return;
        if (sectionId !== null) {
            const s = await pool.query('SELECT 1 FROM mes_dashboard_sections WHERE section_id = $1 AND dashboard_group_id = $2', [sectionId, groupId]);
            if (!s.rows.length) return res.status(404).json({ errorsExistFlag: true, message: 'Sección no encontrada' });
        }
        const r = await pool.query(
            `UPDATE mes_dashboards
                SET section_id = $1,
                    parameters = CASE WHEN $2::jsonb IS NULL THEN parameters
                                      ELSE COALESCE(parameters, '{}'::jsonb) || jsonb_build_object('layout', $2::jsonb) END,
                    updated_date = CURRENT_TIMESTAMP, updated_by = $3
              WHERE dashboard_id = $4 AND dashboard_group_id = $5`,
            [sectionId, layout ? JSON.stringify(layout) : null, String(userOf(req)), widgetId, groupId]);
        if (!r.rowCount) return res.status(404).json({ errorsExistFlag: true, message: 'Widget no encontrado en el tablero' });
        res.json({ errorsExistFlag: false, message: 'OK', section_id: sectionId, layout });
    } catch (error) { fail(res, error, 'mover el widget'); }
});

router.put('/dashboards/sections/:id', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    try {
        const s = await sectionFor(res, pool, toId(req.params.id), userOf(req)); if (!s) return;
        const b = req.body || {};
        const name = b.name === undefined ? s.name : (cleanName(b.name) || s.name);
        const collapsed = typeof b.collapsed === 'boolean' ? b.collapsed : s.collapsed;
        const settings = b.settings === undefined ? sanitizeSectionSettings(s.settings) : sanitizeSectionSettings(b.settings);
        const r = await pool.query(
            'UPDATE mes_dashboard_sections SET name = $1, collapsed = $2, settings = $3::jsonb WHERE section_id = $4 RETURNING *',
            [name, collapsed, JSON.stringify(settings), s.section_id]);
        res.json({ errorsExistFlag: false, message: 'OK', item: view(r.rows[0]) });
    } catch (error) { fail(res, error, 'actualizar la sección'); }
});

router.delete('/dashboards/sections/:id', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const client = await pool.connect();
    try {
        const s = await sectionFor(res, client, toId(req.params.id), userOf(req)); if (!s) return;
        await client.query('BEGIN');
        const moved = await client.query('UPDATE mes_dashboards SET section_id = NULL WHERE section_id = $1', [s.section_id]);
        await client.query('DELETE FROM mes_dashboard_sections WHERE section_id = $1', [s.section_id]);
        await client.query('COMMIT');
        res.json({ errorsExistFlag: false, message: 'OK', moved: moved.rowCount });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        fail(res, error, 'eliminar la sección');
    } finally { client.release(); }
});

module.exports = router;
module.exports.sanitizeSectionSettings = sanitizeSectionSettings;
module.exports.sanitizeLayout = sanitizeLayout;
