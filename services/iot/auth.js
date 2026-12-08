const express = require('express');
const jwt = require('jsonwebtoken');
const router = express.Router();
const pool = require('../../database/pool');
const { verifyPassword, hashPassword } = require('../../lib/passwords');
const { isSetupMode } = require('../../middleware/roles');
const authenticateToken = require('../../middleware/authenticateToken');
const { accessForUser } = require('./permissions');

// Límite de intentos fallidos de login (en memoria, por correo + IP): 8 fallos → 15 min de espera. 2026-12-03.
const MAX_FAILS = 8;
const LOCK_MS = 15 * 60 * 1000;
const fails = new Map(); // key → { count, until }
const failKey = (req, email) => String(email).toLowerCase() + '|' + (req.ip || '');
function lockedFor(key) {
    const f = fails.get(key);
    if (!f) return 0;
    if (f.until && f.until > Date.now()) return f.until - Date.now();
    if (f.until && f.until <= Date.now()) fails.delete(key);
    return 0;
}
function registerFail(key) {
    const f = fails.get(key) || { count: 0, until: 0 };
    f.count += 1;
    if (f.count >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.count = 0; }
    fails.set(key, f);
    if (fails.size > 5000) fails.delete(fails.keys().next().value);
}

require('dotenv').config(); // para usar JWT_SECRET
const sessions = require('./sessions');

function generateToken(user, sid) {
    return jwt.sign(
        {
            user_id: user.user_id,
            role: user.role,
            name: user.name,
            type: user.type,
            level: user.level,
            ...(sid ? { sid } : {})
        },
        process.env.JWT_SECRET,
        // Con sesión (sid) vence por inactividad (ver sessions.js); el token solo lleva un tope largo
        sid ? { expiresIn: sessions.MAX_AGE, jwtid: sid } : { expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
    );
}

/**
 * Datos de sesión del usuario (lo que guarda la app en `userData`): compañía, organizaciones, ajustes,
 * rol, permisos, tableros y preferencias. Lo usan /login y /session/me, así ambos responden igual.
 */
async function sessionItems(user) {
    const company = await pool.query(`
        SELECT
            C.company_id AS "CompanyId",
            C.name AS "Name",
            json_agg(DISTINCT jsonb_build_object(
                'OrganizationId', O.organization_id, 
                'Code', O.code,
                'Name', O.name, 
                'Location', O.location, 
                'WorkMethod', O.work_method, 
                'BUId', O.bu_id, 
                'Coordinates', O.coordinates)
            ) AS "Organizations",
            CASE
                WHEN COUNT(S.company_id) > 0 THEN
                    json_agg(DISTINCT jsonb_build_object(
                        'Name', S.name,
                        'Value', S.value,
                        'Type', S.type, 
                        'EnabledFlag', S.enabled_flag,
                        'UpdatedBy', S.updated_by, 
                        'UpdatedDate', S.updated_date)
                    )
                ELSE NULL
            END AS "Settings"
        FROM MES_USERS U
        INNER JOIN MES_USERS_ORG UO ON U.user_id = UO.user_id
        INNER JOIN MES_ORGANIZATIONS O ON UO.organization_id = O.organization_id
        INNER JOIN MES_COMPANIES C ON O.company_id = C.company_id
        LEFT JOIN MES_SETTINGS S ON C.company_id = S.company_id
        WHERE U.user_id = $1
        GROUP BY C.company_id, C.name
    `, [user.user_id]);
    // Permisos por área y alcance de tableros (fase 1 de roles, 2026-12-04). Si falla, sigue como antes.
    let access = null;
    try { access = await accessForUser(user.user_id, user.role); } catch (e) { console.error('Permisos del usuario:', e.message); }
    // Tema general del usuario (2026-12-04). Tolerante: sin la columna, sigue igual.
    let preferences = null;
    try { preferences = (await pool.query('SELECT preferences FROM mes_users WHERE user_id = $1', [user.user_id])).rows[0]?.preferences || null; }
    catch (e) { if (e.code !== '42703') console.error('Preferencias del usuario:', e.message); }
    // Sin tema propio: el tema por defecto de su compañía (2026-12-07, lo define un Master)
    if (!preferences && company.rows[0]) {
        try { preferences = (await pool.query('SELECT default_preferences FROM mes_companies WHERE company_id = $1', [company.rows[0].CompanyId])).rows[0]?.default_preferences || null; }
        catch (e) { if (e.code !== '42703') console.error('Tema por defecto:', e.message); }
    }
    return {
        UserId: user.user_id,
        Role: user.role,
        Name: user.name,
        Type: user.type,
        Level: user.level,
        Company: company.rows[0],
        Preferences: preferences,
        ...(access ? { RoleId: access.roleId, RoleKey: access.roleKey, RoleName: access.roleName, Permissions: access.permissions, Dashboards: access.dashboards } : {})
    };
}

/** Último correo de restablecer enviado desde el login, por usuario. */
const resetMailAt = new Map();

router.post('/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(401).json({ errorsExistFlag: true, message: 'Completa todos los campos' });
    }

    const key = failKey(req, email);
    const wait = lockedFor(key);
    if (wait > 0) {
        return res.status(429).json({ errorsExistFlag: true, message: `Demasiados intentos. Intenta en ${Math.ceil(wait / 60000)} min` });
    }

    try {
        const userResult = await pool.query(`
            SELECT user_id, role, password, name, type, level, enabled_flag, email, must_reset
            FROM mes_users
            WHERE email = $1
        `, [email]);

        if (userResult.rowCount === 0) {
            registerFail(key);
            return res.status(401).json({ errorsExistFlag: true, message: 'Usuario o contraseña incorrectos' });
        }

        const user = userResult.rows[0]; 

        // Contraseña con hash (scrypt); las anteriores sin hash siguen funcionando
        const check = verifyPassword(password, user.password);
        if (!check.ok) {
            registerFail(key);
            return res.status(401).json({ errorsExistFlag: true, message: 'Usuario o contraseña incorrectos' });
        }
        fails.delete(key);
        // Con PASSWORD_REHASH_ON_LOGIN=true se guarda el hash al entrar (activar cuando todos los servidores tengan esta versión)
        if (check.legacy && process.env.PASSWORD_REHASH_ON_LOGIN === 'true') {
            pool.query('UPDATE mes_users SET password = $1 WHERE user_id = $2', [hashPassword(password), user.user_id])
                .catch(e => console.error('No se pudo guardar el hash de la contraseña:', e.message));
        }

        if (user.enabled_flag !== 'Y') {
            return res.status(403).json({ errorsExistFlag: true, message: 'Cuenta desactivada' });
        }

        // Contraseña inicial o restablecimiento pedido (2026-12-05): no se entra; se manda el enlace a su correo.
        if (user.must_reset) {
            const { sendResetLink } = require('./password_reset');
            const last = resetMailAt.get(user.user_id) || 0;
            let sent = true;
            if (Date.now() - last > 2 * 60 * 1000) {   // no más de un correo cada 2 min
                resetMailAt.set(user.user_id, Date.now());
                const r = await sendResetLink({ user_id: user.user_id, name: user.name, email: user.email }, req);
                sent = !!(r && r.ok);
                if (!sent) resetMailAt.delete(user.user_id);
            }
            const [u, d] = String(user.email).split('@');
            const masked = u.slice(0, 2) + '***@' + (d || '');
            return res.status(403).json({
                errorsExistFlag: true, code: 'PASSWORD_RESET_REQUIRED', mailSent: sent, email: masked,
                message: sent ? `Debes restablecer tu contraseña. Enviamos un enlace a ${masked}` : 'Debes restablecer tu contraseña, pero el correo no salió. Avisa a tu administrador',
            });
        }

        // Cada inicio de sesión queda registrado (2026-12-07): se puede ver y cerrar desde Perfil o Usuarios.
        const sid = sessions.newSessionId();
        const token = generateToken(user, sid); // ✅ Generar el token
        await sessions.createSession(sid, user.user_id, req);
        // Actividad (2026-12-07): último ingreso y conteo. Tolerante: sin las columnas, sigue igual.
        pool.query('UPDATE mes_users SET last_login_at = now(), last_seen_at = now(), login_count = COALESCE(login_count, 0) + 1 WHERE user_id = $1', [user.user_id])
            .catch(e => { if (e.code !== '42703') console.error('Último ingreso:', e.message); });
        const items = await sessionItems(user);

        return res.json({ errorsExistFlag: false, message: 'OK', token, items });
    } catch (error) {
        console.error('Error en login:', error);
        return res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});


/**
 * Sesión vigente (2026-12-07): lo mismo que `items` de /login, leído ahora de la BD. La app lo consulta cada
 * minuto y al navegar, así un cambio de rol, permisos, tableros u organizaciones se ve sin volver a entrar.
 * Usuario borrado o desactivado → 401 (la app cierra la sesión).
 */
router.get('/session/me', authenticateToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const r = await pool.query('SELECT user_id, role, name, type, level, enabled_flag FROM mes_users WHERE user_id = $1', [req.user.user_id]);
        const user = r.rows[0];
        if (!user || user.enabled_flag !== 'Y') return res.status(401).json({ errorsExistFlag: true, message: 'Cuenta desactivada' });
        // Última actividad (2026-12-07): como mucho una escritura cada 2 min por usuario
        pool.query(`UPDATE mes_users SET last_seen_at = now() WHERE user_id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '2 minutes')`, [user.user_id])
            .catch(e => { if (e.code !== '42703') console.error('Última actividad:', e.message); });
        res.json({ errorsExistFlag: false, message: 'OK', items: await sessionItems(user) });
    } catch (e) {
        console.error('session/me:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/** Permisos vigentes del usuario de la sesión (para refrescar sin volver a entrar). 2026-12-04. */
router.get('/permissions/me', authenticateToken, async (req, res) => {
    try {
        const a = await accessForUser(req.user.user_id, req.user.role);
        res.json({ errorsExistFlag: false, message: 'OK', items: { RoleId: a.roleId, RoleKey: a.roleKey, RoleName: a.roleName, Permissions: a.permissions, Dashboards: a.dashboards } });
    } catch (e) {
        console.error('permissions/me:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/**
 * Equipo desde el que se usa la app (2026-12-07, auditoría): la app lo manda al entrar y al abrir con sesión.
 * body: { key, platform, model, manufacturer, os, appVersion, browser, login }. Un registro por usuario y equipo.
 */
router.post('/session/device', authenticateToken, async (req, res) => {
    try {
        const uid = Number(req.user && req.user.user_id);
        if (!uid) return res.status(403).json({ errorsExistFlag: true, message: 'Sin usuario' });
        const b = req.body || {};
        const s = (v, n = 80) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, n) : null;
        const key = s(b.key, 120);
        if (!key) return res.status(400).json({ errorsExistFlag: true, message: 'Falta el equipo' });
        const platform = ['web', 'android', 'ios'].includes(b.platform) ? b.platform : 'web';
        // La sesión de este token guarda su equipo (al entrar)
        if (b.login === true) await sessions.setSessionDevice(req.user.sid, { key, platform, os: s(b.os), browser: s(b.browser), model: s(b.model), appVersion: s(b.appVersion, 30) });
        // Solo un inicio de sesión registra un equipo nuevo; al abrir la app solo se actualiza el que ya existe.
        if (b.login !== true) {
            await pool.query(`UPDATE mes_user_devices SET last_seen = now(), app_version = COALESCE($3, app_version), browser = COALESCE($4, browser)
                               WHERE user_id = $1 AND device_key = $2`, [uid, key, s(b.appVersion, 30), s(b.browser)]);
            return res.json({ errorsExistFlag: false, message: 'OK' });
        }
        await pool.query(`
            INSERT INTO mes_user_devices (user_id, device_key, platform, model, manufacturer, os, app_version, browser, login_count)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (user_id, device_key) DO UPDATE SET platform = EXCLUDED.platform, model = EXCLUDED.model,
                manufacturer = EXCLUDED.manufacturer, os = EXCLUDED.os, app_version = EXCLUDED.app_version, browser = EXCLUDED.browser,
                last_seen = now(), login_count = mes_user_devices.login_count + EXCLUDED.login_count`,
            [uid, key, platform, s(b.model), s(b.manufacturer), s(b.os), s(b.appVersion, 30), s(b.browser), b.login === true ? 1 : 0]);
        res.json({ errorsExistFlag: false, message: 'OK' });
    } catch (e) {
        if (e.code === '42P01') return res.json({ errorsExistFlag: false, message: 'Sin tabla de equipos' });
        console.error('session/device:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/** Mis sesiones abiertas (2026-12-07). `current` marca la de este token. */
router.get('/session/list', authenticateToken, async (req, res) => {
    try {
        const uid = Number(req.user && req.user.user_id);
        if (!uid) return res.status(403).json({ errorsExistFlag: true, message: 'Sin usuario' });
        const items = (await sessions.listSessions(uid)).map(x => ({ ...x, ip: undefined, current: x.session_id === req.user.sid }));
        res.json({ errorsExistFlag: false, message: 'OK', items, tracked: !!req.user.sid, idleHours: sessions.IDLE_HOURS });
    } catch (e) {
        console.error('session/list:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/** Cerrar una de mis sesiones; `all` = todas menos esta. */
router.post('/session/revoke', authenticateToken, async (req, res) => {
    try {
        const uid = Number(req.user && req.user.user_id);
        if (!uid) return res.status(403).json({ errorsExistFlag: true, message: 'Sin usuario' });
        const b = req.body || {};
        const n = b.all === true
            ? await sessions.revokeSessions(uid, { exceptSid: req.user.sid || '-', by: uid, reason: 'otras' })
            : (typeof b.sid === 'string' && b.sid ? await sessions.revokeSessions(uid, { sid: b.sid, by: uid, reason: 'usuario' }) : 0);
        res.json({ errorsExistFlag: false, message: 'OK', closed: n });
    } catch (e) {
        console.error('session/revoke:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/** Salir: cierra la sesión de este token. */
router.post('/session/logout', authenticateToken, async (req, res) => {
    try {
        if (req.user.sid) await sessions.revokeSessions(Number(req.user.user_id), { sid: req.user.sid, by: Number(req.user.user_id), reason: 'salir' });
        res.json({ errorsExistFlag: false, message: 'OK' });
    } catch (e) {
        console.error('session/logout:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

/** Preferencias de apariencia: solo claves y valores conocidos. */
function cleanPreferences(raw) {
    const p = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    if (typeof p.theme === 'string' && /^[a-z0-9_-]{1,30}$/.test(p.theme)) out.theme = p.theme;
    if (p.mode === 'light' || p.mode === 'dark') out.mode = p.mode;
    if (p.dashboards === 'own' || p.dashboards === 'theme') out.dashboards = p.dashboards;
    // Marca de «lo eligió un Master» (2026-12-07): la app la usa para aplicarlo sin volver a entrar
    if (Number.isFinite(Number(p.assigned)) && Number(p.assigned) > 0) out.assigned = Math.floor(Number(p.assigned));
    return out;
}

/** Guarda el tema general del usuario de la sesión (plantilla, claro/oscuro, tableros). 2026-12-04. */
router.put('/preferences', authenticateToken, async (req, res) => {
    try {
        const prefs = cleanPreferences(req.body && req.body.preferences);
        delete prefs.assigned; // el propio usuario no la pone: al elegir él, deja de ser «asignado»
        if (!req.user || !Number(req.user.user_id)) return res.status(403).json({ errorsExistFlag: true, message: 'Sin usuario' });
        await pool.query('UPDATE mes_users SET preferences = $1 WHERE user_id = $2', [JSON.stringify(prefs), req.user.user_id]);
        res.json({ errorsExistFlag: false, message: 'OK', items: prefs });
    } catch (e) {
        if (e.code === '42703') return res.status(503).json({ errorsExistFlag: true, message: 'Falta la columna preferences' });
        console.error('PUT /preferences:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

// Token temporal SOLO para la configuración inicial (cuando aún no hay ningún SuperAdmin). 2026-12-03.
router.post('/getToken', async (req, res) => {
    try {
        if (!(await isSetupMode())) {
            return res.status(403).json({ errorsExistFlag: true, message: 'La configuración inicial ya se hizo' });
        }
    } catch (e) {
        return res.status(500).json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }

    const datos = [
        { user_id: 0, role: 'SuperAdmin', password: '12345', name: 'user', type: 'USER', leve: null, enabled_flag: 'Y' }
    ];
    
    const response = {
        command: 'SELECT',
        rowCount: datos.length,
        oid: null,
        rows: datos        
    };

    try {

        const user = response.rows[0];

        const token = jwt.sign(
            { user_id: user.user_id, role: user.role, name: user.name, type: user.type, level: null, setup: true },
            process.env.JWT_SECRET, { expiresIn: '30m' });

        return res.json({token});           
    } catch (error) {
        console.error('Error en login:', error);
        return res.json({ errorsExistFlag: true, message: 'Error en el servidor' });
    }
});

module.exports = router;
module.exports.cleanPreferences = cleanPreferences;
