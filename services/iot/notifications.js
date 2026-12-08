const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const pool = require('../../database/pool');
// API modular: firebase-admin 14 quitó el objeto global con credential y messaging(). 2026-12-06
const { initializeApp, cert } = require("firebase-admin/app");
const { getMessaging } = require("firebase-admin/messaging");

const serviceAccount = {
    type: process.env.FIREBASE_TYPE,
    project_id: process.env.FIREBASE_PROJECT_ID,
    private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
    private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    client_email: process.env.FIREBASE_CLIENT_EMAIL,
    client_id: process.env.FIREBASE_CLIENT_ID,
    auth_uri: process.env.FIREBASE_AUTH_URI,
    token_uri: process.env.FIREBASE_TOKEN_URI,
};

initializeApp({
    credential: cert(serviceAccount),
});
/**
 * Push a los usuarios de la organización que tienen el área «Eventos» en su rol.
 * `data` viaja a la app (route = pantalla que abre al tocarla); `tag` hace que un aviso nuevo reemplace al anterior.
 * Los tokens que Firebase da por inválidos se borran. Devuelve cuántos se entregaron.
 */
async function sendPushToOrg(organization, { title, body, data = {}, tag, channelId } = {}) {
    try {
        if (!organization || !title || !body) return { sent: 0, failed: 0 };
        const { alertRecipients } = require('../email/mailer');
        const userIds = (await alertRecipients(organization)).map(u => u.user_id);
        if (userIds.length === 0) return { sent: 0, failed: 0 };
        const tokensRes = await pool.query(
            'SELECT DISTINCT ut.token FROM mes_user_push_tokens ut WHERE ut.user_id = ANY($1::int[])', [userIds]);
        const tokens = tokensRes.rows.map(r => r.token);
        if (tokens.length === 0) return { sent: 0, failed: 0 };

        const strData = {};
        for (const [k, v] of Object.entries(data)) if (v !== undefined && v !== null) strData[k] = String(v);
        const androidNotification = {};
        if (tag) androidNotification.tag = tag;
        if (channelId) androidNotification.channelId = channelId;

        const invalidTokens = [];
        let sent = 0, failed = 0;
        for (const token of tokens) {
            const message = { notification: { title, body }, data: strData, token };
            if (Object.keys(androidNotification).length) message.android = { notification: androidNotification };
            try {
                await getMessaging().send(message);
                sent++;
            } catch (err) {
                failed++;
                console.error('Error enviando push:', err.code);
                if (err.code === 'messaging/invalid-argument' || err.code === 'messaging/registration-token-not-registered') {
                    invalidTokens.push(token);
                }
            }
        }
        if (invalidTokens.length > 0) {
            await pool.query('DELETE FROM mes_user_push_tokens WHERE token = ANY($1::text[])', [invalidTokens]);
        }
        return { sent, failed };
    } catch (error) {
        console.error('Error al enviar notificación', error);
        return { sent: 0, failed: 0 };
    }
}

/** Aviso de paro (alertas): abre /alerts. */
async function sendNotification(organization, title, alert_id, body) {
    if (!organization || !title || !body || !alert_id) return;
    await sendPushToOrg(organization, {
        title, body,
        data: { route: '/alerts', alertId: alert_id },
        tag: `alert_${alert_id}`, // mismo tag: el aviso nuevo reemplaza al anterior
        channelId: 'alerts_channel',
    });
}

router.post('/registerPushToken', authenticateToken, async (req, res) => {
    const { user_id, model = "UNKNOWN", token } = req.body;

    if (!user_id || !token) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Data is missing'
        });
    }

    try {
        // Revisar si el token ya existe
        const tokenCheck = await pool.query(
            `SELECT user_id FROM mes_user_push_tokens WHERE token = $1`,
            [token]
        );

        if (tokenCheck.rows.length === 0) {
            // Token nuevo → insertarlo
            await pool.query(
                `INSERT INTO mes_user_push_tokens (user_id, token, model, created_at)
         VALUES ($1, $2, $3, NOW())`,
                [user_id, token, model]
            );
            return res.json({
                errorsExistFlag: false,
                message: 'Token registrado correctamente'
            });
        }

        const existingUserId = tokenCheck.rows[0].user_id;

        if (existingUserId === user_id) {
            // Token ya registrado para el mismo usuario → no hacer nada
            return res.json({
                errorsExistFlag: false,
                message: 'Token ya registrado para este usuario'
            });
        }

        // Token registrado para otro usuario → reasignarlo al nuevo usuario
        await pool.query(
            `UPDATE mes_user_push_tokens
       SET user_id = $1, model = $2, updated_at = NOW()
       WHERE token = $3`,
            [user_id, model, token]
        );

        return res.json({
            errorsExistFlag: false,
            message: 'Token reasignado al nuevo usuario'
        });

    } catch (error) {
        console.error('Error registrando token push:', error);
        return res.status(500).json({
            errorsExistFlag: true,
            message: 'Error interno al registrar token'
        });
    }
});

// Notificación de prueba (2026-12-06). Antes no pedía sesión y fallaba siempre (usaba una variable inexistente).
// Sin `token`: se manda a los teléfonos registrados del propio usuario (cualquiera con sesión puede probar los suyos).
// Con `token`: solo un Super Administrador.
router.post('/customNotification', authenticateToken, async (req, res) => {
    try {
        const title = String(req.body?.title || '').trim().slice(0, 100);
        const body = String(req.body?.body || '').trim().slice(0, 300);
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        if (!title || !body) {
            return res.status(400).json({ errorsExistFlag: true, message: 'title y body son requeridos' });
        }
        let tokens;
        if (token) {
            // 2026-12-08: solo la plataforma (un SuperAdmin de cliente no manda a teléfonos ajenos)
            const { isPlatform } = require('./access_requests');
            if (req.user.role !== 'SuperAdmin' || !(await isPlatform(req.user.user_id).catch(() => false))) {
                return res.status(403).json({ errorsExistFlag: true, message: 'Solo el equipo de la plataforma puede enviar a otro dispositivo' });
            }
            tokens = [token];
        } else {
            const r = await pool.query('SELECT DISTINCT token FROM mes_user_push_tokens WHERE user_id = $1', [req.user.user_id]);
            tokens = r.rows.map(x => x.token);
            if (!tokens.length) {
                return res.status(404).json({ errorsExistFlag: true, message: 'No tienes teléfonos registrados. Abre la app en tu teléfono y acepta las notificaciones.' });
            }
        }
        let sent = 0, failed = 0;
        for (const t of tokens) {
            try {
                await getMessaging().send({ notification: { title, body }, data: { route: '/alerts' }, token: t });
                sent++;
            } catch (err) {
                failed++;
                console.error('Notificación de prueba: fallo', err.code);
            }
        }
        if (!sent) return res.status(502).json({ errorsExistFlag: true, message: 'No se pudo entregar a ningún dispositivo', sent, failed });
        res.status(201).json({ errorsExistFlag: false, message: 'Notificación enviada', sent, failed });
    } catch (error) {
        console.error('Error al enviar notificación', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al enviar notificación' });
    }
});

module.exports = router;
module.exports.sendNotification = sendNotification
module.exports.sendPushToOrg = sendPushToOrg