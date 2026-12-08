// Redacción de los correos por compañía (2026-12-05). Tabla `mes_email_templates`; valores por omisión en lib/mail_templates.js.
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const { companyOf } = require('../../middleware/roles');
const { DEFAULTS, KEYS, mergeTemplate, cleanOverride, renderEmail, sampleVars } = require('../../lib/mail_templates');
const { sendTemplate, smtpConfigured, brandName } = require('../email/mailer');

const fail = (res, status, message) => res.status(status).json({ errorsExistFlag: true, message });

// Lista: cada plantilla con su redacción vigente, si está cambiada y sus variables
router.get('/email-templates', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    try {
        const companyId = await companyOf(req.user.user_id);
        const r = await pool.query('SELECT key, subject, title, body, button, accent, updated_at FROM mes_email_templates WHERE company_id = $1', [companyId]);
        const saved = new Map(r.rows.map(x => [x.key, x]));
        res.json({
            errorsExistFlag: false, smtp: smtpConfigured(),
            items: KEYS.filter(key => !DEFAULTS[key].platform).map(key => {
                const t = mergeTemplate(key, saved.get(key));
                return { key, name: t.name, subject: t.subject, title: t.title, body: t.body, button: t.button, accent: t.accent,
                    vars: DEFAULTS[key].vars, custom: saved.has(key), updated_at: saved.get(key)?.updated_at || null };
            }),
        });
    } catch (e) {
        console.error('email-templates:', e.code || e.message);
        fail(res, 500, 'No se pudieron leer las plantillas');
    }
});

// Guardar la redacción (campo vacío = el de omisión)
router.put('/email-templates/:key', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    let clean;
    try { clean = cleanOverride(req.params.key, req.body || {}); } catch (e) { return fail(res, 400, e.message); }
    try {
        const companyId = await companyOf(req.user.user_id);
        if (!companyId) return fail(res, 400, 'Sin compañía');
        const cur = (await pool.query('SELECT subject, title, body, button, accent FROM mes_email_templates WHERE company_id = $1 AND key = $2', [companyId, req.params.key])).rows[0] || {};
        const v = { ...cur, ...clean };
        await pool.query(`
            INSERT INTO mes_email_templates (company_id, key, subject, title, body, button, accent, updated_by, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
            ON CONFLICT (company_id, key) DO UPDATE SET subject = EXCLUDED.subject, title = EXCLUDED.title, body = EXCLUDED.body,
                button = EXCLUDED.button, accent = EXCLUDED.accent, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [companyId, req.params.key, v.subject ?? null, v.title ?? null, v.body ?? null, v.button ?? null, v.accent ?? null, req.user.user_id]);
        res.json({ errorsExistFlag: false, message: 'Guardado' });
    } catch (e) {
        console.error('email-templates:', e.code || e.message);
        fail(res, 500, 'No se pudo guardar');
    }
});

// Volver a la redacción de omisión
router.delete('/email-templates/:key', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    if (!DEFAULTS[req.params.key] || DEFAULTS[req.params.key].platform) return fail(res, 400, 'Plantilla desconocida');
    try {
        await pool.query('DELETE FROM mes_email_templates WHERE company_id = $1 AND key = $2', [await companyOf(req.user.user_id), req.params.key]);
        res.json({ errorsExistFlag: false, message: 'Restaurada' });
    } catch (e) {
        console.error('email-templates:', e.code || e.message);
        fail(res, 500, 'No se pudo restaurar');
    }
});

// Vista previa (con lo que llegue, sin guardar). `send: true` la manda al correo de quien la pide.
router.post('/email-templates/:key/preview', authenticateToken, requirePermission('users', 'admin'), async (req, res) => {
    let clean;
    try { clean = cleanOverride(req.params.key, req.body || {}); } catch (e) { return fail(res, 400, e.message); }
    try {
        const companyId = await companyOf(req.user.user_id);
        const cur = (await pool.query('SELECT subject, title, body, button, accent FROM mes_email_templates WHERE company_id = $1 AND key = $2', [companyId, req.params.key])).rows[0] || {};
        const mail = renderEmail(mergeTemplate(req.params.key, { ...cur, ...clean }), sampleVars(req.params.key), brandName());
        let sent = null;
        if (req.body && req.body.send === true) {
            const me = (await pool.query('SELECT email FROM mes_users WHERE user_id = $1', [req.user.user_id])).rows[0];
            // se envía la versión guardada (la vista previa sin guardar solo se muestra)
            sent = await sendTemplate({ key: req.params.key, companyId, to: me && me.email, vars: sampleVars(req.params.key) });
        }
        res.json({ errorsExistFlag: false, subject: mail.subject, html: mail.html, text: mail.text, sent });
    } catch (e) {
        console.error('email-templates:', e.code || e.message);
        fail(res, 500, 'No se pudo generar la vista previa');
    }
});

module.exports = router;
