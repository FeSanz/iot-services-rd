const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');
const { evaluateFormula, validateFormula, FUNCTIONS } = require('../../lib/formula');

// Probar una fórmula con el mismo motor que la ingesta (editor de Dispositivos)
/** Color del sensor: #rgb / #rrggbb / #rrggbbaa, o null (= color del tema). */
const cleanColor = (v) => (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim()) ? v.trim().toLowerCase() : null);

router.post('/sensors/formula/test', authenticateToken, (req, res) => {
    const { formula, value, prev, vars } = req.body || {};
    const check = validateFormula(formula);
    if (!check.ok) return res.json({ errorsExistFlag: false, items: { ok: false, error: check.error } });
    const out = evaluateFormula(formula, value, { prev, vars: vars && typeof vars === 'object' ? vars : {} });
    res.json({ errorsExistFlag: false, items: { ...out, vars: check.vars || [] } });
});

// Funciones disponibles en las fórmulas
router.get('/sensors/formula/functions', authenticateToken, (req, res) => {
    res.json({ errorsExistFlag: false, items: Object.keys(FUNCTIONS) });
});

//obtener los sensores por usuarios
router.get('/sensors/:machineId', authenticateToken, async (req, res) => {
    const { machineId } = req.params;

    try {
        const result = await pool.query(
            'SELECT * FROM mes_sensors WHERE machine_id = $1',
            [machineId]
        );

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: result.rows.length,
            items: result.rows
        });
    } catch (error) {
        console.error('Error al obtener sensores:', error);
        res.status(500).json({ error: 'Error al consultar sensores' });
    }
});


//agregar nuevo dispositivo
router.post('/sensors/:machine_id', authenticateToken, requirePermission('devices', 'edit'), async (req, res) => {
    const { machine_id } = req.params;
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'No se recibieron sensores para insertar.' });
    }
    try {
        const insertedSensors = [];
        for (const item of items) {
            const { sensor_name, sensor_var, sensor_icon, created_by, updated_by, formula } = item;
            const formulaEnabled = item.formula_enabled !== false;

            const result = await pool.query(
                `INSERT INTO mes_sensors (
                    name, var, icon, machine_id, created_date, created_by, updated_date, updated_by, formula, formula_enabled, color
                ) VALUES (
                    $1, $2, $3, $4, CURRENT_TIMESTAMP, $5, CURRENT_TIMESTAMP, $6, $7, $8, $9
                ) RETURNING *`,
                [sensor_name, sensor_var, sensor_icon, machine_id, created_by, updated_by, formula, formulaEnabled, cleanColor(item.sensor_color)]
            );

            insertedSensors.push(result.rows[0]);
        }

        res.status(201).json({
            existError: false,
            message: 'Sensores creados',
            insertedCount: insertedSensors.length,
            items: insertedSensors
        });

    } catch (error) {
        console.error('Error al crear sensores:', error);
        res.status(500).json({ error: 'Error al crear sensores' });
    }
});


//actualizar sensor
router.put('/sensors/:id', authenticateToken, requirePermission('devices', 'edit'), async (req, res) => {
    const sensorId = req.params.id;
    const { name, var: variable, icon, machine_id, updated_by, formula } = req.body;
    try {
        const result = await pool.query(`UPDATE mes_sensors SET name = $1, var = $2, icon = $3, machine_id = $4, formula = $7, formula_enabled = COALESCE($8, formula_enabled), color = CASE WHEN $9 THEN $10 ELSE color END, updated_date = CURRENT_TIMESTAMP, updated_by = $5 WHERE sensor_id = $6 RETURNING *`,
            [name, variable, icon, machine_id, updated_by, sensorId, formula, typeof req.body.formula_enabled === 'boolean' ? req.body.formula_enabled : null, req.body.color !== undefined, cleanColor(req.body.color)]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                existError: true,
                message: 'Sensor no encontrado',
            });
        }
        res.status(201).json({
            existError: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar sensor:', error);
        res.status(500).json({ error: 'Error al actualizar sensor' });
    }
});
//Eliminar Sensor
router.delete('/sensors/:id', authenticateToken, requirePermission('devices', 'admin'), async (req, res) => {
    const sensorId = req.params.id;

    try {
        const result = await pool.query(
            'DELETE FROM mes_sensors WHERE sensor_id = $1 RETURNING *',
            [sensorId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({
                existError: true,
                message: 'Sensor no encontrado'
            });
        }

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        console.error('Error al eliminar sensor:', error);
        res.status(500).json({ error: 'Error al eliminar sensor' });
    }
});
module.exports = router;