const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { notifyEvent } = require('../websocket/websocket');

// 'between' / 'outside' usan threshold (mínimo) y threshold_max (máximo) (2026-12-09)
const RANGE_OPS = new Set(['between', 'outside']);

const OPS = new Set(['>', '<', '>=', '<=', '==', '!=', 'between', 'outside']);

/** Mensaje de error si alguna condición no es válida; null si todas están bien. */
function conditionsError(conditions) {
    for (const c of conditions || []) {
        if (!c.sensor_id) return 'Cada condición necesita una variable';
        if (!OPS.has(c.operator)) return 'Operador no válido';
        if (c.threshold === null || c.threshold === undefined || c.threshold === '' || !Number.isFinite(Number(c.threshold))) return 'Falta el valor de una condición';
        if (RANGE_OPS.has(c.operator)) {
            if (!Number.isFinite(Number(c.threshold_max)) || c.threshold_max === null || c.threshold_max === '') return 'Falta el máximo del rango';
            if (Number(c.threshold_max) < Number(c.threshold)) return 'El máximo del rango debe ser mayor o igual al mínimo';
        }
        if (c.delay_minutes != null && (!Number.isFinite(Number(c.delay_minutes)) || Number(c.delay_minutes) < 0)) return 'El tiempo no puede ser negativo';
    }
    return null;
}

async function insertConditions(client, event_id, conditions) {
    for (const condition of conditions || []) {
        await client.query(
            `INSERT INTO mes_event_conditions
                (event_id, group_index, group_operator, sensor_id, operator, threshold, threshold_max, delay_minutes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                event_id,
                condition.group_index ?? 0,
                condition.group_operator || 'AND',
                condition.sensor_id,
                condition.operator,
                condition.threshold,
                RANGE_OPS.has(condition.operator) ? (condition.threshold_max ?? null) : null,
                condition.delay_minutes ?? 0
            ]
        );
    }
}

function parseOrgIds(organizations) {
    return String(organizations || '')
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));
}

// Listar reglas de una o varias organizaciones, con sus condiciones agregadas
router.get('/events/rules', authenticateToken, async (req, res) => {
    const orgIds = parseOrgIds(req.query.organizations);

    if (orgIds.length === 0) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Parámetro "organizations" requerido en la query (ej. ?organizations=1,2,3)'
        });
    }

    try {
        const resultado = await pool.query(
            `
            SELECT
                r.event_id,
                r.organization_id,
                r.name,
                r.description,
                r.severity,
                r.logical_operator,
                r.is_enabled,
                r.actions,
                r.created_by,
                r.created_at,
                r.updated_at,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'condition_id', c.condition_id,
                            'group_index', c.group_index,
                            'group_operator', c.group_operator,
                            'sensor_id', c.sensor_id,
                            'sensor_name', s.name,
                            'machine_id', s.machine_id,
                            'machine_name', m.name,
                            'operator', c.operator,
                            'threshold', c.threshold, 'threshold_max', c.threshold_max,
                            'delay_minutes', c.delay_minutes
                        ) ORDER BY c.group_index, c.condition_id
                    ) FILTER (WHERE c.condition_id IS NOT NULL),
                    '[]'::json
                ) AS conditions
            FROM mes_event_rules r
            LEFT JOIN mes_event_conditions c ON c.event_id = r.event_id
            LEFT JOIN mes_sensors s ON s.sensor_id = c.sensor_id
            LEFT JOIN mes_machines m ON m.machine_id = s.machine_id
            WHERE r.organization_id = ANY($1)
            GROUP BY r.event_id
            ORDER BY r.event_id DESC;
            `,
            [orgIds]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('[EVENTS] Error al listar reglas:', error);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al consultar las reglas de evento'
        });
    }
});

// Obtener una regla con sus condiciones (para el formulario de edición)
router.get('/events/rules/:event_id', authenticateToken, async (req, res) => {
    const { event_id } = req.params;

    try {
        const ruleResult = await pool.query('SELECT * FROM mes_event_rules WHERE event_id = $1', [event_id]);

        if (ruleResult.rowCount === 0) {
            return res.status(404).json({ errorsExistFlag: true, message: 'Regla no encontrada' });
        }

        const conditionsResult = await pool.query(
            `SELECT c.*, s.name AS sensor_name, s.machine_id, m.name AS machine_name
             FROM mes_event_conditions c
             LEFT JOIN mes_sensors s ON s.sensor_id = c.sensor_id
             LEFT JOIN mes_machines m ON m.machine_id = s.machine_id
             WHERE c.event_id = $1
             ORDER BY c.group_index, c.condition_id`,
            [event_id]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            items: { ...ruleResult.rows[0], conditions: conditionsResult.rows }
        });
    } catch (error) {
        console.error('[EVENTS] Error al obtener regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la regla de evento' });
    }
});

// Crear regla + condiciones
router.post('/events/rules', authenticateToken, async (req, res) => {
    const {
        organization_id, name, description, severity, logical_operator,
        is_enabled, actions, conditions, created_by
    } = req.body;

    if (!organization_id || !name || !Array.isArray(conditions) || conditions.length === 0) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Debe enviar organization_id, name y al menos una condición'
        });
    }
    const badPost = conditionsError(conditions);
    if (badPost) return res.status(400).json({ errorsExistFlag: true, message: badPost });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const ruleResult = await client.query(
            `INSERT INTO mes_event_rules
                (organization_id, name, description, severity, logical_operator, is_enabled, actions, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
                organization_id, name, description || null,
                severity || 'warning', logical_operator || 'AND',
                is_enabled ?? true, actions || {}, created_by || null
            ]
        );
        const rule = ruleResult.rows[0];

        await insertConditions(client, rule.event_id, conditions);

        await client.query('COMMIT');

        try {
            notifyEvent(organization_id, { event_id: rule.event_id, name: rule.name }, 'new');
        } catch (err) {
            console.error('[EVENTS] Error al notificar vía WebSocket:', err);
        }

        res.status(201).json({
            errorsExistFlag: false,
            message: 'Regla de evento creada correctamente',
            totalResults: 1,
            items: rule
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[EVENTS] Error al crear regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al crear la regla de evento' });
    } finally {
        client.release();
    }
});

// Actualizar regla (reemplaza sus condiciones)
router.put('/events/rules/:event_id', authenticateToken, async (req, res) => {
    const { event_id } = req.params;
    const { name, description, severity, logical_operator, is_enabled, actions, conditions } = req.body;
    const badPut = conditionsError(conditions);
    if (badPut) return res.status(400).json({ errorsExistFlag: true, message: badPut });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const ruleResult = await client.query(
            `UPDATE mes_event_rules
             SET name = $1, description = $2, severity = $3, logical_operator = $4,
                 is_enabled = $5, actions = $6, updated_at = now()
             WHERE event_id = $7
             RETURNING *`,
            [name, description || null, severity || 'warning', logical_operator || 'AND', is_enabled ?? true, actions || {}, event_id]
        );

        if (ruleResult.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ errorsExistFlag: true, message: 'Regla no encontrada' });
        }
        const rule = ruleResult.rows[0];

        await client.query('DELETE FROM mes_event_conditions WHERE event_id = $1', [event_id]);
        await insertConditions(client, event_id, conditions);

        // Una edición cambia el criterio de disparo: se limpia el estado activo para re-evaluar desde cero
        await client.query('DELETE FROM mes_event_active_states WHERE event_id = $1', [event_id]);

        await client.query('COMMIT');

        try {
            notifyEvent(rule.organization_id, { event_id: rule.event_id, name: rule.name }, 'update');
        } catch (err) {
            console.error('[EVENTS] Error al notificar vía WebSocket:', err);
        }

        res.json({
            errorsExistFlag: false,
            message: 'Regla de evento actualizada correctamente',
            totalResults: 1,
            items: rule
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[EVENTS] Error al actualizar regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al actualizar la regla de evento' });
    } finally {
        client.release();
    }
});

// Activar/pausar regla
router.patch('/events/rules/:event_id/status', authenticateToken, async (req, res) => {
    const { event_id } = req.params;
    const { is_enabled } = req.body;

    try {
        const result = await pool.query(
            `UPDATE mes_event_rules SET is_enabled = $1, updated_at = now() WHERE event_id = $2 RETURNING *`,
            [!!is_enabled, event_id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ errorsExistFlag: true, message: 'Regla no encontrada' });
        }

        const rule = result.rows[0];

        if (!rule.is_enabled) {
            await pool.query('DELETE FROM mes_event_active_states WHERE event_id = $1', [event_id]);
        }

        notifyEvent(rule.organization_id, { event_id: rule.event_id, is_enabled: rule.is_enabled }, 'update');

        res.json({
            errorsExistFlag: false,
            message: 'Estado de la regla actualizado correctamente',
            totalResults: 1,
            items: rule
        });
    } catch (error) {
        console.error('[EVENTS] Error al actualizar estado de regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al actualizar el estado de la regla' });
    }
});

// Duplicar regla + condiciones
router.post('/events/rules/:event_id/duplicate', authenticateToken, async (req, res) => {
    const { event_id } = req.params;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const originalResult = await client.query('SELECT * FROM mes_event_rules WHERE event_id = $1', [event_id]);
        if (originalResult.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ errorsExistFlag: true, message: 'Regla no encontrada' });
        }
        const original = originalResult.rows[0];

        const copyResult = await client.query(
            `INSERT INTO mes_event_rules
                (organization_id, name, description, severity, logical_operator, is_enabled, actions, created_by)
             VALUES ($1, $2, $3, $4, $5, false, $6, $7)
             RETURNING *`,
            [
                original.organization_id, `${original.name} (copia)`, original.description,
                original.severity, original.logical_operator, original.actions, original.created_by
            ]
        );
        const copy = copyResult.rows[0];

        const conditionsResult = await client.query('SELECT * FROM mes_event_conditions WHERE event_id = $1', [event_id]);
        await insertConditions(client, copy.event_id, conditionsResult.rows);

        await client.query('COMMIT');

        res.status(201).json({
            errorsExistFlag: false,
            message: 'Regla duplicada correctamente',
            totalResults: 1,
            items: copy
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[EVENTS] Error al duplicar regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al duplicar la regla de evento' });
    } finally {
        client.release();
    }
});

// Eliminar regla
router.delete('/events/rules/:event_id', authenticateToken, async (req, res) => {
    const { event_id } = req.params;

    try {
        const result = await pool.query('DELETE FROM mes_event_rules WHERE event_id = $1 RETURNING *', [event_id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ errorsExistFlag: true, message: 'Regla no encontrada' });
        }

        const rule = result.rows[0];
        notifyEvent(rule.organization_id, { event_id: rule.event_id }, 'delete');

        res.json({
            errorsExistFlag: false,
            message: 'Regla eliminada correctamente',
            totalResults: 1,
            items: rule
        });
    } catch (error) {
        console.error('[EVENTS] Error al eliminar regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al eliminar la regla de evento' });
    }
});

// Historial global de eventos disparados, por organizaciones
router.get('/events/history', authenticateToken, async (req, res) => {
    const orgIds = parseOrgIds(req.query.organizations);
    const { startDate, endDate } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;

    if (orgIds.length === 0) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Parámetro "organizations" requerido en la query (ej. ?organizations=1,2,3)'
        });
    }

    try {
        const params = [orgIds];
        let whereDates = '';
        if (startDate && endDate) {
            whereDates = ` AND DATE(l.activated_at) BETWEEN $2 AND $3`;
            params.push(startDate, endDate);
        }
        params.push(limit, offset);

        const resultado = await pool.query(
            `
            SELECT
                l.log_id, l.event_id, r.name AS event_name, r.severity,
                l.sensor_id, s.name AS sensor_name, s.machine_id, m.name AS machine_name,
                l.activated_at, l.resolved_at, l.trigger_value, l.emails_sent, l.recipients
            FROM mes_event_logs l
            JOIN mes_event_rules r ON r.event_id = l.event_id
            LEFT JOIN mes_sensors s ON s.sensor_id = l.sensor_id
            LEFT JOIN mes_machines m ON m.machine_id = s.machine_id
            WHERE r.organization_id = ANY($1) ${whereDates}
            ORDER BY l.activated_at DESC
            LIMIT $${params.length - 1} OFFSET $${params.length};
            `,
            params
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('[EVENTS] Error al obtener historial:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar el historial de eventos' });
    }
});

// Historial de una regla específica
router.get('/events/rules/:event_id/history', authenticateToken, async (req, res) => {
    const { event_id } = req.params;
    const { startDate, endDate } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;

    try {
        const params = [event_id];
        let whereDates = '';
        if (startDate && endDate) {
            whereDates = ` AND DATE(l.activated_at) BETWEEN $2 AND $3`;
            params.push(startDate, endDate);
        }
        params.push(limit, offset);

        const resultado = await pool.query(
            `
            SELECT l.*, s.name AS sensor_name
            FROM mes_event_logs l
            LEFT JOIN mes_sensors s ON s.sensor_id = l.sensor_id
            WHERE l.event_id = $1 ${whereDates}
            ORDER BY l.activated_at DESC
            LIMIT $${params.length - 1} OFFSET $${params.length};
            `,
            params
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('[EVENTS] Error al obtener historial de la regla:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar el historial de la regla' });
    }
});

module.exports = router;
