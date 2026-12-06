const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const tokenService = require('../../middleware/tokenService');
const pool = require('../../database/pool');
const { hashPassword } = require('../../lib/passwords');
const crypto = require('crypto');
const { sendInvite, sendResetLink, defaultPassword, defaultPasswordWire } = require('./password_reset');
const { smtpConfigured } = require('../email/mailer');
const { companyOf, isSetupMode } = require('../../middleware/roles');
const { forgetAccess, requirePermission, hasPermission, loadAccess } = require('../../middleware/permissions');
const { accessForUser, normalizePermissions, LEGACY_MATRIX, isMaster } = require('./permissions');
const rolesRouter = require('./roles');
const { userAccessFields, withinLevels } = rolesRouter;

// Fase 4 de roles (2026-12-04): las rutas piden Usuarios (ver / editar / administrar) en lugar del rol viejo.
// Además nadie edita, desactiva ni borra a alguien con más permisos que él, ni da un rol base mayor que el suyo.

/** ¿Los permisos de `target` caben en los míos? */
async function canManage(req, target) {
    const me = await loadAccess(req);
    const them = await accessForUser(target.user_id, target.role);
    if (isMaster(them) && !isMaster(me)) return false; // a un Master solo lo toca otro Master
    return withinLevels(them.permissions, me.permissions);
}
/** ¿Puedo dar el rol base `role`? (equivale a su matriz vieja) */
async function canGiveBaseRole(req, role) {
    const mine = (await loadAccess(req)).permissions;
    return withinLevels(normalizePermissions(LEGACY_MATRIX[role]), mine);
}

// Roles por compañía (fase 3): /roles va en este mismo router.
router.use(rolesRouter);

// Seguridad (2026-12-03):
//  - Ver usuarios: Admin, SuperAdmin o AccessManager, solo de su compañía. La contraseña ya no se devuelve (password: '').
//  - Crear / editar / activar / eliminar: Admin o SuperAdmin, solo usuarios y organizaciones de su compañía.
//    Solo un SuperAdmin crea, edita o asigna el rol SuperAdmin. Nadie se desactiva, se elimina ni se cambia el rol a sí mismo.
//  - Contraseñas: se guarda el hash (lib/passwords.js). Al editar, vacía o igual a la guardada = se conserva.
//  - Configuración inicial (sin ningún SuperAdmin): el token de /getToken puede crear el primer usuario.
//  - Fase 3 de roles (2026-12-04): `role_id` (rol nuevo; null = rol viejo) y `dashboards` (null = los del rol) son
//    opcionales en POST/PUT: si no vienen, no cambian. Nadie da un rol ni tableros por encima de los suyos.

const VALID_ROLES = ['SuperAdmin', 'Admin', 'Viewer', 'Andon', 'AccessManager'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const deny = (res, status, message) => res.status(status).json({ errorsExistFlag: true, message, error: message });

/** Ids de organización (de la lista recibida) que pertenecen a la compañía. */
async function orgsInCompany(client, companyId, organizations) {
    const ids = Array.from(new Set((Array.isArray(organizations) ? organizations : [])
        .map(o => parseInt(o && o.org_id, 10)).filter(n => Number.isInteger(n) && n > 0)));
    if (!ids.length || !companyId) return [];
    const r = await client.query('SELECT organization_id FROM mes_organizations WHERE company_id = $1 AND organization_id = ANY($2)', [companyId, ids]);
    return r.rows.map(x => x.organization_id);
}

/** Usuario objetivo dentro de la compañía de quien edita (o null). */
async function targetInCompany(client, userId, companyId) {
    if (!Number.isInteger(userId) || !companyId) return null;
    const r = await client.query(`
        SELECT u.user_id, u.role, u.role_id, u.password FROM mes_users u
        WHERE u.user_id = $1 AND EXISTS (
            SELECT 1 FROM mes_users_org uo JOIN mes_organizations o ON o.organization_id = uo.organization_id
            WHERE uo.user_id = u.user_id AND o.company_id = $2)`, [userId, companyId]);
    return r.rows[0] || null;
}

const isSetupToken = (req) => req.user && req.user.setup === true && Number(req.user.user_id) === 0;

//obtener usuarios por organización
router.get('/users', authenticateToken, requirePermission('users', 'view'), async (req, res) => {
    const { organizations, company_id } = req.query;

    try {
        const myCompany = await companyOf(req.user.user_id);
        if (!myCompany) return deny(res, 403, 'Tu usuario no tiene compañía');
        let orgArray = [];

        if (company_id) {
            if (Number(company_id) !== Number(myCompany)) return deny(res, 403, 'No puedes ver usuarios de otra compañía');
            const orgsResult = await pool.query(`SELECT organization_id FROM mes_organizations WHERE company_id = $1`, [myCompany]);
            orgArray = orgsResult.rows.map(row => row.organization_id);
        } else if (organizations) {
            const asked = String(organizations).split(',').map(id => ({ org_id: id.trim() }));
            orgArray = await orgsInCompany(pool, myCompany, asked);
        }

        if (orgArray.length === 0) {
            return res.status(400).json({
                errorsExistFlag: true,
                message: 'Se requiere al menos un organization_id válido o un company_id con organizaciones.'
            });
        }

        // password: '' → el frontend anterior (que la decodificaba para editar) sigue abriendo el formulario
        const query = `
            SELECT
                u.user_id, u.name, u.email, u.role, u.type, u.level, u.rfid, '' AS password, u.enabled_flag, u.must_reset,
                u.role_id, (SELECT r.name FROM mes_roles r WHERE r.role_id = u.role_id) AS role_name, u.dashboards,
                u.permissions AS custom_permissions,
                json_agg(DISTINCT jsonb_build_object('org_id', o.organization_id, 'org_name', o.name, 'org_code', o.code)) AS organizations
            FROM mes_users u
            JOIN mes_users_org uo ON u.user_id = uo.user_id
            JOIN mes_organizations o ON o.organization_id = uo.organization_id
            WHERE o.organization_id = ANY($1)
            GROUP BY u.user_id;
        `;

        const result = await pool.query(query, [orgArray]);
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: result.rows.length,
            // La contraseña inicial solo la ve un Super Administrador
            ...(req.user.role === 'SuperAdmin' ? { defaultPassword: defaultPassword() } : {}),
            items: result.rows
        });

    } catch (error) {
        console.error('Error al obtener usuarios:', error);
        res.status(500).json({ error: 'Error al consultar usuarios' });
    }
});

//Nuevo usuario
router.post('/users', authenticateToken, async (req, res) => {
    const { role, name, type, password, email, enabled_flag, organizations } = req.body;
    const client = await pool.connect();
    try {
        const setup = isSetupToken(req) && await isSetupMode();
        if (!setup && !(await hasPermission(req, 'users', 'edit'))) return deny(res, 403, 'No tienes permiso para esta acción');
        if (!setup && VALID_ROLES.includes(role) && !(await canGiveBaseRole(req, role))) return deny(res, 403, 'No puedes dar un rol con más permisos que el tuyo');
        if (!VALID_ROLES.includes(role)) return deny(res, 400, 'Rol no válido');
        if (role === 'SuperAdmin' && req.user.role !== 'SuperAdmin') return deny(res, 403, 'Solo un Super Administrador asigna ese rol');
        if (!String(name || '').trim()) return deny(res, 400, 'Falta el nombre');
        if (!EMAIL.test(String(email || '').trim())) return deny(res, 400, 'Correo no válido');
        // 2026-12-05: el usuario nace con la contraseña inicial y `must_reset`: al entrar por primera vez se le manda
        // el enlace para crear la suya (no se envía correo al crearlo). Solo el alta inicial (setup) trae contraseña.
        if (setup && !password) return deny(res, 400, 'Falta la contraseña');

        const dup = await client.query('SELECT 1 FROM mes_users WHERE LOWER(email) = LOWER($1)', [String(email).trim()]);
        if (dup.rowCount) return deny(res, 409, 'Ya existe un usuario con ese correo');

        let orgIds;
        if (setup) {
            orgIds = (organizations || []).map(o => parseInt(o.org_id, 10)).filter(n => !isNaN(n));
        } else {
            orgIds = await orgsInCompany(client, await companyOf(req.user.user_id), organizations);
        }
        if (!orgIds.length) return deny(res, 400, 'Elige al menos una organización de tu compañía');
        const extra = setup ? {} : await userAccessFields(client, req, req.body || {}, await companyOf(req.user.user_id));

        await client.query('BEGIN');
        // 1. Insertar usuario (con hash de la contraseña)
        const insertUserResult = await client.query(
            `INSERT INTO mes_users (role, name, type, password, email, enabled_flag, must_reset)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING user_id`,
            [role, String(name).trim(), type || 'USER', hashPassword(setup ? password : defaultPasswordWire()), String(email).trim(), enabled_flag === 'N' ? 'N' : 'Y', !setup]
        );
        const user_id = insertUserResult.rows[0].user_id;
        if ('role_id' in extra || 'dashboards' in extra || 'permissions' in extra) {
            await client.query('UPDATE mes_users SET role_id = $1, dashboards = $2, permissions = $3 WHERE user_id = $4',
                [extra.role_id ?? null, extra.dashboards ?? null, extra.permissions ? JSON.stringify(extra.permissions) : null, user_id]);
        }
        // 2. Insertar relaciones user-org
        for (const orgId of orgIds) {
            await client.query(
                `INSERT INTO mes_users_org (user_id, organization_id) VALUES ($1, $2)`,
                [user_id, orgId]
            );
        }
        await client.query('COMMIT');
        res.status(201).json({ errorsExistFlag: false, message: 'OK', user_id, must_reset: !setup });

    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.status) return deny(res, error.status, error.message);
        console.error('Error al crear usuario:', error);
        res.status(500).json({ error: 'Error al crear usuario' });
    } finally {
        client.release();
    }
});

// «Restablecer contraseña» (2026-12-05): le manda el enlace a su correo y lo obliga a usarlo para volver a entrar.
// Nadie le pone la contraseña: la elige él.
router.post('/users/:user_id/reset-password', authenticateToken, requirePermission('users', 'edit'), async (req, res) => {
    try {
        const id = parseInt(req.params.user_id, 10);
        const target = await targetInCompany(pool, id, await companyOf(req.user.user_id));
        if (!target) return deny(res, 404, 'Usuario no encontrado');
        if (id !== Number(req.user.user_id) && !(await canManage(req, target))) return deny(res, 403, 'Ese usuario tiene más permisos que tú');
        if (!smtpConfigured()) return deny(res, 400, 'El correo no está configurado');
        const u = (await pool.query('SELECT user_id, name, email FROM mes_users WHERE user_id = $1', [id])).rows[0];
        const r = await sendResetLink(u, req);
        if (!r.ok) return deny(res, 502, 'No se pudo enviar el correo');
        if (id !== Number(req.user.user_id)) {
            await pool.query('UPDATE mes_users SET must_reset = true WHERE user_id = $1', [id]);
            tokenService.revokeAllUserTokens(id);
        }
        res.json({ errorsExistFlag: false, message: 'Enlace enviado' });
    } catch (error) {
        console.error('Error al restablecer:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al enviar' });
    }
});

// Enviar (o reenviar) el enlace para que el usuario cree su contraseña
router.post('/users/:user_id/invite', authenticateToken, requirePermission('users', 'edit'), async (req, res) => {
    try {
        const id = parseInt(req.params.user_id, 10);
        const target = await targetInCompany(pool, id, await companyOf(req.user.user_id));
        if (!target) return deny(res, 404, 'Usuario no encontrado');
        if (!smtpConfigured()) return deny(res, 400, 'El correo no está configurado');
        const u = (await pool.query('SELECT user_id, name, email FROM mes_users WHERE user_id = $1', [id])).rows[0];
        const r = await sendInvite(u, req);
        if (!r.ok) return deny(res, 502, 'No se pudo enviar el correo');
        res.json({ errorsExistFlag: false, message: 'Enlace enviado' });
    } catch (error) {
        console.error('Error al invitar:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al enviar' });
    }
});

// Force logout - Admin solamente
router.get('/force-logout/:userId', authenticateToken, requirePermission('users', 'edit'), (req, res) => {
    try {
        const userId = parseInt(req.params.userId);

        if (isNaN(userId)) {
            return res.status(400).json({
                errorsExistFlag: true,
                message: 'ID de usuario inválido'
            });
        }

        tokenService.revokeAllUserTokens(userId);

        res.json({
            errorsExistFlag: false,
            message: `Todas las sesiones del usuario ${userId} han sido cerradas`
        });
    } catch (error) {
        console.error('Error forzando logout:', error);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al cerrar sesiones'
        });
    }
});

router.put('/users/:user_id', authenticateToken, requirePermission('users', 'edit'), async (req, res) => {
    const user_id = parseInt(req.params.user_id, 10);
    const { role, name, type, password, email, enabled_flag, organizations } = req.body;

    const client = await pool.connect();

    try {
        const myCompany = await companyOf(req.user.user_id);
        const target = await targetInCompany(client, user_id, myCompany);
        if (!target) return deny(res, 404, 'Usuario no encontrado');
        const isSelf = user_id === Number(req.user.user_id);
        const amSuper = req.user.role === 'SuperAdmin';
        if (!VALID_ROLES.includes(role)) return deny(res, 400, 'Rol no válido');
        if (!amSuper && (target.role === 'SuperAdmin' || role === 'SuperAdmin')) return deny(res, 403, 'Solo un Super Administrador edita ese rol');
        if (isSelf && role !== target.role) return deny(res, 400, 'No puedes cambiar tu propio rol');
        if (!isSelf && !(await canManage(req, target))) return deny(res, 403, 'Ese usuario tiene más permisos que tú');
        if (role !== target.role && !(await canGiveBaseRole(req, role))) return deny(res, 403, 'No puedes dar un rol con más permisos que el tuyo');
        if (isSelf && enabled_flag === 'N') return deny(res, 400, 'No puedes desactivarte a ti mismo');
        if (!String(name || '').trim()) return deny(res, 400, 'Falta el nombre');
        if (!EMAIL.test(String(email || '').trim())) return deny(res, 400, 'Correo no válido');
        const dup = await client.query('SELECT 1 FROM mes_users WHERE LOWER(email) = LOWER($1) AND user_id <> $2', [String(email).trim(), user_id]);
        if (dup.rowCount) return deny(res, 409, 'Ya existe un usuario con ese correo');

        const orgIds = await orgsInCompany(client, myCompany, organizations);
        if (!orgIds.length) return deny(res, 400, 'Elige al menos una organización de tu compañía');
        const extra = await userAccessFields(client, req, req.body || {}, myCompany);
        if (isSelf && 'role_id' in extra && extra.role_id !== (target.role_id ?? null)) return deny(res, 400, 'No puedes cambiar tu propio rol');
        if (isSelf && 'dashboards' in extra) delete extra.dashboards; // tus tableros no se cambian aquí
        if (isSelf && 'permissions' in extra) delete extra.permissions; // ni tus permisos

        // Contraseña: vacía o la misma guardada → se conserva; otra → hash nuevo
        // 2026-12-05: a otro usuario no se le pone contraseña (se le manda el enlace con «Restablecer contraseña»).
        const keep = !isSelf || !password || password === target.password;
        const newPassword = keep ? target.password : hashPassword(password);

        await client.query('BEGIN');

        // 1. Actualizar usuario
        await client.query(
            `UPDATE mes_users
       SET role = $1, name = $2, type = $3, password = $4, email = $5, enabled_flag = $6
       WHERE user_id = $7`,
            [role, String(name).trim(), type || 'USER', newPassword, String(email).trim(), enabled_flag === 'N' ? 'N' : 'Y', user_id]
        );

        if ('role_id' in extra) await client.query('UPDATE mes_users SET role_id = $1 WHERE user_id = $2', [extra.role_id, user_id]);
        if ('dashboards' in extra) await client.query('UPDATE mes_users SET dashboards = $1 WHERE user_id = $2', [extra.dashboards, user_id]);
        if ('permissions' in extra) await client.query('UPDATE mes_users SET permissions = $1 WHERE user_id = $2',
            [extra.permissions ? JSON.stringify(extra.permissions) : null, user_id]);

        // 2. Relaciones: se reemplazan solo las de esta compañía (las de otras compañías se respetan)
        await client.query(`
            DELETE FROM mes_users_org WHERE user_id = $1
              AND organization_id IN (SELECT organization_id FROM mes_organizations WHERE company_id = $2)`, [user_id, myCompany]);

        // 3. Insertar nuevas relaciones
        for (const orgId of orgIds) {
            await client.query(
                `INSERT INTO mes_users_org (user_id, organization_id) VALUES ($1, $2)`,
                [user_id, orgId]
            );
        }
        await client.query('COMMIT');

        tokenService.revokeAllUserTokens(user_id);
        forgetAccess(user_id);
        res.status(200).json({
            errorsExistFlag: false,
            message: 'OK',
            user_id
        });

    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.status) return deny(res, error.status, error.message);
        console.error('Error al actualizar usuario:', error);
        res.status(500).json({ error: 'Error al actualizar usuario' });
    } finally {
        client.release();
    }
});

router.put('/users/:user_id/status', authenticateToken, requirePermission('users', 'edit'), async (req, res) => {
    const user_id = parseInt(req.params.user_id, 10);
    const { enabled_flag } = req.body;

    if (!['Y', 'N'].includes(enabled_flag)) {
        return res.status(400).json({ error: 'Valor inválido para enabled_flag. Debe ser "Y" o "N".' });
    }

    try {
        const target = await targetInCompany(pool, user_id, await companyOf(req.user.user_id));
        if (!target) return deny(res, 404, 'Usuario no encontrado');
        if (target.role === 'SuperAdmin' && req.user.role !== 'SuperAdmin') return deny(res, 403, 'Solo un Super Administrador cambia a otro Super Administrador');
        if (user_id === Number(req.user.user_id) && enabled_flag === 'N') return deny(res, 400, 'No puedes desactivarte a ti mismo');
        if (user_id !== Number(req.user.user_id) && !(await canManage(req, target))) return deny(res, 403, 'Ese usuario tiene más permisos que tú');

        const result = await pool.query(
            `UPDATE mes_users SET enabled_flag = $1 WHERE user_id = $2 RETURNING user_id`,
            [enabled_flag, user_id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: 'Usuario no encontrado' });
        }

        tokenService.revokeAllUserTokens(user_id);
        forgetAccess(user_id);
        res.status(200).json({
            errorsExistFlag: false,
            message: 'OK',
            user_id: result.rows[0].user_id
        });
    } catch (error) {
        console.error('Error al actualizar estado del usuario:', error);
        res.status(500).json({ error: 'Error interno al actualizar el estado del usuario' });
    }
});

router.delete('/users/:id', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    const userId = parseInt(req.params.id, 10);
    const client = await pool.connect();

    try {
        const target = await targetInCompany(client, userId, await companyOf(req.user.user_id));
        if (!target) return deny(res, 404, 'Usuario no encontrado');
        if (target.role === 'SuperAdmin' && req.user.role !== 'SuperAdmin') return deny(res, 403, 'Solo un Super Administrador elimina a otro Super Administrador');
        if (userId === Number(req.user.user_id)) return deny(res, 400, 'No puedes eliminarte a ti mismo');
        if (!(await canManage(req, target))) return deny(res, 403, 'Ese usuario tiene más permisos que tú');

        await client.query('BEGIN');

        // 1. Eliminar relaciones con organizaciones
        await client.query(
            'DELETE FROM mes_users_org WHERE user_id = $1',
            [userId]
        );

        // 2. Eliminar usuario (sin devolver la contraseña)
        const result = await client.query(
            'DELETE FROM mes_users WHERE user_id = $1 RETURNING user_id, name, email, role',
            [userId]
        );

        if (result.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                errorsExistFlag: true,
                error: 'Usuario no encontrado'
            });
        }

        await client.query('COMMIT');
        tokenService.revokeAllUserTokens(userId);
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            result: result.rows[0]
        });

    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al eliminar usuario:', error);
        res.status(500).json({
            errorsExistFlag: true,
            error: 'Error al eliminar usuario'
        });
    } finally {
        client.release();
    }
});

//Obtener cantidad de usuarios superAdmin (público: la app lo usa para saber si falta la configuración inicial)
router.get('/userNumber', async (req, res) => {
    try {
        const query = `SELECT COUNT(*) AS user_count FROM MES_USERS WHERE ROLE = 'SuperAdmin'`;

        const result = await pool.query(query);

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: result.rowCount,
            items: result.rows[0].user_count
        });

    } catch (error) {
        console.error('Error al obtener usuarios:', error);
        res.status(500).json({ error: 'Error al consultar número de usuarios' });
    }
});
module.exports = router;
