/**
 * Sesiones de usuario (2026-12-07): una fila por inicio de sesión en `mes_user_sessions`.
 * El token lleva `sid` (= jti); authenticateToken pregunta aquí si la sesión sigue abierta.
 * Cerrar una sesión la marca `revoked_at` y su token deja de servir (en este proceso al momento,
 * en otros como mucho en CACHE_MS). Tokens anteriores sin `sid` siguen como antes hasta que venzan.
 * Sin la tabla, todo es tolerante: se entra igual y no hay lista.
 *
 * Vencimiento por inactividad (2026-12-07): la sesión se cierra tras SESSION_IDLE_HOURS (720 = 30 días por defecto)
 * sin peticiones; cada uso la renueva. El token dura SESSION_MAX_AGE (365d) como tope absoluto.
 */
const crypto = require('crypto');
const pool = require('../../database/pool');
const tokenService = require('../../middleware/tokenService');

const IDLE_HOURS = Math.max(1, Number(process.env.SESSION_IDLE_HOURS) || 720);   // 30 días
const MAX_AGE = process.env.SESSION_MAX_AGE || '365d';
const CACHE_MS = 30 * 1000;
const TOUCH_MS = 2 * 60 * 1000;
const cache = new Map(); // sid -> { revoked, at, touched }
const missing = (e) => e && (e.code === '42P01' || e.code === '42703');
const cut = (v, n = 80) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, n) : null;

function newSessionId() { return crypto.randomUUID(); }

/** Registra el inicio de sesión; `expires_at` = cuándo vence si no se usa. */
async function createSession(sid, userId, req) {
    try {
        await pool.query(
            `INSERT INTO mes_user_sessions (session_id, user_id, ip, user_agent, expires_at)
             VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))`,
            [sid, userId, cut(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0], 60), cut(req.headers['user-agent'], 300), IDLE_HOURS]);
        cache.set(sid, { revoked: false, at: Date.now(), touched: Date.now() });
    } catch (e) { if (!missing(e)) console.error('Sesión nueva:', e.message); }
}

/** ¿La sesión fue cerrada o venció por inactividad? Si sigue, anota la actividad (como mucho cada 2 min). */
async function isRevoked(sid) {
    if (!sid) return false;
    const now = Date.now();
    let c = cache.get(sid);
    if (!c || now - c.at > CACHE_MS) {
        try {
            const r = await pool.query(
                `SELECT user_id, revoked_at, last_seen < now() - make_interval(hours => $2) AS idle
                   FROM mes_user_sessions WHERE session_id = $1`, [sid, IDLE_HOURS]);
            const row = r.rows[0];
            if (row && !row.revoked_at && row.idle) {
                await revokeSessions(row.user_id, { sid, reason: 'inactiva' });
                return true;
            }
            c = { revoked: !!(row && row.revoked_at), at: now, touched: c ? c.touched : 0 };
        } catch (e) {
            if (!missing(e)) console.error('Sesión:', e.message);
            c = { revoked: false, at: now, touched: now };
        }
        cache.set(sid, c);
        if (cache.size > 20000) cache.delete(cache.keys().next().value);
    }
    if (!c.revoked && now - c.touched > TOUCH_MS) {
        c.touched = now;
        pool.query('UPDATE mes_user_sessions SET last_seen = now(), expires_at = now() + make_interval(hours => $2) WHERE session_id = $1 AND revoked_at IS NULL', [sid, IDLE_HOURS]).catch(() => { });
    }
    return c.revoked;
}

/** Datos del equipo (los manda la app tras entrar) en la sesión. */
async function setSessionDevice(sid, d) {
    if (!sid) return;
    await pool.query(
        `UPDATE mes_user_sessions SET device_key = $2, platform = $3, os = $4, browser = $5, model = $6, app_version = $7, last_seen = now(),
                expires_at = now() + make_interval(hours => $8)
          WHERE session_id = $1`, [sid, d.key, d.platform, d.os, d.browser, d.model, d.appVersion, IDLE_HOURS]).catch(e => { if (!missing(e)) console.error('Sesión equipo:', e.message); });
}

/** Sesiones abiertas de un usuario (más reciente primero). */
async function listSessions(userId) {
    try {
        const r = await pool.query(
            `SELECT session_id, device_key, platform, os, browser, model, app_version, ip, created_at, last_seen, expires_at
               FROM mes_user_sessions
              WHERE user_id = $1 AND revoked_at IS NULL AND last_seen > now() - make_interval(hours => $2)
              ORDER BY last_seen DESC LIMIT 50`, [userId, IDLE_HOURS]);
        return r.rows;
    } catch (e) { if (missing(e)) return []; throw e; }
}

/**
 * Cierra sesiones de un usuario: una (`sid`), o todas (menos `exceptSid`). Devuelve cuántas cerró.
 * `all: true` además invalida en memoria los tokens viejos sin `sid` (los emitidos antes de ahora).
 */
async function revokeSessions(userId, { sid = null, exceptSid = null, deviceKey = null, by = null, reason = null, all = false } = {}) {
    let rows = [];
    try {
        const r = await pool.query(
            `UPDATE mes_user_sessions SET revoked_at = now(), revoked_by = $2, revoked_reason = $3
              WHERE user_id = $1 AND revoked_at IS NULL
                AND ($4::text IS NULL OR session_id = $4) AND ($5::text IS NULL OR session_id <> $5)
                AND ($6::text IS NULL OR device_key = $6)
              RETURNING session_id`,
            [userId, by, cut(reason, 40), sid, exceptSid, deviceKey]);
        rows = r.rows;
    } catch (e) { if (!missing(e)) throw e; }
    for (const s of rows) {
        cache.set(s.session_id, { revoked: true, at: Date.now(), touched: Date.now() });
        tokenService.revokeToken(s.session_id, 24 * 3600);   // atajo en memoria; la BD manda después
    }
    if (all && !exceptSid) tokenService.revokeAllUserTokens(Number(userId));
    return rows.length;
}

module.exports = { IDLE_HOURS, MAX_AGE, newSessionId, createSession, isRevoked, setSessionDevice, listSessions, revokeSessions };
