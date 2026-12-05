const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');
const { validateFormula } = require('../../lib/formula');

//obtener las máquinas por usuario
router.get('/machines/:userId', authenticateToken, async (req, res) => {
    const { userId } = req.params;

    try {
        const resultado = await pool.query(
            'SELECT m.* FROM mes_user_machines um JOIN mes_machines m ON m.machine_id = um.machine_id WHERE um.user_id = $1;',
            [userId]
        );
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('Error al obtener datos:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la base de datos' });
    }
});
//Obtener máquinas por organizaciones
router.get('/machinesByOrganizations', authenticateToken, async (req, res) => {
    const { organizations } = req.query;

    if (!organizations) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Debe enviar el parámetro "organizations" con IDs separados por coma'
        });
    }

    // Convertir a array de números
    const organizationIds = String(organizations)
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));

    if (organizationIds.length === 0) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'No se proporcionaron IDs válidos'
        });
    }

    try {
        const result = await pool.query(
            `
            SELECT
                m.machine_id,
                m.name AS machine_name,
                m.code AS machine_code, m.icon AS machine_icon, m.image AS machine_image, m.latitude, m.longitude,
                m.organization_id
            FROM 
                mes_machines m
            JOIN 
                mes_organizations o ON o.organization_id = m.organization_id
            WHERE 
                o.organization_id = ANY($1)
                AND (m.token IS NULL OR m.token = '')
            ORDER BY 
                m.machine_id;
            `,
            [organizationIds]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: result.rows.length,
            items: result.rows
        });
    } catch (error) {
        console.error('Error al obtener máquinas:', error);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al consultar la base de datos'
        });
    }
});

//obtener las máquinas y sus sensores por usuario
router.get('/machinesAndSensors/:userId', authenticateToken, async (req, res) => {
    const { userId } = req.params;

    try {
        const resultado = await pool.query(
            `SELECT
    m.machine_id,
    m.name AS machine_name,
    m.token AS token,
    m.code AS machine_code, m.icon AS machine_icon, m.image AS machine_image, m.latitude, m.longitude,
    m.organization_id,
    COALESCE(
        json_agg(
            json_build_object(
                'sensor_id', s.sensor_id,
                'sensor_name', s.name,
                'sensor_icon', s.icon,
                'sensor_var', s.var, 'sensor_color', s.color,
                'last_value', sd.value,
                'last_date_time', sd.date_time
            )
        ) FILTER (WHERE s.sensor_id IS NOT NULL),
        '[]'::json
    ) AS sensors
FROM 
    mes_users_machines um
JOIN 
    mes_machines m ON m.machine_id = um.machine_id
LEFT JOIN 
    mes_sensors s ON s.machine_id = m.machine_id
LEFT JOIN LATERAL (
    SELECT sd.value, sd.date_time
    FROM mes_sensor_data sd
    WHERE sd.sensor_id = s.sensor_id
    ORDER BY sd.date_time DESC
    LIMIT 1
) sd ON TRUE
WHERE 
    um.user_id = $1
GROUP BY 
    m.machine_id, m.name, m.code, m.token, m.organization_id
ORDER BY 
    m.name;
`,
            [userId]
        );
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('Error al obtener datos:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la base de datos' });
    }
});
router.get('/machinesAndSensorsByCompany/:companyId', authenticateToken, async (req, res) => {
    const { companyId } = req.params;

    try {
        const resultado = await pool.query(
            `
      SELECT
          m.machine_id,
          m.name AS machine_name,
          m.token AS token,
          m.code AS machine_code, m.icon AS machine_icon, m.image AS machine_image, m.latitude, m.longitude,
          m.organization_id,
          COALESCE(
              json_agg(
                  json_build_object(
                      'sensor_id', s.sensor_id,
                      'sensor_name', s.name,
                      'sensor_icon', s.icon,
                      'sensor_var', s.var, 'sensor_color', s.color,
                      'last_value', sd.value,
                      'last_date_time', sd.date_time
                  )
              ) FILTER (WHERE s.sensor_id IS NOT NULL),
              '[]'::json
          ) AS sensors
      FROM 
          mes_machines m
      JOIN 
          mes_organizations o ON o.organization_id = m.organization_id
      LEFT JOIN 
          mes_sensors s ON s.machine_id = m.machine_id
      LEFT JOIN LATERAL (
          SELECT sd.value, sd.date_time
          FROM mes_sensor_data sd
          WHERE sd.sensor_id = s.sensor_id
          ORDER BY sd.date_time DESC
          LIMIT 1
      ) sd ON TRUE
      WHERE 
          o.company_id = $1 AND m.token IS NOT NULL AND m.token <> ''
      GROUP BY 
          m.machine_id, m.name, m.code, m.token, m.organization_id
      ORDER BY 
          m.machine_id;
      `,
            [companyId]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('Error al obtener datos:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la base de datos' });
    }
});
router.get('/machinesAndSensorsByOrganizations', authenticateToken, async (req, res) => {
    const { organizations } = req.query;

    if (!organizations) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Debe enviar el parámetro "organizations" con IDs separados por coma'
        });
    }

    // Convertir a array de números
    const organizationIds = String(organizations)
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));

    if (organizationIds.length === 0) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'No se proporcionaron IDs válidos'
        });
    }

    try {
        const resultado = await pool.query(
            `
            SELECT
                m.machine_id,
                m.name AS machine_name,
                m.token AS token,
                m.code AS machine_code, m.icon AS machine_icon, m.image AS machine_image, m.latitude, m.longitude,
                m.organization_id,
                m.is_active,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'sensor_id', s.sensor_id,
                            'sensor_name', s.name,
                            'sensor_icon', s.icon,
                            'sensor_var', s.var, 'sensor_color', s.color,
                            'formula', s.formula,
                            'formula_enabled', s.formula_enabled,
                            'last_value', sd.value,
                            'last_date_time', sd.date_time
                        )
                    ) FILTER (WHERE s.sensor_id IS NOT NULL),
                    '[]'::json
                ) AS sensors
            FROM 
                mes_machines m
            JOIN 
                mes_organizations o ON o.organization_id = m.organization_id
            LEFT JOIN 
                mes_sensors s ON s.machine_id = m.machine_id
            LEFT JOIN LATERAL (
                SELECT sd.value, sd.date_time
                FROM mes_sensor_data sd
                WHERE sd.sensor_id = s.sensor_id
                ORDER BY sd.date_time DESC
                LIMIT 1
            ) sd ON TRUE
            WHERE 
                o.organization_id = ANY($1)
                AND m.token IS NOT NULL AND m.token <> ''
            GROUP BY 
                m.machine_id, m.name, m.code, m.token, m.organization_id
            ORDER BY 
                m.machine_id;
            `,
            [organizationIds]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows
        });
    } catch (error) {
        console.error('Error al obtener datos:', error);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al consultar la base de datos'
        });
    }
});
router.get('/machinesAndSensorsByOrganization', authenticateToken, async (req, res) => {
    // Recibimos fechas de Ionic (formato ISO 'YYYY-MM-DDTHH:mm:ss')
    const { organization_id, start_date, end_date } = req.query;

    try {
        const resultado = await pool.query(
            `
            SELECT
                m.machine_id,
                m.name AS machine_name,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'sensor_id', s.sensor_id,
                            'sensor_name', s.name,
                            'last_value', last_val.value,
                            'last_date_time', last_val.date_time,
                            'values', COALESCE(val_range.data_points, '[]'::json)
                        )
                    ) FILTER (WHERE s.sensor_id IS NOT NULL),
                    '[]'::json
                ) AS sensors
            FROM mes_machines m
            LEFT JOIN mes_sensors s ON s.machine_id = m.machine_id
            -- 1. Obtener el último valor histórico
            LEFT JOIN LATERAL (
                SELECT value, date_time
                FROM mes_sensor_data
                WHERE sensor_id = s.sensor_id
                ORDER BY date_time DESC LIMIT 1
            ) last_val ON TRUE
            -- 2. Obtener los últimos 15 datos en el periodo solicitado
            LEFT JOIN LATERAL (
                SELECT json_agg(sub.point) AS data_points
                FROM (
                    SELECT json_build_object('date', sd.date_time, 'value', sd.value) AS point
                    FROM mes_sensor_data sd
                    WHERE sd.sensor_id = s.sensor_id
                    AND sd.date_time BETWEEN $2::timestamp AND $3::timestamp
                    ORDER BY sd.date_time DESC  -- Ordenamos para tomar los más recientes
                    LIMIT 15                    -- Limitamos a los últimos 15
                ) sub
            ) val_range ON TRUE
            WHERE m.organization_id = $1
            AND m.token IS NOT NULL AND m.token <> ''
            GROUP BY m.machine_id, m.name
            ORDER BY m.machine_id;
            `,
            [organization_id, start_date, end_date]
        );

        res.json({ items: resultado.rows });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});
router.get('/machinesAndSensorsLastValues', authenticateToken, async (req, res) => {
    // Recibimos organization_id y el límite deseado (por defecto 15)
    const { organization_id, limit } = req.query;
    const dataLimit = parseInt(String(limit)) || 15;
    try {
        const resultado = await pool.query(
            `
            SELECT
                m.machine_id,
                m.name AS machine_name,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'sensor_id', s.sensor_id,
                            'sensor_name', s.name,
                            'last_value', last_val.value,
                            'last_date_time', last_val.date_time,
                            'values', COALESCE(val_range.data_points, '[]'::json)
                        )
                    ) FILTER (WHERE s.sensor_id IS NOT NULL),
                    '[]'::json
                ) AS sensors
            FROM mes_machines m
            LEFT JOIN mes_sensors s ON s.machine_id = m.machine_id
            -- 1. Obtener el último valor histórico (para el valor actual)
            LEFT JOIN LATERAL (
                SELECT value, date_time
                FROM mes_sensor_data
                WHERE sensor_id = s.sensor_id
                ORDER BY date_time DESC LIMIT 1
            ) last_val ON TRUE
            -- 2. Obtener los últimos 15 datos SIN filtrar por fecha
            LEFT JOIN LATERAL (
                SELECT json_agg(sub.point) AS data_points
                FROM (
                    SELECT json_build_object('date', sd.date_time, 'value', sd.value) AS point
                    FROM mes_sensor_data sd
                    WHERE sd.sensor_id = s.sensor_id
                    ORDER BY sd.date_time DESC
                    LIMIT $2
                ) sub
            ) val_range ON TRUE
            WHERE m.organization_id = $1
            AND m.token IS NOT NULL AND m.token <> ''
            GROUP BY m.machine_id, m.name
            ORDER BY m.machine_id;
            `,
            [organization_id, dataLimit]
        );
        res.json({ items: resultado.rows });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});
router.get('/sensorHistory', authenticateToken, async (req, res) => {
    const { sensor_id, start_date, end_date } = req.query;

    try {
        // 1. Obtener info del sensor y sensores hermanos (de la misma máquina)
        const sensorInfo = await pool.query(`
            SELECT s.*, m.name as machine_name
            FROM mes_sensors s
            JOIN mes_machines m ON s.machine_id = m.machine_id
            WHERE s.sensor_id = $1
        `, [sensor_id]);

        const siblingSensors = await pool.query(`
            SELECT sensor_id, name 
            FROM mes_sensors 
            WHERE machine_id = (SELECT machine_id FROM mes_sensors WHERE sensor_id = $1)
        `, [sensor_id]);

        // 2. Obtener el histórico de datos
        const history = await pool.query(`
            SELECT sensor_data_id, value, date_time, comment
            FROM mes_sensor_data 
            WHERE sensor_id = $1 
            AND date_time BETWEEN $2 AND $3
            ORDER BY date_time DESC
        `, [sensor_id, start_date, end_date]);

        res.json({
            sensor: sensorInfo.rows[0],
            siblings: siblingSensors.rows,
            history: history.rows
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});
//obtener una máquina
router.get('/machine/:machId', authenticateToken, async (req, res) => {
    const { machId } = req.params;

    try {
        const resultado = await pool.query(
            'SELECT * FROM mes_machines WHERE machine_id = $1',
            [machId]
        );
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: resultado.rows.length,
            items: resultado.rows[0] || []
        });
    } catch (error) {
        console.error('Error al obtener datos:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la base de datos' });
    }
});
//agregar nueva máquina
// ---- Apariencia y ubicación del dispositivo (2026-12-04) ----
const MAX_IMAGE_CHARS = 200000; // ~150 KB en base64; el frontend la reduce antes de enviarla
/** Devuelve { ok, sets: [[columna, valor]] } con solo lo que venga en el body (undefined = no tocar, null/'' = borrar). */
function machineLook(body) {
    const sets = [];
    if (body.machine_icon !== undefined) sets.push(['icon', body.machine_icon ? String(body.machine_icon).slice(0, 80) : null]);
    if (body.machine_image !== undefined) {
        const img = body.machine_image ? String(body.machine_image) : null;
        if (img && (!/^data:image\/(png|jpeg|webp);base64,/.test(img) || img.length > MAX_IMAGE_CHARS)) return { ok: false, error: 'Imagen no válida o muy grande (máx. 150 KB)' };
        sets.push(['image', img]);
    }
    for (const [key, lim] of [['latitude', 90], ['longitude', 180]]) {
        if (body[key] === undefined) continue;
        if (body[key] === null || body[key] === '') { sets.push([key, null]); continue; }
        const n = Number(body[key]);
        if (!Number.isFinite(n) || Math.abs(n) > lim) return { ok: false, error: 'Ubicación no válida' };
        sets.push([key, n]);
    }
    return { ok: true, sets };
}
/** Color del sensor: #rgb / #rrggbb / #rrggbbaa, o null (= color del tema). */
function sensorColor(v) { return typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim()) ? v.trim().toLowerCase() : null; }

router.post('/machines', authenticateToken, requirePermission('devices', 'edit'), async (req, res) => {
    const { organization_id, code, name, token, machine_class } = req.body;
    const look = machineLook(req.body);
    if (!look.ok) return res.status(400).json({ errorsExistFlag: true, message: look.error });
    try {
        const cols = ['organization_id', 'code', 'name', 'token', 'class', ...look.sets.map(x => x[0])];
        const vals = [organization_id, code, name, token, machine_class, ...look.sets.map(x => x[1])];
        const result = await pool.query(
            `INSERT INTO MES_MACHINES(${cols.join(', ')}) VALUES(${vals.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING * `,
            vals
        );
        res.status(201).json({
            errorsExistFlag: false,
            message: "OK",
            result: result.rows[0]
        });
    } catch (err) {
        console.error('Error al crear máquina', err);
        res.status(500).json({
            errorsExistFlag: true,
            message: "Error",
        });
    }
});
//actualizar máquina
router.put('/machines/:id', authenticateToken, requirePermission('devices', 'edit'), async (req, res) => {
    const machineId = req.params.id;
    const { machine_name, machine_code, organization_id } = req.body;
    const sensors = Array.isArray(req.body.sensors) ? req.body.sensors : [];

    // Fórmulas habilitadas: deben poder evaluarse (lib/formula.js); las apagadas se guardan tal cual
    for (const s of sensors) {
        if (s && s.formula && s.formula_enabled !== false) {
            const v = validateFormula(s.formula);
            if (!v.ok) return res.status(400).json({ errorsExistFlag: true, message: `Fórmula de «${s.sensor_name || s.sensor_var}»: ${v.error}` });
        }
    }
    // Una variable identifica al sensor dentro del dispositivo: no puede repetirse
    const vars = sensors.map(s => String(s.sensor_var || '').trim()).filter(Boolean);
    const dup = vars.find((v, i) => vars.indexOf(v) !== i);
    if (dup) return res.status(400).json({ errorsExistFlag: true, message: `La variable «${dup}» está repetida` });
    const look = machineLook(req.body);
    if (!look.ok) return res.status(400).json({ errorsExistFlag: true, message: look.error });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Actualizar solo el nombre de la máquina
        const updateMachine = await client.query(
            `UPDATE mes_machines
             SET name = $1, code = $2, organization_id = COALESCE($4, organization_id)${look.sets.map((x, i) => `, ${x[0]} = $${i + 5}`).join('')}
             WHERE machine_id = $3
             RETURNING *`,
            [machine_name, machine_code, machineId, Number(organization_id) || null, ...look.sets.map(x => x[1])]
        );

        if (updateMachine.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ errorsExistFlag: true, message: 'Máquina no encontrada' });
        }

        // 2. Procesar sensores
        for (const sensor of sensors) {
            const { sensor_id, sensor_name, sensor_icon, sensor_var, formula } = sensor;
            const formulaEnabled = sensor.formula_enabled !== false;

            if (sensor_id) {
                // Si tiene ID, actualizar
                await client.query(
                    `UPDATE mes_sensors
                     SET name = $1, icon = $2, var = $3, formula = $6, formula_enabled = $7, color = $8
                     WHERE sensor_id = $4 AND machine_id = $5`,
                    [sensor_name, sensor_icon, sensor_var, sensor_id, machineId, formula, formulaEnabled, sensorColor(sensor.sensor_color)]
                );
            } else {
                // Si no tiene ID, insertar uno nuevo
                await client.query(
                    `INSERT INTO mes_sensors (machine_id, name, icon, var, formula, formula_enabled, color)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [machineId, sensor_name, sensor_icon, sensor_var, formula, formulaEnabled, sensorColor(sensor.sensor_color)]
                );
            }
        }

        await client.query('COMMIT');
        res.json({
            errorsExistFlag: false,
            message: 'OK'
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Error al actualizar máquina y sensores:', err);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al actualizar máquina y sensores' });
    } finally {
        client.release();
    }
});
// Actualizar solo el estado de la máquina
router.put('/updateMachineStatus/:id', authenticateToken, requirePermission('devices', 'edit'), async (req, res) => {
    const machineId = req.params.id;
    const { is_active } = req.body;

    // Validación básica de entrada
    if (is_active === undefined || is_active === null) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'El campo "status" es requerido'
        });
    }

    try {
        const updateMachine = await pool.query(
            `UPDATE mes_machines
             SET is_active = $1
             WHERE machine_id = $2
             RETURNING machine_id`,
            [is_active, machineId]
        );

        if (updateMachine.rows.length === 0) {
            return res.status(404).json({
                errorsExistFlag: true,
                message: 'Máquina no encontrada'
            });
        }

        res.json({
            errorsExistFlag: false,
            message: 'OK'
        });
    } catch (err) {
        console.error('Error al actualizar status de la máquina:', err);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al actualizar el estado en la base de datos'
        });
    }
});
//Eliminar máquina
router.delete('/machines/:id', authenticateToken, requirePermission('devices', 'admin'), async (req, res) => {
    const machineId = req.params.id; // Cambié el nombre de la variable
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // 1. Primero eliminar datos de sensores
        await client.query(`
            DELETE FROM mes_sensor_data 
            WHERE sensor_id IN (
                SELECT sensor_id FROM mes_sensors WHERE machine_id = $1
            )
        `, [machineId]);

        // 2. Luego eliminar los sensores
        await client.query(`
            DELETE FROM mes_sensors WHERE machine_id = $1
        `, [machineId]);

        // 3. Finalmente eliminar la máquina
        const result = await client.query(
            'DELETE FROM mes_machines WHERE machine_id = $1 RETURNING *',
            [machineId]
        );

        if (result.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                errorsExistFlag: true,
                message: 'Máquina no encontrada'
            });
        }

        await client.query('COMMIT');

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error al eliminar máquina:', error);
        res.status(500).json({
            errorsExistFlag: true,
            message: 'Error al eliminar máquina'
        });
    } finally {
        client.release();
    }
});
module.exports = router;