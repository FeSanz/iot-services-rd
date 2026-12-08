/**
 * Compartir un tablero por enlace, solo lectura (2026-12-05). Tabla mes_dashboard_shares.
 * Hasta 5 enlaces por tablero, cada uno con su nombre y sus permisos; se pueden pausar y eliminar.
 *
 * Administración (con sesión; ver: dashboards·view, cambiar: dashboards·edit, y el tablero en su alcance):
 *   GET    /api/dashboardsGroup/:id/shares           → { items: [{ token, name, enabled, options, created_date }], max, defaults }
 *   POST   /api/dashboardsGroup/:id/shares           body: { name?, options? } → { share } (409 si ya hay 5)
 *   PUT    /api/dashboardsGroup/:id/shares/:token    body: { name?, enabled?, options? } → { share }
 *   DELETE /api/dashboardsGroup/:id/shares/:token    → el enlace deja de servir
 *
 * Público (SIN sesión; la llave es el token uuid del enlace, que debe estar activo):
 *   GET  /api/public/dashboards/:token        → todo lo que la vista necesita en una respuesta:
 *        { dashboardData, version, items (widgets), settings, orgSettings, sections, options }
 *   POST /api/public/dashboards/:token/data   → igual que POST /dashboards/data, pero solo para los
 *        sensores que usan los widgets de ESE tablero.
 *
 * options (qué puede hacer quien abre el enlace): live (pausar), fullscreen, theme (claro/oscuro), range,
 * hideBar, png, pdf, widget (descargar un widget), tv. Nada de esto permite escribir.
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission, requireDashboardScope } = require('../../middleware/permissions');
const pool = require('../../database/pool');
const { sanitizeSettings } = require('./organization_dashboard_settings');
const { sanitizeGroupSettings } = require('./dashboard_group_settings');
const { sanitizeSectionSettings } = require('./dashboard_sections');
const { runBatch } = require('./dashboard_data');

const OPTION_DEFAULTS = { live: true, fullscreen: true, theme: true, range: true, hideBar: true, png: false, pdf: false, widget: false, tv: false };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNDEFINED_TABLE = '42P01';
const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

/** Opciones completas: solo las claves conocidas, como booleanos. Exportado para pruebas. */
function sanitizeOptions(input) {
    const o = input && typeof input === 'object' ? input : {};
    const out = {};
    for (const k of Object.keys(OPTION_DEFAULTS)) out[k] = typeof o[k] === 'boolean' ? o[k] : OPTION_DEFAULTS[k];
    return out;
}

/** Sensores que usan los widgets (cualquier `sensor_id` dentro de parameters). Exportado para pruebas. */
function sensorIdsOf(parametersList) {
    const out = new Set();
    const walk = (v, depth) => {
        if (!v || typeof v !== 'object' || depth > 12) return;
        if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
        for (const [k, x] of Object.entries(v)) {
            if (k === 'sensor_id') { const n = Number(x); if (Number.isInteger(n) && n > 0) out.add(n); }
            else walk(x, depth + 1);
        }
    };
    for (const p of parametersList) walk(p, 0);
    return out;
}

const MAX_SHARES = 5;
const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
const view = (row) => ({ token: row.share_id, name: row.name || '', enabled: row.enabled, options: sanitizeOptions(row.options), created_date: row.created_date });
const missing = (res) => res.status(409).json({ errorsExistFlag: true, message: 'Falta la tabla de enlaces compartidos en la BD' });
const fail = (res, error, what) => {
    if (error.code === UNDEFINED_TABLE || error.code === '42703') return missing(res);
    console.error(`Error al ${what}:`, error.message);
    res.status(500).json({ errorsExistFlag: true, message: `Error al ${what}` });
};

/** Tablero de una organización del usuario; responde el error y devuelve null si no. */
async function ownGroup(req, res) {
    const userId = req.user?.user_id || req.user?.userId;
    const groupId = parseId(req.params.id);
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return null; }
    if (groupId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Tablero inválido' }); return null; }
    const r = await pool.query(
        `SELECT EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id) AS allowed
           FROM mes_dashboards_group g WHERE g.dashboard_group_id = $1`, [groupId, userId]);
    if (!r.rows.length) { res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' }); return null; }
    if (!r.rows[0].allowed) { res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' }); return null; }
    return { userId, groupId };
}

const canView = [authenticateToken, requirePermission('dashboards', 'view'), requireDashboardScope('id')];
const canEdit = [authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id')];

router.get('/dashboardsGroup/:id/shares', ...canView, async (req, res) => {
    try {
        const g = await ownGroup(req, res); if (!g) return;
        const r = await pool.query('SELECT * FROM mes_dashboard_shares WHERE dashboard_group_id = $1 ORDER BY created_date, share_id', [g.groupId]);
        res.json({ errorsExistFlag: false, available: true, items: r.rows.map(view), max: MAX_SHARES, defaults: OPTION_DEFAULTS });
    } catch (error) {
        if (error.code === UNDEFINED_TABLE) return res.json({ errorsExistFlag: false, available: false, items: [], max: MAX_SHARES, defaults: OPTION_DEFAULTS });
        fail(res, error, 'consultar los enlaces');
    }
});

router.post('/dashboardsGroup/:id/shares', ...canEdit, async (req, res) => {
    try {
        const g = await ownGroup(req, res); if (!g) return;
        // El tope se revisa en la misma sentencia que inserta: dos altas a la vez no lo rebasan por separado
        const r = await pool.query(
            `INSERT INTO mes_dashboard_shares (dashboard_group_id, name, enabled, options, created_by)
             SELECT $1, $2, true, $3::jsonb, $4
              WHERE (SELECT count(*) FROM mes_dashboard_shares WHERE dashboard_group_id = $1) < $5
             RETURNING *`, [g.groupId, cleanName(req.body?.name), JSON.stringify(sanitizeOptions(req.body?.options)), g.userId, MAX_SHARES]);
        if (!r.rows.length) return res.status(409).json({ errorsExistFlag: true, message: `Máximo ${MAX_SHARES} enlaces por tablero` });
        res.json({ errorsExistFlag: false, message: 'OK', share: view(r.rows[0]) });
    } catch (error) { fail(res, error, 'crear el enlace'); }
});

/** Cambia solo lo que venga en el body: name, enabled, options. */
router.put('/dashboardsGroup/:id/shares/:token', ...canEdit, async (req, res) => {
    try {
        const g = await ownGroup(req, res); if (!g) return;
        if (!UUID.test(req.params.token)) return gone(res);
        const b = req.body || {};
        const r = await pool.query(
            `UPDATE mes_dashboard_shares
                SET name = COALESCE($3, name), enabled = COALESCE($4, enabled), options = COALESCE($5::jsonb, options), updated_date = now()
              WHERE share_id = $2 AND dashboard_group_id = $1 RETURNING *`,
            [g.groupId, req.params.token, b.name === undefined ? null : cleanName(b.name), typeof b.enabled === 'boolean' ? b.enabled : null,
                b.options === undefined ? null : JSON.stringify(sanitizeOptions(b.options))]);
        if (!r.rows.length) return gone(res);
        forget(g.groupId);
        res.json({ errorsExistFlag: false, message: 'OK', share: view(r.rows[0]) });
    } catch (error) { fail(res, error, 'guardar el enlace'); }
});

router.delete('/dashboardsGroup/:id/shares/:token', ...canEdit, async (req, res) => {
    try {
        const g = await ownGroup(req, res); if (!g) return;
        if (!UUID.test(req.params.token)) return gone(res);
        const r = await pool.query('DELETE FROM mes_dashboard_shares WHERE share_id = $2 AND dashboard_group_id = $1', [g.groupId, req.params.token]);
        if (!r.rowCount) return gone(res);
        forget(g.groupId);
        res.json({ errorsExistFlag: false, message: 'OK' });
    } catch (error) { fail(res, error, 'eliminar el enlace'); }
});

// ------------------------------------------------------------------ público
const TTL_MS = 20 * 1000;
const cache = new Map(); // token → { at, share: { groupId, options } | null }
function forget(groupId) { for (const [k, v] of cache) if (!v.share || v.share.groupId === groupId) cache.delete(k); }

/** Enlace activo por token (caché 20 s, también de los que no existen, para no golpear la BD con intentos). */
async function shareByToken(token) {
    if (!UUID.test(String(token))) return null;
    const key = String(token).toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.share;
    const r = await pool.query('SELECT dashboard_group_id, options FROM mes_dashboard_shares WHERE share_id = $1 AND enabled', [key]);
    const share = r.rows.length ? { groupId: r.rows[0].dashboard_group_id, options: sanitizeOptions(r.rows[0].options) } : null;
    cache.set(key, { at: Date.now(), share });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return share;
}

function gone(res) { return res.status(404).json({ errorsExistFlag: true, message: 'Enlace no disponible' }); }

router.get('/public/dashboards/:token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const share = await shareByToken(req.params.token);
        if (!share) return gone(res);
        const g = await pool.query(
            `SELECT g.dashboard_group_id, g.name AS group_name, g.description, g.organization_id, g.settings, g.version,
                    o.name AS organization_name, o.image AS organization_image, o.icon AS organization_icon, o.dashboard_settings
               FROM mes_dashboards_group g JOIN mes_organizations o ON o.organization_id = g.organization_id
              WHERE g.dashboard_group_id = $1`, [share.groupId]);
        if (!g.rows.length) return gone(res);
        const { settings, dashboard_settings, version, ...dashboardData } = g.rows[0];
        const [widgets, sections] = await Promise.all([
            pool.query(
                `SELECT dashboard_id, dashboard_group_id, index, col_size, date_range, name, color, parameters, border_flag, section_id
                   FROM mes_dashboards WHERE dashboard_group_id = $1 ORDER BY index ASC`, [share.groupId]),
            pool.query('SELECT * FROM mes_dashboard_sections WHERE dashboard_group_id = $1 ORDER BY index, section_id', [share.groupId])
                .catch((e) => { if (e.code === UNDEFINED_TABLE) return { rows: [] }; throw e; }),
        ]);
        res.json({
            errorsExistFlag: false, message: 'OK', options: share.options, dashboardData, version: Number(version) || 1,
            items: widgets.rows.map(w => ({ ...w, organization_id: dashboardData.organization_id, organization_name: dashboardData.organization_name })),
            settings: sanitizeGroupSettings(settings).settings,
            orgSettings: sanitizeSettings(dashboard_settings),
            sections: sections.rows.map(row => ({
                section_id: row.section_id, dashboard_group_id: row.dashboard_group_id, name: row.name,
                index: row.index, collapsed: row.collapsed, settings: sanitizeSectionSettings(row.settings),
            })),
        });
    } catch (error) {
        if (error.code === UNDEFINED_TABLE) return gone(res);
        console.error('Error en tablero compartido:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar el tablero' });
    }
});

router.post('/public/dashboards/:token/data', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const share = await shareByToken(req.params.token);
        if (!share) return gone(res);
        const out = await runBatch(req.body?.requests, async (ids) => {
            const r = await pool.query('SELECT parameters FROM mes_dashboards WHERE dashboard_group_id = $1', [share.groupId]);
            const allowed = sensorIdsOf(r.rows.map(x => x.parameters));
            return new Set(ids.filter(id => allowed.has(id)));
        });
        res.status(out.status).json(out.body);
    } catch (error) {
        if (error.code === UNDEFINED_TABLE) return gone(res);
        console.error('Error en datos de tablero compartido:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar datos' });
    }
});

module.exports = router;
module.exports.sanitizeOptions = sanitizeOptions;
module.exports.sensorIdsOf = sensorIdsOf;
module.exports.OPTION_DEFAULTS = OPTION_DEFAULTS;
module.exports.MAX_SHARES = MAX_SHARES;
