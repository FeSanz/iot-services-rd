// Roles por compañía — fase 3 (2026-12-04). Ver mes/docs/plan-roles.md.
//
// GET    /roles        plantillas del sistema + roles de mi compañía (Usuarios: Ver)
// POST   /roles        crear rol de mi compañía (Usuarios: Administrar)
// PUT    /roles/:id    editar rol de mi compañía; las plantillas solo las edita un Master (aplica a todas las compañías)
// DELETE /roles/:id    borrar rol sin usuarios asignados
//
// Nadie da más de lo que tiene: cada área del rol ≤ la del editor y, si el editor tiene tableros limitados,
// el rol solo puede llevar tableros de su lista.
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { companyOf } = require('../../middleware/roles');
const { requirePermission, loadAccess, forgetAll } = require('../../middleware/permissions');
const { AREAS, LEVELS, normalizePermissions, normalizeOverrides, normalizeScope, isMaster } = require('./permissions');

const fail = (status, message) => Object.assign(new Error(message), { status });
const send = (res, e, label) => {
    if (e.status) return res.status(e.status).json({ errorsExistFlag: true, message: e.message });
    if (e.code === '23505') return res.status(409).json({ errorsExistFlag: true, message: 'Ya existe un rol con ese nombre' });
    console.error(label, e);
    return res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
};

/** ¿`perms` cabe dentro de los del editor? */
function withinLevels(perms, own) {
    return AREAS.every(a => LEVELS.indexOf(perms[a] || 'none') <= LEVELS.indexOf((own || {})[a] || 'none'));
}

/**
 * Alcance de tableros válido para la compañía y el editor. null = todos (solo si el editor no está limitado).
 * Ids que no son de la compañía se descartan.
 */
async function cleanScope(client, raw, companyId, access) {
    const scope = normalizeScope(raw);
    const own = access ? access.dashboards : null;
    if (scope === null) {
        if (own !== null && own !== undefined) throw fail(403, 'Solo puedes dar los tableros a los que tienes acceso');
        return null;
    }
    if (!scope.length) return [];
    const r = await client.query(`
        SELECT g.dashboard_group_id FROM mes_dashboards_group g
        JOIN mes_organizations o ON o.organization_id = g.organization_id
        WHERE o.company_id = $1 AND g.dashboard_group_id = ANY($2)`, [companyId, scope]);
    const ok = new Set(r.rows.map(x => x.dashboard_group_id));
    const list = scope.filter(id => ok.has(id));
    if (own && list.some(id => !own.includes(id))) throw fail(403, 'Solo puedes dar los tableros a los que tienes acceso');
    return list;
}

/** Rol visible para la compañía (plantilla o propio), o null. */
async function roleFor(client, roleId, companyId) {
    const id = parseInt(roleId, 10);
    if (!Number.isInteger(id)) return null;
    const r = await client.query(
        'SELECT * FROM mes_roles WHERE role_id = $1 AND (company_id IS NULL OR company_id = $2)', [id, companyId]);
    return r.rows[0] || null;
}

/**
 * Para POST/PUT /users: `role_id`, `dashboards` y `permissions` del cuerpo (solo si vienen).
 * role_id null = vuelve al rol viejo. dashboards null = los del rol. permissions = ajustes sobre el rol (null = ninguno);
 * cada ajuste ≤ el nivel del editor en esa área.
 */
async function userAccessFields(client, req, body, companyId) {
    const out = {};
    const access = await loadAccess(req);
    if (Object.prototype.hasOwnProperty.call(body, 'role_id')) {
        if (body.role_id === null || body.role_id === '') out.role_id = null;
        else {
            const role = await roleFor(client, body.role_id, companyId);
            if (!role) throw fail(400, 'Rol no válido');
            if (role.key === 'master' && role.company_id === null && !isMaster(access)) throw fail(403, 'Solo un Master da el rol Master');
            if (!withinLevels(normalizePermissions(role.permissions), access.permissions)) throw fail(403, 'No puedes dar un rol con más permisos que el tuyo');
            out.role_id = role.role_id;
        }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'dashboards')) {
        out.dashboards = await cleanScope(client, body.dashboards, companyId, access);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'permissions')) {
        const o = normalizeOverrides(body.permissions);
        if (o && !withinLevels(normalizePermissions(o), access.permissions)) throw fail(403, 'No puedes dar más permisos de los que tienes');
        out.permissions = o;
    }
    return out;
}

const shape = (r) => ({
    role_id: r.role_id, company_id: r.company_id, key: r.key, name: r.name, description: r.description || '',
    permissions: normalizePermissions(r.permissions), dashboards: normalizeScope(r.dashboards),
    is_system: !!r.is_system, users: Number(r.users || 0),
});

router.get('/roles', authenticateToken, requirePermission('users', 'view'), async (req, res) => {
    try {
        const company = await companyOf(req.user.user_id);
        if (!company) throw fail(403, 'Tu usuario no tiene compañía');
        const r = await pool.query(`
            SELECT r.*, (SELECT COUNT(DISTINCT u.user_id) FROM mes_users u
                         JOIN mes_users_org uo ON uo.user_id = u.user_id
                         JOIN mes_organizations o ON o.organization_id = uo.organization_id
                         WHERE u.role_id = r.role_id AND o.company_id = $1) AS users
            FROM mes_roles r
            WHERE r.company_id IS NULL OR r.company_id = $1
            ORDER BY (r.company_id IS NULL) DESC, r.role_id`, [company]);
        res.json({ errorsExistFlag: false, message: 'OK', areas: AREAS, levels: LEVELS, items: r.rows.map(shape) });
    } catch (e) { send(res, e, 'GET /roles'); }
});

/** Valida nombre, matriz y alcance del cuerpo. */
async function cleanRole(client, req, body, companyId) {
    const name = String(body.name || '').trim();
    if (!name) throw fail(400, 'Escribe el nombre');
    if (name.length > 60) throw fail(400, 'Nombre muy largo');
    const description = String(body.description || '').trim().slice(0, 200);
    const permissions = normalizePermissions(body.permissions);
    const access = await loadAccess(req);
    if (!withinLevels(permissions, access.permissions)) throw fail(403, 'No puedes dar más permisos de los que tienes');
    const dashboards = await cleanScope(client, body.dashboards === undefined ? null : body.dashboards, companyId, access);
    return { name, description, permissions, dashboards };
}

router.post('/roles', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    try {
        const company = await companyOf(req.user.user_id);
        if (!company) throw fail(403, 'Tu usuario no tiene compañía');
        const v = await cleanRole(pool, req, req.body || {}, company);
        const r = await pool.query(`
            INSERT INTO mes_roles (company_id, name, description, permissions, dashboards, is_system, created_by)
            VALUES ($1, $2, $3, $4, $5, FALSE, $6) RETURNING *`,
            [company, v.name, v.description, JSON.stringify(v.permissions), v.dashboards, req.user.user_id]);
        res.status(201).json({ errorsExistFlag: false, message: 'OK', items: shape(r.rows[0]) });
    } catch (e) { send(res, e, 'POST /roles'); }
});

router.put('/roles/:id', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    try {
        const company = await companyOf(req.user.user_id);
        const role = await roleFor(pool, req.params.id, company);
        if (!role) throw fail(404, 'Rol no encontrado');
        if (role.company_id === null) {
            // Plantillas: solo Master; Master no se edita (siempre control total). Valen para todas las compañías.
            if (!isMaster(await loadAccess(req))) throw fail(403, 'Las plantillas no se editan: crea una copia');
            if (role.key === 'master') throw fail(400, 'El rol Master no se edita');
        }
        const v = await cleanRole(pool, req, { ...(req.body || {}), ...(role.company_id === null ? { dashboards: null } : {}) }, company);
        const r = await pool.query(`
            UPDATE mes_roles SET name = $1, description = $2, permissions = $3, dashboards = $4, updated_date = CURRENT_TIMESTAMP
            WHERE role_id = $5 RETURNING *`,
            [v.name, v.description, JSON.stringify(v.permissions), v.dashboards, role.role_id]);
        forgetAll();
        res.json({ errorsExistFlag: false, message: 'OK', items: shape(r.rows[0]) });
    } catch (e) { send(res, e, 'PUT /roles'); }
});

router.delete('/roles/:id', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    try {
        const company = await companyOf(req.user.user_id);
        const role = await roleFor(pool, req.params.id, company);
        if (!role) throw fail(404, 'Rol no encontrado');
        if (role.company_id === null) throw fail(400, 'Las plantillas no se borran');
        const u = await pool.query('SELECT COUNT(*)::int AS n FROM mes_users WHERE role_id = $1', [role.role_id]);
        if (u.rows[0].n > 0) throw fail(409, `Tiene ${u.rows[0].n} usuario(s): cámbialos de rol primero`);
        await pool.query('DELETE FROM mes_roles WHERE role_id = $1', [role.role_id]);
        res.json({ errorsExistFlag: false, message: 'OK' });
    } catch (e) { send(res, e, 'DELETE /roles'); }
});

module.exports = router;
module.exports.userAccessFields = userAccessFields;
module.exports.withinLevels = withinLevels;
