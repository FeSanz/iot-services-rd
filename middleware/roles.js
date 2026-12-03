// Permisos por rol y compañía del usuario — 2026-12-03.
const pool = require('../database/pool');

const ADMIN_ROLES = ['Admin', 'SuperAdmin'];

/** Middleware: solo los roles indicados (después de authenticateToken). */
function requireRole(...roles) {
    return (req, res, next) => {
        if (req.user && roles.includes(req.user.role)) return next();
        return res.status(403).json({ errorsExistFlag: true, message: 'No tienes permiso para esta acción' });
    };
}

/** Compañía del usuario (la de menor id si tiene varias, igual que el login toma la primera). */
async function companyOf(userId) {
    const r = await pool.query(`
        SELECT MIN(o.company_id) AS company_id
        FROM mes_users_org uo JOIN mes_organizations o ON o.organization_id = uo.organization_id
        WHERE uo.user_id = $1`, [userId]);
    return r.rows[0] ? r.rows[0].company_id : null;
}

/** Modo de configuración inicial: todavía no existe ningún SuperAdmin. */
async function isSetupMode() {
    const r = await pool.query(`SELECT COUNT(*)::int AS n FROM mes_users WHERE role = 'SuperAdmin'`);
    return r.rows[0].n === 0;
}

module.exports = { requireRole, companyOf, isSetupMode, ADMIN_ROLES };
