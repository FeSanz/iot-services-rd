/**
 * Ajustes de un tablero (dashboard = mes_dashboards_group):
 *   GET /api/dashboardsGroup/:id/settings
 *   PUT /api/dashboardsGroup/:id/settings   body: { settings: { appearance: {...}, style: {...} } }
 *
 *  - appearance: mismas claves que la apariencia de la organización (tema, fondos, radio, encabezado,
 *    título); lo que se defina aquí reemplaza al valor de la organización solo en este tablero.
 *  - style: propiedades de estilo validadas (style_sanitizer.js) que heredan todos los widgets del
 *    tablero; cada widget puede sobrescribirlas en parameters.style.
 *  - styleDark: mismas propiedades que style, para cuando la app está en modo oscuro (vacío = usa style).
 *    Con appearance.theme = 'auto' el tablero cambia de claro a oscuro con la app (2026-12-03).
 *  - view: { density: 'compact'|'normal'|'comfortable', refreshSec: 0|30|60|300|900, fit: 'screen'|'fixed' } (Fase 6b).
 *  - icon: nombre de un ionicon ('flash-outline'…) para distinguir el tablero en el menú (2026-12-04). Si el PUT no
 *    trae la clave icon, se conserva el guardado (Configuración del tablero no lo manda).
 *
 * Guardado en mes_dashboards_group.settings (JSONB, aplicada 2026-12-03). Si la columna no existe:
 * GET → available:false, PUT → 409. Acceso: usuario de la organización del tablero; PUT: Admin/SuperAdmin.
 * Se monta antes de dashboardGroups.js.
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission, requireDashboardScope } = require('../../middleware/permissions');
const pool = require('../../database/pool');
const { sanitizeSettings } = require('./organization_dashboard_settings');
const { sanitizeStyle } = require('./style_sanitizer');

const EDIT_ROLES = ['Admin', 'SuperAdmin'];
const UNDEFINED_COLUMN = '42703';
const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

const DENSITIES = ['compact', 'normal', 'comfortable'];
const REFRESH = [0, 30, 60, 300, 900];

/** Vista del tablero: densidad de la cuadrícula y recarga periódica de los widgets. Exportado para pruebas. */
function sanitizeView(input) {
    const v = input && typeof input === 'object' ? input : {};
    const out = {};
    if (DENSITIES.includes(v.density)) out.density = v.density;
    if (REFRESH.includes(Number(v.refreshSec))) out.refreshSec = Number(v.refreshSec);
    if (v.fit === 'screen' || v.fit === 'fixed') out.fit = v.fit;
    // Tamaño de todos los widgets (% del alto de fila), 2026-12-03. 100 = normal (no se guarda).
    const zoom = Math.round(Number(v.zoom) / 5) * 5;
    if (Number.isFinite(zoom) && zoom >= 50 && zoom <= 150 && zoom !== 100) out.zoom = zoom;
    return out;
}

/** Icono del tablero: nombre tipo ionicon ('pulse-outline'); otro valor = sin icono. Exportado para pruebas. */
function sanitizeIcon(v) {
    return typeof v === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length <= 40 ? v : undefined;
}

/** { appearance, style, view, icon? } limpios + errores de estilo. Exportado para pruebas. */
function sanitizeGroupSettings(input) {
    const s = input && typeof input === 'object' ? input : {};
    const { style, errors } = sanitizeStyle(s.style, 'dashboard');
    // styleDark (2026-12-03): colores para cuando la app está en modo oscuro; vacío = usa style.
    const dark = sanitizeStyle(s.styleDark, 'dashboard');
    const icon = sanitizeIcon(s.icon);
    return {
        settings: { appearance: sanitizeSettings(s.appearance), style, styleDark: dark.style, view: sanitizeView(s.view), ...(icon ? { icon } : {}) },
        errors: [...errors, ...dark.errors.map(e => 'styleDark: ' + e)],
    };
}

/** Organización del tablero si el usuario tiene acceso; null si no existe; false si no tiene acceso. */
async function groupOrgForUser(groupId, userId) {
    const r = await pool.query(
        `SELECT g.organization_id, EXISTS (
            SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id) AS allowed
           FROM mes_dashboards_group g WHERE g.dashboard_group_id = $1`, [groupId, userId]);
    if (r.rows.length === 0) return null;
    return r.rows[0].allowed ? r.rows[0].organization_id : false;
}

function guard(req, res) {
    const userId = req.user?.user_id || req.user?.userId;
    const groupId = parseId(req.params.id);
    if (!userId) { res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' }); return null; }
    if (groupId === null) { res.status(400).json({ errorsExistFlag: true, message: 'Tablero inválido' }); return null; }
    return { userId, groupId };
}

router.get('/dashboardsGroup/:id/settings', authenticateToken, requirePermission('dashboards', 'view'), requireDashboardScope('id'), async (req, res) => {
    const g = guard(req, res); if (!g) return;
    try {
        const org = await groupOrgForUser(g.groupId, g.userId);
        if (org === null) return res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' });
        if (org === false) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' });
        const r = await pool.query('SELECT settings FROM mes_dashboards_group WHERE dashboard_group_id = $1', [g.groupId]);
        res.json({ errorsExistFlag: false, available: true, settings: sanitizeGroupSettings(r.rows[0]?.settings).settings });
    } catch (error) {
        if (error.code === UNDEFINED_COLUMN) return res.json({ errorsExistFlag: false, available: false, settings: { appearance: {}, style: {}, styleDark: {}, view: {} } });
        console.error('Error al consultar ajustes del tablero:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar ajustes' });
    }
});

router.put('/dashboardsGroup/:id/settings', authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id'), async (req, res) => {
    const g = guard(req, res); if (!g) return;
    // Rol: requirePermission en la ruta (con roles viejos = Admin/SuperAdmin, como antes).
    const { settings, errors } = sanitizeGroupSettings(req.body?.settings);
    try {
        const org = await groupOrgForUser(g.groupId, g.userId);
        if (org === null) return res.status(404).json({ errorsExistFlag: true, message: 'Tablero no encontrado' });
        if (org === false) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso al tablero' });
        // Sin la clave icon en el body se conserva el icono guardado; icon: '' (o inválido) lo quita.
        const keepIcon = !(req.body?.settings && typeof req.body.settings === 'object' && 'icon' in req.body.settings);
        const r = await pool.query(
            `UPDATE mes_dashboards_group
                SET settings = $1::jsonb || CASE WHEN $3::boolean AND settings ? 'icon' THEN jsonb_build_object('icon', settings->'icon') ELSE '{}'::jsonb END
              WHERE dashboard_group_id = $2 RETURNING settings`,
            [JSON.stringify(settings), g.groupId, keepIcon]);
        res.json({ errorsExistFlag: false, message: 'OK', settings: sanitizeGroupSettings(r.rows[0].settings).settings, discarded: errors });
    } catch (error) {
        if (error.code === UNDEFINED_COLUMN) return res.status(409).json({ errorsExistFlag: true, message: 'Falta la columna mes_dashboards_group.settings' });
        console.error('Error al guardar ajustes del tablero:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al guardar ajustes' });
    }
});

module.exports = router;
module.exports.sanitizeGroupSettings = sanitizeGroupSettings;
module.exports.sanitizeIcon = sanitizeIcon;
module.exports.sanitizeView = sanitizeView;
