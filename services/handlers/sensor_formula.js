/**
 * Aplica la fórmula de un sensor al valor recibido (ver lib/formula.js).
 * La usan los dos caminos de ingesta (un valor y varios) y MQTT, para que respeten lo mismo.
 */
const { evaluateFormula, externalVars } = require('../../lib/formula');

/**
 * @param {{ query: Function }} db  pool o client de pg
 * @param {{ sensor_id: number, machine_id: number, var: string, formula?: string, formula_enabled?: boolean }} sensor
 * @param {*} value                  valor recibido
 * @param {Record<string, number>} [batchVars]  valores del mismo envío, por variable
 * @returns {Promise<*>} valor a guardar (el original si no hay fórmula, está apagada o falla)
 */
async function applySensorFormula(db, sensor, value, batchVars = {}) {
    const formula = String(sensor.formula ?? '').trim();
    if (!formula || sensor.formula_enabled === false) return value;
    if (!Number.isFinite(Number(value))) return value;

    const needsPrev = /\b(prev|anterior)\b/.test(formula);
    const others = externalVars(formula).filter(v => v !== sensor.var);
    const vars = {};
    let prev;
    try {
        const missing = others.filter(v => !(v in batchVars));
        for (const v of others) if (v in batchVars) vars[v] = batchVars[v];
        if (missing.length || needsPrev) {
            // Último valor guardado de los sensores que hacen falta (y de este, para `prev`)
            const r = await db.query(
                `SELECT s.var, s.sensor_id, d.value
                   FROM mes_sensors s
                   LEFT JOIN LATERAL (SELECT value FROM mes_sensor_data WHERE sensor_id = s.sensor_id ORDER BY date_time DESC LIMIT 1) d ON TRUE
                  WHERE s.machine_id = $1 AND (s.var = ANY($2) OR s.sensor_id = $3)`,
                [sensor.machine_id, missing, sensor.sensor_id]
            );
            for (const row of r.rows) {
                if (row.sensor_id === sensor.sensor_id) prev = row.value;
                else if (row.value !== null) vars[row.var] = Number(row.value);
            }
        }
    } catch (e) {
        console.error(`[FORMULA] No se pudieron leer variables para el sensor ${sensor.sensor_id}:`, e.message);
        return value;
    }
    const out = evaluateFormula(formula, value, { prev, vars });
    if (!out.ok) {
        warnOnce(sensor.sensor_id, formula, out.error);
        return value; // fórmula con error: se guarda el valor original
    }
    return out.value;
}

// Un aviso por sensor+fórmula (no uno por dato)
const warned = new Set();
function warnOnce(sensorId, formula, error) {
    const key = sensorId + '|' + formula;
    if (warned.has(key)) return;
    if (warned.size > 500) warned.clear();
    warned.add(key);
    console.warn(`[FORMULA] Sensor ${sensorId}: ${error}. Se guarda el valor original.`);
}

module.exports = { applySensorFormula };
