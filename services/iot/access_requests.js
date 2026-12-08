// Solicitudes de acceso (2026-12-08): registro público con aprobación de la plataforma.
//
//   POST /public/access-requests            (sin sesión) llena el formulario → correo para confirmar el correo
//   POST /public/access-requests/confirm    (sin sesión) { token } → queda «pending» y se avisa a la plataforma
//   GET  /admin/access-requests?status=     (plataforma) lista
//   GET  /admin/access-requests/count       (plataforma) pendientes (para el aviso del menú)
//   GET  /admin/access-requests/targets     (plataforma) compañías, organizaciones y roles para «unir a existente»
//   POST /admin/access-requests/:id/approve (plataforma) { mode? } manda invitación:
//        mode 'new' (omisión): crea compañía, organización y usuario SuperAdmin (administrador)
//        mode 'join': { organization_ids: [..] (misma compañía), role_id } → usuario dentro de esas organizaciones
//   POST /admin/access-requests/:id/reject  (plataforma) { reason? } → correo al solicitante
//
// «Plataforma» = mes_users.platform_role = 'owner' (leído de la BD, no del token). Con compañía propia el usuario queda
// aislado (todo lo de compañía se filtra por ella) como SuperAdmin con la plantilla «Administrador» (no Master, que edita
// plantillas de todas las compañías). Al unirse a una existente nunca es SuperAdmin ni Master.
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { hashPassword } = require('../../lib/passwords');
const { sendTemplate, appUrl } = require('../email/mailer');
const { sendInvite, defaultPasswordWire } = require('./password_reset');

const CONFIRM_HOURS = 48;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const fail = (res, status, message, extra = {}) => res.status(status).json({ errorsExistFlag: true, message, ...extra });

// Límite en memoria: 5 por correo o IP cada 15 min
const hits = new Map();
function limited(key, max = 5) {
    const now = Date.now(), win = 15 * 60 * 1000;
    const list = (hits.get(key) || []).filter(t => now - t < win);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return list.length > max;
}

/** ¿El correo ya está en usuarios o en una solicitud viva (sin confirmar vigente, pendiente o aprobada)? */
async function emailTaken(email, exceptId = null) {
    const u = await pool.query('SELECT 1 FROM mes_users WHERE lower(trim(email)) = $1 LIMIT 1', [email]);
    if (u.rowCount) return 'user';
    const r = await pool.query(`
        SELECT 1 FROM mes_access_requests
         WHERE lower(email) = $1 AND ($2::int IS NULL OR request_id <> $2)
           AND (status IN ('pending', 'approved') OR (status = 'unconfirmed' AND confirm_expires_at > now()))
         LIMIT 1`, [email, exceptId]);
    return r.rowCount ? 'request' : null;
}

async function isPlatform(userId) {
    const r = await pool.query("SELECT 1 FROM mes_users WHERE user_id = $1 AND platform_role = 'owner' AND enabled_flag = 'Y'", [userId]);
    return r.rowCount > 0;
}
async function requirePlatform(req, res, next) {
    try {
        if (req.user && await isPlatform(req.user.user_id)) return next();
        return fail(res, 403, 'Solo el equipo de la plataforma');
    } catch (e) {
        if (e.code === '42703' || e.code === '42P01') return fail(res, 403, 'Solicitudes de acceso no disponibles');
        console.error('requirePlatform:', e.message);
        return fail(res, 500, 'Error al validar permisos');
    }
}

/** Correo y push a la plataforma. No lanza. */
async function notifyPlatform(row, req) {
    try {
        const owners = (await pool.query(
            "SELECT user_id, email FROM mes_users WHERE platform_role = 'owner' AND enabled_flag = 'Y'")).rows;
        if (!owners.length) return;
        const vars = { name: row.name, email: row.email, phone: row.phone || '—', company: row.company_name,
            organization: row.organization_name, notes: row.notes || '—', app_url: appUrl(req) };
        await sendTemplate({ key: 'access_request_new', to: owners.map(o => o.email).filter(Boolean), vars });
        const tokens = (await pool.query('SELECT DISTINCT token FROM mes_user_push_tokens WHERE user_id = ANY($1)',
            [owners.map(o => o.user_id)])).rows.map(x => x.token);
        if (!tokens.length) return;
        const { getMessaging } = require('firebase-admin/messaging');
        for (const token of tokens) {
            try {
                await getMessaging().send({
                    token,
                    notification: { title: 'Solicitud de acceso', body: `${row.name} · ${row.company_name}` },
                    data: { route: '/settings/access-requests', type: 'access_request', id: String(row.request_id) },
                    android: { notification: { tag: 'access_request' } },
                });
            } catch (e) {
                if (/registration-token-not-registered|invalid-registration-token/.test(e.code || '')) {
                    await pool.query('DELETE FROM mes_user_push_tokens WHERE token = $1', [token]).catch(() => {});
                }
            }
        }
    } catch (e) {
        console.warn('[solicitudes] aviso a la plataforma falló:', e.code || e.message);
    }
}

// ------------------------------------------------------------------ público
router.post('/public/access-requests', async (req, res) => {
    const b = req.body || {};
    if (clean(b.website, 200)) return res.status(201).json({ errorsExistFlag: false, message: 'OK', emailSent: true }); // campo trampa
    const name = clean(b.name, 120), email = clean(b.email, 254).toLowerCase(), phone = clean(b.phone, 40);
    const company = clean(b.company, 120), organization = clean(b.organization, 120) || company, notes = clean(b.notes, 1000);
    if (!name || !company) return fail(res, 400, 'Nombre y empresa son obligatorios');
    if (!EMAIL_RE.test(email)) return fail(res, 400, 'Correo no válido');
    if (limited('m|' + email) || limited('i|' + (req.ip || ''))) return fail(res, 429, 'Demasiadas solicitudes. Intenta más tarde');
    try {
        const taken = await emailTaken(email);
        if (taken === 'user') return fail(res, 409, 'Ese correo ya tiene usuario. Inicia sesión o recupera tu contraseña', { reason: 'user' });
        if (taken === 'request') return fail(res, 409, 'Ese correo ya tiene una solicitud en curso. Revisa tu correo', { reason: 'request' });
        const token = crypto.randomBytes(32).toString('base64url');
        const ins = await pool.query(`
            INSERT INTO mes_access_requests (name, email, phone, company_name, organization_name, notes, confirm_hash, confirm_expires_at, ip)
            VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8), $9) RETURNING request_id`,
            [name, email, phone || null, company, organization, notes || null, sha(token), CONFIRM_HOURS, String(req.ip || '').slice(0, 60)]);
        const base = appUrl(req);
        const link = base ? `${base}/solicitar-acceso/${token}` : '';
        const mail = link
            ? await sendTemplate({ key: 'access_request_confirm', to: email, vars: { name, company, link, hours: CONFIRM_HOURS } })
            : { ok: false, reason: 'falta APP_URL' };
        if (!mail.ok) console.warn('[solicitudes] confirmación no salió:', mail.reason);
        res.status(201).json({ errorsExistFlag: false, message: 'Solicitud recibida', request_id: ins.rows[0].request_id, emailSent: !!mail.ok });
    } catch (e) {
        if (e.code === '42P01') return fail(res, 503, 'Solicitudes de acceso no disponibles');
        console.error('Error al registrar solicitud:', e.message);
        fail(res, 500, 'No se pudo registrar la solicitud');
    }
});

router.post('/public/access-requests/confirm', async (req, res) => {
    const token = clean(req.body && req.body.token, 200);
    if (!token) return fail(res, 400, 'Enlace no válido');
    if (limited('c|' + (req.ip || ''), 20)) return fail(res, 429, 'Demasiados intentos. Intenta más tarde');
    try {
        const r = await pool.query('SELECT * FROM mes_access_requests WHERE confirm_hash = $1', [sha(token)]);
        const row = r.rows[0];
        if (!row) return fail(res, 404, 'Enlace no válido');
        if (row.status !== 'unconfirmed') return res.json({ errorsExistFlag: false, message: 'Ya estaba confirmada', status: row.status });
        if (new Date(row.confirm_expires_at) < new Date()) return fail(res, 410, 'El enlace venció. Vuelve a solicitar acceso', { reason: 'expired' });
        if (await emailTaken(row.email, row.request_id) === 'user') return fail(res, 409, 'Ese correo ya tiene usuario', { reason: 'user' });
        const up = await pool.query(`
            UPDATE mes_access_requests SET status = 'pending', confirmed_at = now()
             WHERE request_id = $1 AND status = 'unconfirmed' RETURNING *`, [row.request_id]);
        if (up.rowCount) await notifyPlatform(up.rows[0], req);
        res.json({ errorsExistFlag: false, message: 'Correo confirmado', status: 'pending' });
    } catch (e) {
        console.error('Error al confirmar solicitud:', e.message);
        fail(res, 500, 'No se pudo confirmar');
    }
});

// ------------------------------------------------------------------ plataforma
router.get('/admin/access-requests/count', authenticateToken, requirePlatform, async (req, res) => {
    try {
        const r = await pool.query("SELECT COUNT(*)::int AS n FROM mes_access_requests WHERE status = 'pending'");
        res.json({ errorsExistFlag: false, pending: r.rows[0].n });
    } catch (e) {
        fail(res, 500, 'Error al contar solicitudes');
    }
});

router.get('/admin/access-requests', authenticateToken, requirePlatform, async (req, res) => {
    const status = ['pending', 'approved', 'rejected', 'unconfirmed', 'all'].includes(req.query.status) ? req.query.status : 'pending';
    try {
        const r = await pool.query(`
            SELECT a.request_id, a.name, a.email, a.phone, a.company_name, a.organization_name, a.notes, a.status,
                   a.created_at, a.confirmed_at, a.reviewed_at, a.review_note, a.company_id, a.organization_id, a.user_id,
                   (a.status = 'unconfirmed' AND a.confirm_expires_at < now()) AS expired, u.name AS reviewed_by_name,
                   c.name AS granted_company, o.name AS granted_organization
              FROM mes_access_requests a LEFT JOIN mes_users u ON u.user_id = a.reviewed_by
              LEFT JOIN mes_companies c ON c.company_id = a.company_id
              LEFT JOIN mes_organizations o ON o.organization_id = a.organization_id
             WHERE ($1 = 'all' OR a.status = $1)
             ORDER BY COALESCE(a.confirmed_at, a.created_at) DESC
             LIMIT 300`, [status]);
        res.json({ errorsExistFlag: false, items: r.rows });
    } catch (e) {
        console.error('Error al listar solicitudes:', e.message);
        fail(res, 500, 'Error al listar solicitudes');
    }
});

/** Código de organización a partir del nombre: MAYÚSCULAS, letras y números, hasta 20. */
function orgCode(name) {
    const c = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 20).replace(/^_+|_+$/g, '');
    return c || 'PLANTA_1';
}

// Rol de texto (permisos viejos y algunas rutas) según la plantilla elegida. Nunca SuperAdmin al unirse.
const TEXT_ROLE = { administrador: 'Admin', andon: 'Andon' };

router.get('/admin/access-requests/targets', authenticateToken, requirePlatform, async (req, res) => {
    try {
        const [orgs, roles] = await Promise.all([
            pool.query(`
                SELECT c.company_id, c.name AS company_name, o.organization_id, o.code, o.name
                  FROM mes_companies c JOIN mes_organizations o ON o.company_id = c.company_id
                 WHERE COALESCE(c.enabled_flag, 'Y') = 'Y'
                 ORDER BY c.name, o.name`),
            pool.query("SELECT role_id, key, name, company_id, is_system FROM mes_roles WHERE COALESCE(key, '') <> 'master' ORDER BY is_system DESC, name"),
        ]);
        const companies = new Map();
        for (const r of orgs.rows) {
            if (!companies.has(r.company_id)) companies.set(r.company_id, { company_id: r.company_id, name: r.company_name, organizations: [] });
            companies.get(r.company_id).organizations.push({ organization_id: r.organization_id, code: r.code, name: r.name });
        }
        res.json({ errorsExistFlag: false, companies: [...companies.values()], roles: roles.rows });
    } catch (e) {
        console.error('Error al listar destinos:', e.message);
        fail(res, 500, 'Error al listar organizaciones');
    }
});

/** Valida «unir a existente»: organizaciones de una sola compañía y rol del sistema (no Master) o de esa compañía. */
async function joinTarget(client, body) {
    const ids = [...new Set((Array.isArray(body.organization_ids) ? body.organization_ids : [])
        .map(n => parseInt(n, 10)).filter(n => Number.isInteger(n) && n > 0))];
    if (!ids.length) return { error: 'Elige al menos una organización' };
    const orgs = (await client.query('SELECT organization_id, company_id FROM mes_organizations WHERE organization_id = ANY($1)', [ids])).rows;
    if (orgs.length !== ids.length) return { error: 'Organización no encontrada' };
    const companyId = orgs[0].company_id;
    if (orgs.some(o => o.company_id !== companyId)) return { error: 'Las organizaciones deben ser de la misma compañía' };
    const roleId = parseInt(body.role_id, 10);
    const role = Number.isInteger(roleId) ? (await client.query(
        "SELECT role_id, key FROM mes_roles WHERE role_id = $1 AND COALESCE(key, '') <> 'master' AND (company_id IS NULL OR company_id = $2)",
        [roleId, companyId])).rows[0] : null;
    if (!role) return { error: 'Elige un rol válido' };
    return { companyId, orgIds: ids, roleId: role.role_id, textRole: TEXT_ROLE[role.key] || 'Viewer' };
}

router.post('/admin/access-requests/:id/approve', authenticateToken, requirePlatform, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return fail(res, 400, 'Solicitud inválida');
    const body = req.body || {};
    const mode = body.mode === 'join' ? 'join' : 'new';
    const client = await pool.connect();
    let row, user, companyId, orgIds;
    try {
        await client.query('BEGIN');
        row = (await client.query('SELECT * FROM mes_access_requests WHERE request_id = $1 FOR UPDATE', [id])).rows[0];
        if (!row) { await client.query('ROLLBACK'); return fail(res, 404, 'Solicitud no encontrada'); }
        if (row.status !== 'pending') { await client.query('ROLLBACK'); return fail(res, 409, 'La solicitud ya no está pendiente'); }
        const dup = await client.query('SELECT 1 FROM mes_users WHERE lower(trim(email)) = $1 LIMIT 1', [row.email.toLowerCase()]);
        if (dup.rowCount) { await client.query('ROLLBACK'); return fail(res, 409, 'Ese correo ya tiene usuario'); }

        let roleId, textRole;
        if (mode === 'join') {
            const t = await joinTarget(client, body);
            if (t.error) { await client.query('ROLLBACK'); return fail(res, 400, t.error); }
            ({ companyId, orgIds, roleId, textRole } = t);
        } else {
            companyId = (await client.query(
                "INSERT INTO mes_companies (name, description, enabled_flag) VALUES ($1, $2, 'Y') RETURNING company_id",
                [row.company_name, 'Alta por solicitud de acceso #' + id])).rows[0].company_id;
            orgIds = [(await client.query(
                'INSERT INTO mes_organizations (company_id, code, name) VALUES ($1, $2, $3) RETURNING organization_id',
                [companyId, orgCode(row.organization_name), row.organization_name])).rows[0].organization_id];
            const role = (await client.query("SELECT role_id FROM mes_roles WHERE key = 'administrador' AND company_id IS NULL AND is_system LIMIT 1")).rows[0];
            roleId = role ? role.role_id : null;
            textRole = 'SuperAdmin';
        }
        user = (await client.query(`
            INSERT INTO mes_users (role, role_id, name, type, password, email, enabled_flag, must_reset, created_at)
            VALUES ($1, $2, $3, 'USER', $4, $5, 'Y', true, now()) RETURNING user_id, name, email`,
            [textRole, roleId, row.name, hashPassword(defaultPasswordWire()), row.email])).rows[0];
        for (const orgId of orgIds) {
            await client.query('INSERT INTO mes_users_org (user_id, organization_id) VALUES ($1, $2)', [user.user_id, orgId]);
        }
        await client.query(`
            UPDATE mes_access_requests SET status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = $3,
                   company_id = $4, organization_id = $5, user_id = $6 WHERE request_id = $1`,
            [id, req.user.user_id, clean(body.note, 500) || null,
             companyId, orgIds[0], user.user_id]);
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al aprobar solicitud:', e.message);
        return fail(res, 500, 'No se pudo aprobar la solicitud');
    } finally {
        client.release();
    }
    const invite = await sendInvite(user, req);
    res.json({ errorsExistFlag: false, message: 'Acceso aprobado', mode, user_id: user.user_id, company_id: companyId,
        emailSent: !!invite.ok, emailReason: invite.ok ? undefined : invite.reason });
});

router.post('/admin/access-requests/:id/reject', authenticateToken, requirePlatform, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return fail(res, 400, 'Solicitud inválida');
    const reason = clean(req.body && req.body.reason, 500);
    try {
        const r = await pool.query(`
            UPDATE mes_access_requests SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = $3
             WHERE request_id = $1 AND status IN ('pending', 'unconfirmed') RETURNING name, email, status`, [id, req.user.user_id, reason || null]);
        if (!r.rowCount) return fail(res, 409, 'La solicitud ya no está pendiente');
        const mail = req.body && req.body.notify === false ? { ok: false, reason: 'sin aviso' }
            : await sendTemplate({ key: 'access_request_rejected', to: r.rows[0].email, vars: { name: r.rows[0].name, reason } });
        res.json({ errorsExistFlag: false, message: 'Solicitud rechazada', emailSent: !!mail.ok });
    } catch (e) {
        console.error('Error al rechazar solicitud:', e.message);
        fail(res, 500, 'No se pudo rechazar la solicitud');
    }
});

module.exports = router;
module.exports.orgCode = orgCode;
module.exports.isPlatform = isPlatform;
