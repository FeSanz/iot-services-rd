/**
 * Ajustes generales de dashboards por organización (apariencia tipo "tema"):
 *   GET /api/organizations/:id/dashboard-settings
 *   PUT /api/organizations/:id/dashboard-settings   body: { settings: {...} }
 *
 * Se guardan en mes_organizations.dashboard_settings (JSONB). Esa columna se agrega con
 * assets/db/indices.sql; mientras no exista, GET devuelve los valores por defecto
 * (available:false) y PUT responde 409, sin romper nada.
 *
 * Acceso: el usuario debe pertenecer a la organización (mes_users_org). Editar: rol Admin o SuperAdmin.
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');

const EDIT_ROLES = ['Admin', 'SuperAdmin'];
const UNDEFINED_COLUMN = '42703';
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Solo claves conocidas y valores válidos (lo demás se descarta). Exportado para pruebas. */
function sanitizeSettings(input) {
    const s = input && typeof input === 'object' ? input : {};
    const out = {};
    // 'auto' (2026-12-03): según el modo claro/oscuro de la app.
    if (s.theme === 'light' || s.theme === 'dark' || s.theme === 'auto') out.theme = s.theme;
    if (typeof s.dashboardBg === 'string' && (s.dashboardBg === '' || HEX.test(s.dashboardBg))) out.dashboardBg = s.dashboardBg;
    if (typeof s.widgetBg === 'string' && (s.widgetBg === '' || HEX.test(s.widgetBg))) out.widgetBg = s.widgetBg;
    const r = Number(s.cardRadius);
    if (s.cardRadius !== undefined && s.cardRadius !== null && Number.isFinite(r)) out.cardRadius = Math.min(Math.max(Math.round(r), 0), 32);
    if (s.headerStyle === 'color' || s.headerStyle === 'none') out.headerStyle = s.headerStyle;
    if (s.titleAlign === 'left' || s.titleAlign === 'center') out.titleAlign = s.titleAlign;
    return out;
}

async function hasOrgAccess(userId, orgId) {
    const r = await pool.query(
        'SELECT 1 FROM mes_users_org WHERE user_id = $1 AND organization_id = $2 LIMIT 1', [userId, orgId]);
    return r.rows.length > 0;
}

const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

router.get('/organizations/:id/dashboard-settings', authenticateToken, async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const orgId = parseId(req.params.id);
    if (!userId) return res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' });
    if (orgId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Organización inválida' });
    try {
        if (!(await hasOrgAccess(userId, orgId))) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso a la organización' });
        const r = await pool.query('SELECT dashboard_settings, name, code, icon, image FROM mes_organizations WHERE organization_id = $1', [orgId]);
        const o = r.rows[0] || {};
        // brand (2026-12-08): nombre e imagen de la organización para el encabezado del tablero y del PDF
        res.json({ errorsExistFlag: false, available: true, settings: sanitizeSettings(o.dashboard_settings),
            brand: { name: o.name || '', code: o.code || '', icon: o.icon || null, image: o.image || null } });
    } catch (error) {
        if (error.code === UNDEFINED_COLUMN) return res.json({ errorsExistFlag: false, available: false, settings: {} });
        console.error('Error al consultar ajustes de dashboard:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar ajustes' });
    }
});

router.put('/organizations/:id/dashboard-settings', authenticateToken, requirePermission('dashboards', 'admin'), async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const orgId = parseId(req.params.id);
    if (!userId) return res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' });
    if (orgId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Organización inválida' });
    // Rol: requirePermission en la ruta (con roles viejos = Admin/SuperAdmin, como antes).
    const settings = sanitizeSettings(req.body?.settings);
    try {
        if (!(await hasOrgAccess(userId, orgId))) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso a la organización' });
        const r = await pool.query(
            'UPDATE mes_organizations SET dashboard_settings = $1::jsonb WHERE organization_id = $2 RETURNING dashboard_settings',
            [JSON.stringify(settings), orgId]);
        if (r.rows.length === 0) return res.status(404).json({ errorsExistFlag: true, message: 'Organización no encontrada' });
        res.json({ errorsExistFlag: false, message: 'OK', settings: sanitizeSettings(r.rows[0].dashboard_settings) });
    } catch (error) {
        if (error.code === UNDEFINED_COLUMN) {
            return res.status(409).json({ errorsExistFlag: true, message: 'Falta aplicar en la BD la columna mes_organizations.dashboard_settings' });
        }
        console.error('Error al guardar ajustes de dashboard:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al guardar ajustes' });
    }
});

module.exports = router;
module.exports.sanitizeSettings = sanitizeSettings;
