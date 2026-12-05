const pool = require('../../database/pool');
const { notifySensorData } = require('../websocket/websocket');
const { evaluateSensorRules } = require('./rule_engine');
const { applySensorFormula } = require('./sensor_formula');

async function sensorDataHandler(data) {
    const { token, sensor_var, value, comment } = data;

    if (!token || !sensor_var || value === undefined || value === null) {
        return {
            success: false,
            status: 400,
            message: 'Faltan campos: token, sensor_var, value'
        };
    }

    const sensorResult = await pool.query(
        `SELECT s.sensor_id, s.machine_id, s.var, s.formula, s.formula_enabled
         FROM mes_sensors s
         JOIN mes_machines m ON s.machine_id = m.machine_id
         WHERE m.token = $1 AND s.var = $2
         LIMIT 1`,
        [token, sensor_var]
    );

    if (sensorResult.rows.length === 0) {
        return {
            success: false,
            status: 404,
            message: 'Sensor no encontrado para ese token y variable'
        };
    }

    const sensorId = sensorResult.rows[0].sensor_id;
    // Misma fórmula que en el envío de varios valores (antes este camino la ignoraba)
    const finalValue = await applySensorFormula(pool, sensorResult.rows[0], value);

    const result = await pool.query(
        `INSERT INTO mes_sensor_data (sensor_id, value, comment)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [sensorId, finalValue, comment || '']
    );

    const payload = {
        sensorId,
        sensor_var,
        value: result.rows[0].value,
        time: result.rows[0].date_time
    };

    notifySensorData(sensorId, { data: payload });

    try {
        await evaluateSensorRules(sensorId);
    } catch (err) {
        console.error('[EVENTS] Error evaluando reglas para el sensor', sensorId, err);
    }

    return {
        success: true,
        status: 201,
        message: 'OK',
        data: payload
    };
}

async function sensorsDataHandler(data) {
    const { token, items } = data;

    if (!token || !items || !Array.isArray(items)) {
        return {
            success: false,
            status: 400,
            message: 'Faltan parámetros o estructura incorrecta'
        };
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const machineResult = await client.query(
            `SELECT machine_id FROM mes_machines WHERE token = $1 LIMIT 1`,
            [token]
        );

        if (machineResult.rowCount === 0) {
            await client.query('ROLLBACK');
            return {
                success: false,
                status: 404,
                message: 'Token no válido: máquina no encontrada'
            };
        }

        const machine_id = machineResult.rows[0].machine_id;
        const results = [];
        const touchedSensorIds = [];

        // Valores del mismo envío: una fórmula puede usar otras variables del dispositivo
        const batchVars = {};
        for (const it of items) { const n = Number(it && it.value); if (it && it.sensor_var && Number.isFinite(n)) batchVars[it.sensor_var] = n; }

        for (const { sensor_var, value } of items) {
            let sensor_id;
            let sensorRow = null;

            // 1. Buscamos el ID y la fórmula en un solo paso
            const sensorQuery = await client.query(`
        SELECT sensor_id, machine_id, var, formula, formula_enabled FROM mes_sensors
        WHERE machine_id = $1 AND var = $2
        LIMIT 1`,
                [machine_id, sensor_var]
            );

            if (sensorQuery.rowCount === 0) {
                const insertSensorResult = await client.query(`
            INSERT INTO mes_sensors (var, name, icon, created_by, machine_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING sensor_id`,
                    [sensor_var, sensor_var.toUpperCase(), 'help-outline', 'Auto', machine_id]
                );
                sensor_id = insertSensorResult.rows[0].sensor_id;
                results.push({ sensor_var, status: 'Sensor creado automáticamente' });
            } else {
                sensor_id = sensorQuery.rows[0].sensor_id;
                sensorRow = sensorQuery.rows[0];
            }

            // 2. Aplicamos la fórmula si existe y está habilitada (lib/formula.js)
            const valorFinal = sensorRow ? await applySensorFormula(client, sensorRow, value, batchVars) : value;

            // 3. Insertamos el valor calculado
            const insertResult = await client.query(`
        INSERT INTO mes_sensor_data (sensor_id, value)
        VALUES ($1, $2)
        RETURNING value, date_time`,
                [sensor_id, valorFinal]
            );

            const payload = {
                sensorId: sensor_id,
                sensor_var,
                value: insertResult.rows[0].value,
                time: insertResult.rows[0].date_time
            };

            notifySensorData(sensor_id, { data: payload });
            touchedSensorIds.push(sensor_id);
            results.push({ sensor_var, status: 'OK' });
        }

        await client.query('COMMIT');

        // Se evalúa después del COMMIT (fuera de la transacción) para no bloquear
        // el pool con las consultas adicionales que hace el motor de reglas.
        for (const sensor_id of touchedSensorIds) {
            try {
                await evaluateSensorRules(sensor_id);
            } catch (err) {
                console.error('[EVENTS] Error evaluando reglas para el sensor', sensor_id, err);
            }
        }

        return {
            success: true,
            status: 200,
            message: 'OK',
            items: results
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { sensorDataHandler, sensorsDataHandler };
