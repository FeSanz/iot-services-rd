// Envío de correos con plantilla (2026-12-05). La redacción sale de lib/mail_templates.js y, si la compañía
// la cambió, de `mes_email_templates`. Usa el mismo transporte SMTP de email.js.
const pool = require('../../database/pool');
const { transporter } = require('./email');
const { DEFAULTS, mergeTemplate, renderEmail } = require('../../lib/mail_templates');
const { accessForUser, can } = require('../iot/permissions');

const smtpConfigured = () => !!(process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_USER);
const brandName = () => process.env.MAIL_BRAND || 'MES';
const fromAddress = () => `"${brandName().replace(/"/g, '')}" <${process.env.MAIL_FROM || process.env.SMTP_USER}>`;

/** URL pública de la app (para los enlaces): APP_URL o, si no, el origen de la petición. */
function appUrl(req) {
    const env = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(env)) return env;
    const origin = String((req && req.headers && req.headers.origin) || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[\w.\-:[\]]+$/i.test(origin) ? origin : '';
}

/** Redacción guardada de la compañía (o {} si no hay / no existe la tabla). */
async function loadOverride(key, companyId) {
    if (!companyId) return {};
    try {
        const r = await pool.query('SELECT subject, title, body, button, accent FROM mes_email_templates WHERE company_id = $1 AND key = $2', [companyId, key]);
        return r.rows[0] || {};
    } catch (e) {
        if (e && e.code === '42P01') return {}; // tabla aún no creada
        throw e;
    }
}

/**
 * Envía la plantilla `key` a `to` (correo o lista). No lanza: devuelve { ok, sent, reason }.
 * Cada destinatario recibe su propio correo (no se ven entre sí).
 */
async function sendTemplate({ key, companyId = null, to, vars = {} }) {
    if (!DEFAULTS[key]) return { ok: false, sent: 0, reason: 'plantilla desconocida' };
    const list = [...new Set((Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean))];
    if (!list.length) return { ok: false, sent: 0, reason: 'sin destinatarios' };
    if (!smtpConfigured()) return { ok: false, sent: 0, reason: 'SMTP sin configurar' };
    try {
        const tpl = mergeTemplate(key, await loadOverride(key, companyId));
        const mail = renderEmail(tpl, vars, brandName());
        let sent = 0, reason = '';
        for (const rcpt of list) {
            try {
                await transporter.sendMail({ from: fromAddress(), to: rcpt, subject: mail.subject, text: mail.text, html: mail.html });
                sent++;
            } catch (e) { reason = e.code || e.message; }
        }
        if (!sent) console.warn(`[correo] «${key}» no salió: ${reason}`);
        return { ok: sent > 0, sent, reason };
    } catch (e) {
        console.warn(`[correo] «${key}» falló: ${e.code || e.message}`);
        return { ok: false, sent: 0, reason: e.code || e.message };
    }
}

/**
 * Quién recibe los avisos de paros (andón) de una organización: usuarios activos de la organización
 * cuyo rol tiene el área «Eventos» (ver o más). → [{ user_id, email, name }]
 */
async function alertRecipients(organizationId) {
    const r = await pool.query(`
        SELECT DISTINCT u.user_id, u.email, u.name, u.role
        FROM mes_users u JOIN mes_users_org uo ON uo.user_id = u.user_id
        WHERE uo.organization_id = $1 AND u.enabled_flag = 'Y'`, [organizationId]);
    const out = [];
    for (const u of r.rows) {
        try {
            const access = await accessForUser(u.user_id, u.role);
            if (can(access.permissions, 'events', 'view')) out.push({ user_id: u.user_id, email: u.email, name: u.name });
        } catch { /* sin permisos legibles: no recibe */ }
    }
    return out;
}

async function orgInfo(organizationId) {
    try {
        const r = await pool.query('SELECT name, company_id FROM mes_organizations WHERE organization_id = $1', [organizationId]);
        return r.rows[0] || {};
    } catch { return {}; }
}

const nowLocal = () => new Date().toLocaleString('es-MX', { timeZone: process.env.MAIL_TZ || 'America/Mexico_City', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Correo de paro nuevo / resuelto a quienes atienden andón. `data`: { alert_id, machine_name, failure_name }. */
async function sendAlertEmail(organizationId, data, repaired = false) {
    try {
        const [people, org] = await Promise.all([alertRecipients(organizationId), orgInfo(organizationId)]);
        return await sendTemplate({
            key: repaired ? 'alert_repaired' : 'alert_new', companyId: org.company_id,
            to: people.map(p => p.email),
            vars: { machine: data.machine_name || '', failure: data.failure_name || 'Sin asignar', organization: org.name || '', date: nowLocal(), alert_id: data.alert_id, app_url: appUrl(null) },
        });
    } catch (e) {
        console.warn('[correo] aviso de paro falló:', e.code || e.message);
        return { ok: false, sent: 0, reason: e.code || e.message };
    }
}

module.exports = { sendTemplate, alertRecipients, sendAlertEmail, appUrl, smtpConfigured, brandName, loadOverride };
