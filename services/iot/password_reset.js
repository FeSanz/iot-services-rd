// Restablecer contraseña por correo e invitación de usuarios (2026-12-05).
// El enlace lleva un token de un solo uso; en la BD solo se guarda su hash (`mes_password_resets`).
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../../database/pool');
const { hashPassword } = require('../../lib/passwords');
const { sendTemplate, appUrl } = require('../email/mailer');

const RESET_MIN = 60;      // vigencia del enlace de restablecer
const INVITE_HOURS = 72;   // vigencia de la invitación
const MIN_LENGTH = 8;

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Límite en memoria: 5 solicitudes por correo o IP cada 15 min
const hits = new Map();
function limited(key) {
    const now = Date.now(), win = 15 * 60 * 1000;
    const list = (hits.get(key) || []).filter(t => now - t < win);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return list.length > 5;
}

/** Crea el enlace (invalida los anteriores sin usar del mismo usuario). → URL o '' si no se conoce la URL de la app. */
async function createLink(userId, kind, req) {
    const token = crypto.randomBytes(32).toString('base64url');
    const ms = kind === 'invite' ? INVITE_HOURS * 3600000 : RESET_MIN * 60000;
    await pool.query('UPDATE mes_password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await pool.query('INSERT INTO mes_password_resets (user_id, token_hash, kind, expires_at) VALUES ($1, $2, $3, $4)',
        [userId, sha(token), kind, new Date(Date.now() + ms)]);
    const base = appUrl(req);
    return base ? `${base}/reset-password/${token}` : '';
}

async function companyOfUser(userId) {
    const r = await pool.query(`
        SELECT c.company_id, c.name FROM mes_users_org uo
        JOIN mes_organizations o ON o.organization_id = uo.organization_id
        JOIN mes_companies c ON c.company_id = o.company_id
        WHERE uo.user_id = $1 LIMIT 1`, [userId]);
    return r.rows[0] || {};
}

/** Invitación al crear un usuario sin contraseña. → { ok, reason } */
async function sendInvite(user, req) {
    try {
        const link = await createLink(user.user_id, 'invite', req);
        if (!link) return { ok: false, reason: 'falta APP_URL' };
        const company = await companyOfUser(user.user_id);
        return await sendTemplate({ key: 'user_invite', companyId: company.company_id, to: user.email,
            vars: { name: user.name, company: company.name || 'la plataforma', link, hours: INVITE_HOURS } });
    } catch (e) {
        console.warn('[invitación] no salió:', e.code || e.message);
        return { ok: false, reason: e.code || e.message };
    }
}

/** Enlace de restablecer (60 min) al correo del usuario. → { ok, reason } */
async function sendResetLink(user, req) {
    try {
        const link = await createLink(user.user_id, 'reset', req);
        if (!link) return { ok: false, reason: 'falta APP_URL' };
        const company = await companyOfUser(user.user_id);
        return await sendTemplate({ key: 'password_reset', companyId: company.company_id, to: user.email, vars: { name: user.name, link, minutes: RESET_MIN } });
    } catch (e) {
        console.warn('[restablecer] no salió:', e.code || e.message);
        return { ok: false, reason: e.code || e.message };
    }
}

// Contraseña inicial de los usuarios nuevos (2026-12-05): sirve solo para pedir el enlace, nunca para entrar.
const defaultPassword = () => process.env.DEFAULT_USER_PASSWORD || 'space123';
/** Como llega del frontend: base64 de la contraseña. */
const defaultPasswordWire = () => Buffer.from(defaultPassword(), 'utf8').toString('base64');

// Pedir el enlace. Siempre responde igual (no revela si el correo existe).
router.post('/auth/forgot-password', async (req, res) => {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const same = { errorsExistFlag: false, message: 'Si el correo existe, te llegará un enlace' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ errorsExistFlag: true, message: 'Correo no válido' });
    if (limited('m|' + email) || limited('i|' + (req.ip || ''))) return res.status(429).json({ errorsExistFlag: true, message: 'Demasiadas solicitudes. Intenta más tarde' });
    res.json(same);
    try {
        const r = await pool.query(`SELECT user_id, name, email FROM mes_users WHERE LOWER(email) = $1 AND enabled_flag = 'Y' LIMIT 1`, [email]);
        const user = r.rows[0];
        if (!user) return;
        const link = await createLink(user.user_id, 'reset', req);
        if (!link) { console.warn('[restablecer] falta APP_URL (o el origen de la petición): no se envió el enlace'); return; }
        const company = await companyOfUser(user.user_id);
        await sendTemplate({ key: 'password_reset', companyId: company.company_id, to: user.email, vars: { name: user.name, link, minutes: RESET_MIN } });
    } catch (e) {
        console.error('[restablecer] error:', e.code || e.message);
    }
});

async function findToken(token) {
    if (!token || String(token).length < 20 || String(token).length > 200) return null;
    const r = await pool.query(`
        SELECT r.reset_id, r.user_id, r.kind, u.name, u.email
        FROM mes_password_resets r JOIN mes_users u ON u.user_id = r.user_id
        WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now() AND u.enabled_flag = 'Y'`, [sha(token)]);
    return r.rows[0] || null;
}

// ¿Sirve el enlace? (para mostrar el formulario o el aviso de vencido)
router.get('/auth/reset-password/:token', async (req, res) => {
    try {
        const row = await findToken(req.params.token);
        if (!row) return res.status(404).json({ errorsExistFlag: true, message: 'El enlace venció o ya se usó' });
        res.json({ errorsExistFlag: false, kind: row.kind, name: row.name, email: row.email, minLength: MIN_LENGTH });
    } catch (e) {
        console.error('[restablecer] error:', e.code || e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'No se pudo revisar el enlace' });
    }
});

// Guardar la contraseña nueva. `password` llega como en el login (base64 de la contraseña).
router.post('/auth/reset-password', async (req, res) => {
    const { token, password, logoutAll } = req.body || {};
    if (limited('r|' + (req.ip || ''))) return res.status(429).json({ errorsExistFlag: true, message: 'Demasiados intentos. Intenta más tarde' });
    let plain = '';
    try { plain = Buffer.from(String(password || ''), 'base64').toString('utf8'); } catch { plain = ''; }
    if (plain.length < MIN_LENGTH) return res.status(400).json({ errorsExistFlag: true, message: `Mínimo ${MIN_LENGTH} caracteres` });
    if (String(password).length > 400) return res.status(400).json({ errorsExistFlag: true, message: 'Contraseña demasiado larga' });
    if (plain === defaultPassword()) return res.status(400).json({ errorsExistFlag: true, message: 'Elige una contraseña distinta a la inicial' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const used = await client.query(`
            UPDATE mes_password_resets SET used_at = now()
            WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha(token)]);
        if (!used.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ errorsExistFlag: true, message: 'El enlace venció o ya se usó' }); }
        const up = await client.query(`UPDATE mes_users SET password = $1, must_reset = false, password_changed_at = now() WHERE user_id = $2 AND enabled_flag = 'Y'`, [hashPassword(password), used.rows[0].user_id]);
        if (!up.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ errorsExistFlag: true, message: 'Cuenta no disponible' }); }
        await client.query('COMMIT');
        // Opción de la pantalla (2026-12-07): cerrar la sesión en todos los equipos
        let closed = 0;
        if (logoutAll !== false) {
            closed = await require('./sessions').revokeSessions(used.rows[0].user_id, { reason: 'contraseña', all: true }).catch(e => { console.error('[restablecer] sesiones:', e.message); return 0; });
        }
        res.json({ errorsExistFlag: false, message: 'Contraseña guardada', closed });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[restablecer] error:', e.code || e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'No se pudo guardar' });
    } finally {
        client.release();
    }
});

module.exports = router;
module.exports.sendInvite = sendInvite;
module.exports.createLink = createLink;
module.exports.sendResetLink = sendResetLink;
module.exports.defaultPassword = defaultPassword;
module.exports.defaultPasswordWire = defaultPasswordWire;
