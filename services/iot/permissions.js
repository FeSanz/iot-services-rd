// Roles y permisos por área y nivel — fase 1 (2026-12-04). Ver mes/docs/plan-roles.md.
//
// Matriz: { area: 'none' | 'view' | 'edit' | 'admin' }. Alcance de tableros: null = todos; lista = solo esos
// dashboard_group_id. El rol (mes_roles) trae su lista y el usuario (mes_users.dashboards) puede recortarla más.
// Mientras el usuario no tenga role_id, se usa su rol viejo (mes_users.role) con la plantilla equivalente:
// nadie pierde ni gana acceso en esta fase.
const pool = require('../../database/pool');

const LEVELS = ['none', 'view', 'edit', 'admin'];
// 'ai' (2026-12-10): conectar una IA externa por MCP (ver = conectar y consultar en solo lectura)
const AREAS = ['dashboards', 'control', 'devices', 'history', 'events', 'maintenance', 'manufacturing', 'users', 'api', 'ai'];

const all = (lvl) => Object.fromEntries(AREAS.map(a => [a, lvl]));
const only = (map) => ({ ...all('none'), ...map });

/** Plantillas del sistema (se copian en mes_roles con company_id NULL). */
const TEMPLATES = [
    // Master (2026-12-04): control total de la plataforma; además edita las plantillas. Solo un Master da este rol.
    { key: 'master', name: 'Master', description: 'Control total de la plataforma', permissions: all('admin') },
    { key: 'administrador', name: 'Administrador', description: 'Todo', permissions: all('admin') },
    {
        key: 'admin_tableros', name: 'Administrador de tableros', description: 'Crea y edita tableros y widgets',
        permissions: only({ dashboards: 'admin', control: 'view', history: 'view' }),
    },
    {
        key: 'operador', name: 'Operador', description: 'Ve tableros, opera controles y atiende alertas',
        permissions: only({ dashboards: 'view', control: 'edit', history: 'view', events: 'edit', maintenance: 'view' }),
    },
    { key: 'visualizador', name: 'Visualizador', description: 'Solo ve tableros', permissions: only({ dashboards: 'view', control: 'view' }) },
    // Fase 4: igual a lo que el rol Andon ya hacía (dispositivos e histórico incluidos), para migrar sin quitar nada
    {
        key: 'andon', name: 'Andon', description: 'Alertas, mantenimiento, dispositivos e histórico',
        permissions: only({ devices: 'edit', history: 'admin', events: 'edit', maintenance: 'edit' }),
    },
    {
        key: 'integrador', name: 'Integrador', description: 'Equipos, API y datos',
        permissions: only({ devices: 'edit', api: 'admin', history: 'view', dashboards: 'view' }),
    },
];

/** Rol viejo → plantilla de nombre y matriz que reproduce lo que ya podía hacer (menú y pantallas de hoy). */
const LEGACY = {
    SuperAdmin: 'administrador',
    Admin: 'administrador',
    Viewer: 'visualizador',
    Andon: 'andon',
    AccessManager: 'visualizador',
};
const LEGACY_MATRIX = {
    SuperAdmin: all('admin'),
    Admin: all('admin'),
    Viewer: only({ dashboards: 'view', control: 'view' }),
    Andon: only({ devices: 'edit', history: 'admin', events: 'edit', maintenance: 'edit' }), // hoy borra datos del histórico
    AccessManager: only({ dashboards: 'view', control: 'view', users: 'view' }),
};

const template = (key) => TEMPLATES.find(t => t.key === key) || null;

/** Matriz completa y válida (áreas que falten = 'none'; niveles raros = 'none'). */
function normalizePermissions(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const a of AREAS) out[a] = LEVELS.includes(src[a]) ? src[a] : 'none';
    return out;
}

/** Ajustes del usuario: solo áreas y niveles válidos. Vacío → null (= solo el rol). */
function normalizeOverrides(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const a of AREAS) if (LEVELS.includes(raw[a])) out[a] = raw[a];
    return Object.keys(out).length ? out : null;
}

/** Permisos finales: los del rol con los ajustes del usuario encima (pueden subir o bajar un área). */
function applyOverrides(base, overrides) {
    return normalizePermissions({ ...normalizePermissions(base), ...(normalizeOverrides(overrides) || {}) });
}

/** Lista de ids de tablero, o null (= todos). */
function normalizeScope(raw) {
    if (raw === null || raw === undefined) return null;
    if (!Array.isArray(raw)) return null;
    return [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n > 0))];
}

/** Alcance final: intersección del rol y del usuario (null = sin límite). */
function intersectScope(roleScope, userScope) {
    const r = normalizeScope(roleScope), u = normalizeScope(userScope);
    if (r === null) return u;
    if (u === null) return r;
    const set = new Set(r);
    return u.filter(id => set.has(id));
}

/** ¿Es Master? (rol de control total de la plataforma). */
const isMaster = (access) => !!access && access.roleKey === 'master';

/** ¿El nivel alcanza? `can(perms, 'dashboards', 'edit')`. */
function can(perms, area, level) {
    return LEVELS.indexOf((perms || {})[area] || 'none') >= LEVELS.indexOf(level);
}

/** Desde el rol viejo (sin role_id). */
function legacyAccess(role, userScope, overrides) {
    const t = template(LEGACY[role]) || template('visualizador');
    return {
        roleId: null, roleKey: t.key, roleName: t.name, legacyRole: role || null,
        permissions: applyOverrides(LEGACY_MATRIX[role] || LEGACY_MATRIX.Viewer, overrides), dashboards: normalizeScope(userScope),
        custom: normalizeOverrides(overrides),
    };
}

/**
 * Permisos de un usuario. Tolerante: si la tabla o las columnas aún no existen, usa el rol viejo.
 * Devuelve { roleId, roleKey, roleName, legacyRole, permissions, dashboards }.
 */
async function accessForUser(userId, legacyRole) {
    try {
        const r = await pool.query(`
            SELECT u.role, u.role_id, u.dashboards AS user_dashboards, u.permissions AS user_permissions,
                   r.key, r.name, r.permissions, r.dashboards AS role_dashboards
            FROM mes_users u
            LEFT JOIN mes_roles r ON r.role_id = u.role_id
            WHERE u.user_id = $1`, [userId]);
        const row = r.rows[0];
        if (!row) return legacyAccess(legacyRole, null);
        if (!row.role_id || !row.permissions) return legacyAccess(row.role || legacyRole, row.user_dashboards, row.user_permissions);
        return {
            roleId: row.role_id, roleKey: row.key || null, roleName: row.name, legacyRole: row.role || null,
            permissions: applyOverrides(row.permissions, row.user_permissions),
            dashboards: intersectScope(row.role_dashboards, row.user_dashboards),
            custom: normalizeOverrides(row.user_permissions), // ajustes propios (null = solo el rol)
        };
    } catch (e) {
        if (e && (e.code === '42P01' || e.code === '42703')) return legacyAccess(legacyRole, null); // sin tabla/columna
        throw e;
    }
}

module.exports = {
    LEVELS, AREAS, TEMPLATES, LEGACY, LEGACY_MATRIX, isMaster,
    normalizePermissions, normalizeOverrides, applyOverrides, normalizeScope, intersectScope, can, legacyAccess, accessForUser,
};
