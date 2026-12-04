// Permisos por área en las rutas — fase 2 de roles (2026-12-04). Ver services/iot/permissions.js.
// Usar después de authenticateToken. Con roles viejos (sin role_id) la matriz equivale a lo de antes.
const { accessForUser, can } = require('../services/iot/permissions');

const TTL_MS = 30 * 1000;
const cache = new Map(); // user_id → { at, access }

/** Permisos del usuario de la petición (en caché 30 s; `req.access`). */
async function loadAccess(req) {
    if (req.access) return req.access;
    const id = req.user?.user_id;
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < TTL_MS && hit.role === req.user?.role) return (req.access = hit.access);
    const access = await accessForUser(id, req.user?.role);
    cache.set(id, { at: Date.now(), role: req.user?.role, access });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return (req.access = access);
}

/** Olvida la caché de un usuario (al cambiarle rol o tableros). */
function forgetAccess(userId) { cache.delete(userId); }
/** Olvida toda la caché (al editar un rol). */
function forgetAll() { cache.clear(); }

const deny = (res, message = 'No tienes permiso para esta acción') => res.status(403).json({ errorsExistFlag: true, message });

/** Middleware: el usuario necesita al menos `level` en `area`. */
function requirePermission(area, level) {
    return async (req, res, next) => {
        try {
            const a = await loadAccess(req);
            return can(a.permissions, area, level) ? next() : deny(res);
        } catch (e) {
            console.error('requirePermission:', e.message);
            return res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
        }
    };
}

/** ¿El tablero está en el alcance? (null = todos). */
function inScope(access, groupId) {
    const s = access?.dashboards;
    return s === null || s === undefined || s.includes(Number(groupId));
}

/** Middleware: el tablero (params[key] o body[key]) debe estar en el alcance del usuario. */
function requireDashboardScope(key = 'id') {
    return async (req, res, next) => {
        const raw = req.params?.[key] ?? req.body?.[key] ?? req.query?.[key];
        if (raw === undefined || raw === null || raw === '') return next();
        try {
            const a = await loadAccess(req);
            return inScope(a, raw) ? next() : deny(res, 'Sin acceso a este tablero');
        } catch (e) {
            console.error('requireDashboardScope:', e.message);
            return res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
        }
    };
}

/** Para chequeos dentro del handler. */
async function hasPermission(req, area, level) {
    return can((await loadAccess(req)).permissions, area, level);
}

module.exports = { loadAccess, forgetAccess, forgetAll, requirePermission, requireDashboardScope, inScope, hasPermission };
