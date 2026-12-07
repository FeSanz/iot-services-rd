const pool = require('../../database/pool');
const { notifyEvent } = require('../websocket/websocket');
const { sendEventEmail, sendEventRecoveryEmail } = require('../email/email');

function compare(value, operator, threshold) {
    switch (operator) {
        case '>': return value > threshold;
        case '<': return value < threshold;
        case '>=': return value >= threshold;
        case '<=': return value <= threshold;
        case '==': return value == threshold;
        case '!=': return value != threshold;
        default: return false;
    }
}

// Se invoca desde sensor_data_handler.js justo después de insertar en mes_sensor_data,
// tanto desde la ruta HTTP como desde el cliente MQTT (comparten el mismo handler).
async function evaluateSensorRules(sensor_id) {
    const rulesResult = await pool.query(
        `SELECT DISTINCT r.event_id
         FROM mes_event_rules r
         JOIN mes_event_conditions c ON c.event_id = r.event_id
         WHERE c.sensor_id = $1 AND r.is_enabled = true`,
        [sensor_id]
    );

    for (const { event_id } of rulesResult.rows) {
        try {
            await evaluateRule(event_id);
        } catch (error) {
            console.error(`[EVENTS] Error evaluando la regla ${event_id}:`, error);
        }
    }
}

async function evaluateRule(event_id) {
    const ruleResult = await pool.query('SELECT * FROM mes_event_rules WHERE event_id = $1', [event_id]);
    if (ruleResult.rowCount === 0) return;
    const rule = ruleResult.rows[0];

    const conditionsResult = await pool.query(
        `SELECT c.*, sd.value AS current_value
         FROM mes_event_conditions c
         LEFT JOIN LATERAL (
             SELECT sd.value
             FROM mes_sensor_data sd
             WHERE sd.sensor_id = c.sensor_id
             ORDER BY sd.date_time DESC
             LIMIT 1
         ) sd ON TRUE
         WHERE c.event_id = $1
         ORDER BY c.group_index, c.condition_id`,
        [event_id]
    );
    const conditions = conditionsResult.rows;
    if (conditions.length === 0) return;

    const evaluated = conditions.map(c => ({
        ...c,
        met: c.current_value !== null && compare(Number(c.current_value), c.operator, Number(c.threshold))
    }));

    // Agrupar por group_index y combinar con el operador propio del grupo (AND|OR)
    const groups = new Map();
    for (const c of evaluated) {
        if (!groups.has(c.group_index)) groups.set(c.group_index, { operator: c.group_operator, items: [] });
        groups.get(c.group_index).items.push(c.met);
    }
    const groupResults = [...groups.values()].map(g =>
        g.operator === 'OR' ? g.items.some(Boolean) : g.items.every(Boolean)
    );

    // Combinar los grupos entre sí con el operador raíz de la regla
    const conditionsMet = rule.logical_operator === 'OR'
        ? groupResults.some(Boolean)
        : groupResults.every(Boolean);

    const delayMinutes = Math.max(0, ...evaluated.filter(c => c.met).map(c => c.delay_minutes || 0));

    const stateResult = await pool.query('SELECT * FROM mes_event_active_states WHERE event_id = $1', [event_id]);
    const state = stateResult.rows[0];

    if (conditionsMet) {
        if (!state) {
            // Primera detección: se registra el inicio del retardo, no se dispara todavía
            await pool.query(
                `INSERT INTO mes_event_active_states (event_id, first_detected_at, last_detected_at, is_triggered)
                 VALUES ($1, now(), now(), false)`,
                [event_id]
            );
            return;
        }

        await pool.query('UPDATE mes_event_active_states SET last_detected_at = now() WHERE event_id = $1', [event_id]);

        if (state.is_triggered) {
            await maybeRepeatNotification(rule, state, evaluated);
            return;
        }

        const elapsedMinutes = (Date.now() - new Date(state.first_detected_at).getTime()) / 60000;
        if (elapsedMinutes < delayMinutes) return; // aún no cumple el retardo configurado

        await triggerEvent(rule, evaluated);
    } else if (state) {
        if (state.is_triggered) {
            await resolveEvent(rule);
        }
        await pool.query('DELETE FROM mes_event_active_states WHERE event_id = $1', [event_id]);
    }
}

async function triggerEvent(rule, evaluated) {
    const triggering = evaluated.find(c => c.met) || evaluated[0];

    await pool.query(
        'UPDATE mes_event_active_states SET is_triggered = true, notified_at = now() WHERE event_id = $1',
        [rule.event_id]
    );

    const logResult = await pool.query(
        `INSERT INTO mes_event_logs (event_id, sensor_id, trigger_value, severity_snapshot)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [rule.event_id, triggering.sensor_id, triggering.current_value, rule.severity]
    );

    try {
        notifyEvent(rule.organization_id, {
            ...logResult.rows[0],
            event_name: rule.name,
            severity: rule.severity
        }, 'triggered');
    } catch (err) {
        console.error('[EVENTS] Error al notificar vía WebSocket:', err);
    }

    const actions = rule.actions || {};
    if (actions.sendEmail) {
        try {
            const result = await sendEventEmail(
                rule.organization_id,
                actions.emailList,
                actions.emailSubject || `⚠️ Evento: ${rule.name}`,
                actions.emailBody || `Se cumplió la condición de la regla "${rule.name}" (sensor ${triggering.sensor_id}, valor ${triggering.current_value}).`
            );
            await pool.query(
                'UPDATE mes_event_logs SET emails_sent = $1, recipients = $2 WHERE log_id = $3',
                [!!result?.success, (result?.recipients || []).join(', '), logResult.rows[0].log_id]
            );
        } catch (err) {
            console.error('[EVENTS] Error al enviar correo de evento:', err);
        }
    }
    if (actions.sendPush) {
        const icon = rule.severity === 'critical' ? '🔴' : rule.severity === 'info' ? 'ℹ️' : '⚠️';
        const label = await sensorLabel(triggering.sensor_id);
        await pushEvent(rule, `${icon} ${rule.name}`,
            `${label}: ${formatValue(triggering.current_value)} (${triggering.operator} ${formatValue(triggering.threshold)})`);
    }
}

// ---- Notificación en la app (2026-12-06): acción `sendPush` de la regla ----
const formatValue = (v) => (Number.isFinite(Number(v)) ? String(Math.round(Number(v) * 100) / 100) : String(v ?? ''));

async function sensorLabel(sensorId) {
    try {
        const r = await pool.query(
            `SELECT s.name AS sensor, m.name AS machine FROM mes_sensors s
             LEFT JOIN mes_machines m ON m.machine_id = s.machine_id WHERE s.sensor_id = $1`, [sensorId]);
        const row = r.rows[0];
        if (row) return [row.machine, row.sensor].filter(Boolean).join(' · ') || `Sensor ${sensorId}`;
    } catch { /* se usa el id */ }
    return `Sensor ${sensorId}`;
}

async function pushEvent(rule, title, body) {
    try {
        // require diferido: notifications.js carga Firebase y no hace falta al evaluar reglas sin push
        const { sendPushToOrg } = require('../iot/notifications');
        await sendPushToOrg(rule.organization_id, {
            title, body,
            data: { route: '/events', eventId: rule.event_id },
            tag: `event_${rule.event_id}`,
        });
    } catch (err) {
        console.error('[EVENTS] Error al enviar push de evento:', err);
    }
}

async function maybeRepeatNotification(rule, state, evaluated) {
    const repeat = rule.actions?.repeat;
    if (!repeat?.enabled || !state.notified_at) return;

    const unitMinutes = repeat.unit === 'hours' ? 60 : 1;
    const frequencyMinutes = (repeat.frequency || 0) * unitMinutes;
    if (frequencyMinutes <= 0) return;

    const elapsedSinceNotified = (Date.now() - new Date(state.notified_at).getTime()) / 60000;
    if (elapsedSinceNotified < frequencyMinutes) return;

    await triggerEvent(rule, evaluated);
}

async function resolveEvent(rule) {
    await pool.query(
        'UPDATE mes_event_logs SET resolved_at = now() WHERE event_id = $1 AND resolved_at IS NULL',
        [rule.event_id]
    );

    try {
        notifyEvent(rule.organization_id, { event_id: rule.event_id, event_name: rule.name }, 'resolved');
    } catch (err) {
        console.error('[EVENTS] Error al notificar resolución vía WebSocket:', err);
    }

    const actions = rule.actions || {};
    if (actions.sendRecoveryEmail) {
        try {
            await sendEventRecoveryEmail(
                rule.organization_id,
                actions.emailList,
                actions.recoverySubject || `✅ Evento resuelto: ${rule.name}`,
                actions.recoveryBody || `La condición de la regla "${rule.name}" ya no se cumple.`
            );
        } catch (err) {
            console.error('[EVENTS] Error al enviar correo de recuperación:', err);
        }
    }
    if (actions.sendPush) {
        await pushEvent(rule, `✅ Resuelto: ${rule.name}`, 'La condición ya no se cumple.');
    }
}

module.exports = { evaluateSensorRules };
