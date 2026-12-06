// Widgets de control (Interruptor, Botón, Deslizador) — 2026-12-03.
//
//   POST /control/command   { widget_id, value }      → publica el comando y lo registra
//   GET  /control/commands?widget_id=&limit=          → últimos comandos del sensor del widget
//
// Seguridad: el valor y el destino NO vienen del cliente. Se leen del widget guardado (mes_dashboards):
//   - el widget debe ser de control y tener un sensor;
//   - el usuario debe pertenecer a la organización de la máquina del sensor;
//   - rol: Admin/SuperAdmin siempre; Visualizador/Andon solo si el widget tiene "Permitir a operadores" (operators = 'Y');
//   - el valor debe ser uno de los permitidos por el widget (encendido/apagado, valor del botón o rango del deslizador);
//   - máximo 1 comando por usuario y sensor cada 700 ms.
// Destinos:
//   - broker propio (Aedes):    comandos/<machine_id>/<sensor_var>
//   - broker externo (si hay):  mes/<company_id>/iot/command/<machine_id>/<sensor_var>
// Payload JSON: { value, command_id, sensor_id, machine_id, ts }. El equipo confirma publicando su nuevo estado
// como lectura normal (sensores/<sensor_var>/data); el widget lo ve por WebSocket.
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { loadAccess } = require('../../middleware/permissions');
const { can } = require('./permissions');
const { getBroker } = require('./mqtt_broker');
const { publishMessage, getMQTTStatus } = require('../mqtt/mqtt_client');

const CONTROL_TYPES = ['switch', 'button', 'slider', 'input'];
const ADMIN_ROLES = ['Admin', 'SuperAdmin'];
const OPERATOR_ROLES = ['Viewer', 'Andon'];
const MIN_INTERVAL_MS = 700;
const lastSent = new Map(); // `${user}|${sensor}` → ms

const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
};

/** Valores permitidos por el widget. Exportado para pruebas. */
function allowedValue(type, p, value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return false;
    if (type === 'switch') return v === num(p.onValue, 1) || v === num(p.offValue, 0);
    if (type === 'button') return v === num(p.sendValue, 1);
    if (type === 'slider') {
        const min = num(p.min, 0), max = num(p.max, 100), step = num(p.step, 1);
        if (v < Math.min(min, max) || v > Math.max(min, max)) return false;
        if (step > 0) {
            const k = (v - min) / step;
            if (Math.abs(k - Math.round(k)) > 1e-6) return false;
        }
        return true;
    }
    // Entrada de valor (2026-12-05): cualquier número dentro de los límites que tenga el widget (si los tiene)
    if (type === 'input') {
        const has = (x) => x !== '' && x !== null && x !== undefined && Number.isFinite(Number(x));
        if (Math.abs(v) > 1e12) return false;
        if (has(p.min) && v < Number(p.min)) return false;
        if (has(p.max) && v > Number(p.max)) return false;
        return true;
    }
    return false;
}

function canOperate(role, p, access) {
    // Rol nuevo (role_id): Control "Editar" opera siempre; "Ver" solo si el widget permite a operadores. 2026-12-04.
    if (access && access.roleId) {
        return can(access.permissions, 'control', 'edit') || (can(access.permissions, 'control', 'view') && p.operators === 'Y');
    }
    if (ADMIN_ROLES.includes(role)) return true;
    return OPERATOR_ROLES.includes(role) && p.operators === 'Y';
}

/** Widget de control + sensor + máquina, si el usuario tiene acceso a la organización. */
async function loadControl(widgetId, userId) {
    const r = await pool.query(`
        SELECT d.dashboard_id, d.parameters,
               s.sensor_id, s.var AS sensor_var, s.name AS sensor_name,
               m.machine_id, m.organization_id, o.company_id
        FROM mes_dashboards d
        JOIN mes_sensors s ON s.sensor_id = NULLIF(d.parameters->'sensors'->0->>'sensor_id', '')::int
        JOIN mes_machines m ON m.machine_id = s.machine_id
        JOIN mes_organizations o ON o.organization_id = m.organization_id
        WHERE d.dashboard_id = $1
          AND EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = m.organization_id)`,
        [widgetId, userId]);
    return r.rows[0] || null;
}

router.post('/control/command', authenticateToken, async (req, res) => {
    const widgetId = parseInt(req.body.widget_id, 10);
    if (!Number.isInteger(widgetId)) return res.status(400).json({ errorsExistFlag: true, message: 'Widget inválido' });

    try {
        const w = await loadControl(widgetId, req.user.user_id);
        if (!w) return res.status(404).json({ errorsExistFlag: true, message: 'Widget o sensor no disponible' });
        const p = w.parameters || {};
        const type = p.widgetType;
        if (!CONTROL_TYPES.includes(type)) return res.status(400).json({ errorsExistFlag: true, message: 'El widget no es de control' });
        if (!canOperate(req.user.role, p, await loadAccess(req))) return res.status(403).json({ errorsExistFlag: true, message: 'No tienes permiso para operar este control' });
        if (!allowedValue(type, p, req.body.value)) return res.status(400).json({ errorsExistFlag: true, message: 'Valor no permitido por el widget' });
        if (!w.sensor_var) return res.status(400).json({ errorsExistFlag: true, message: 'El sensor no tiene variable (VAR)' });

        const key = req.user.user_id + '|' + w.sensor_id;
        const now = Date.now();
        if (now - (lastSent.get(key) || 0) < MIN_INTERVAL_MS) {
            return res.status(429).json({ errorsExistFlag: true, message: 'Espera un momento antes de enviar otro comando' });
        }
        lastSent.set(key, now);
        if (lastSent.size > 5000) lastSent.delete(lastSent.keys().next().value);

        const value = Number(req.body.value);
        const localTopic = `comandos/${w.machine_id}/${w.sensor_var}`;
        const externalTopic = `mes/${w.company_id}/iot/command/${w.machine_id}/${w.sensor_var}`;

        const ins = await pool.query(`
            INSERT INTO mes_control_commands (dashboard_id, sensor_id, machine_id, organization_id, user_id, user_name, widget_type, value, topic)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING command_id, created_date`,
            [w.dashboard_id, w.sensor_id, w.machine_id, w.organization_id, req.user.user_id, req.user.name || null, type, value, localTopic]);
        const commandId = ins.rows[0].command_id;
        const payload = JSON.stringify({ value, command_id: commandId, sensor_id: w.sensor_id, machine_id: w.machine_id, ts: new Date().toISOString() });

        let local = false, external = false;
        const broker = getBroker();
        if (broker) {
            local = await new Promise(resolve => broker.publish(
                { cmd: 'publish', topic: localTopic, payload: Buffer.from(payload), qos: 1, retain: false, dup: false },
                (err) => resolve(!err)));
        }
        const ext = getMQTTStatus ? getMQTTStatus() : null;
        if (ext && ext.connected) {
            try { publishMessage(externalTopic, payload); external = true; } catch (e) { external = false; }
        }
        await pool.query('UPDATE mes_control_commands SET published_local = $1, published_external = $2 WHERE command_id = $3',
            [local, external, commandId]);

        if (!local && !external) {
            return res.status(503).json({ errorsExistFlag: true, message: 'No hay broker MQTT disponible', command_id: commandId });
        }
        res.json({ errorsExistFlag: false, message: 'Comando enviado', command_id: commandId, value, topic: localTopic, local, external });
    } catch (error) {
        console.error('Error al enviar comando:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al enviar el comando' });
    }
});

router.get('/control/commands', authenticateToken, async (req, res) => {
    const widgetId = parseInt(req.query.widget_id, 10);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    if (!Number.isInteger(widgetId)) return res.status(400).json({ errorsExistFlag: true, message: 'Widget inválido' });
    try {
        const w = await loadControl(widgetId, req.user.user_id);
        if (!w) return res.status(404).json({ errorsExistFlag: true, message: 'Widget o sensor no disponible' });
        const r = await pool.query(`
            SELECT command_id, value, user_name, widget_type, published_local, published_external, created_date
            FROM mes_control_commands WHERE sensor_id = $1 ORDER BY created_date DESC LIMIT $2`, [w.sensor_id, limit]);
        res.json({ errorsExistFlag: false, message: 'OK', items: r.rows });
    } catch (error) {
        console.error('Error al listar comandos:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al listar comandos' });
    }
});

module.exports = router;
module.exports.allowedValue = allowedValue;
module.exports.canOperate = canOperate;
