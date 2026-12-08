// services/iot/sensor_queries.js
//
// Consultas de lectura de datos de sensor reutilizables (solo SELECT).
// Las usa el endpoint batch POST /dashboards/data (dashboard_data.js).
// Las rutas históricas de sensor_data.js NO usan este módulo a propósito:
// se dejan intactas para garantizar que sus respuestas no cambien.

const pool = require('../../database/pool');

const MAX_POINTS_MIN = 10;
const MAX_POINTS_MAX = 5000;
// Tope del dato crudo por sensor (2026-12-07): sin agrupar no se devuelve todo el historial de golpe.
const RAW_MAX = 50000;
// Tamaños de bucket "redondos" en segundos: 1s ... 1 semana.
const BUCKET_STEPS = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800];

const AGGREGATIONS = {
    avg: 'ROUND(AVG(sd.value), 4)',
    max: 'MAX(sd.value)',
    min: 'MIN(sd.value)',
    median: 'ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY sd.value)::numeric, 4)',
    sum: 'SUM(sd.value)',
    count: 'COUNT(sd.value)'
};

// Periodos fijos (mismos nombres que GET /sensorsData?period=)
const PERIOD_SECONDS = {
    minute: 60, '5_minutes': 300, '15_minutes': 900, '30_minutes': 1800,
    hour: 3600, '5_hours': 18000, day: 86400
};

function pickBucketSeconds(rangeSeconds, maxPoints) {
    const ideal = rangeSeconds / maxPoints;
    return BUCKET_STEPS.find(step => step >= ideal) || BUCKET_STEPS[BUCKET_STEPS.length - 1];
}

function toIntIds(list) {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0))];
}

// Sensores (de la lista) a los que el usuario tiene acceso por sus organizaciones.
async function filterAccessibleSensors(userId, sensorIds) {
    if (sensorIds.length === 0) return new Set();
    const result = await pool.query(
        `SELECT s.sensor_id
         FROM mes_sensors s
         JOIN mes_machines m ON m.machine_id = s.machine_id
         JOIN mes_users_org uo ON uo.organization_id = m.organization_id
         WHERE uo.user_id = $1 AND s.sensor_id = ANY($2::int[])`,
        [userId, sensorIds]
    );
    return new Set(result.rows.map(r => r.sensor_id));
}

// Último valor por sensor, una sola query para todos.
// LATERAL + LIMIT 1 lee solo la última fila de cada sensor con idx_sensor_data_sensor_time;
// el DISTINCT ON anterior recorría todo el historial (≈4 s con 24 mil lecturas). Mismo resultado.
const LATEST_SQL = `SELECT s.sensor_id, s.name AS sensor_name, l.value, l.date_time
    FROM mes_sensors s
    CROSS JOIN LATERAL (
        SELECT sd.value, sd.date_time FROM mes_sensor_data sd
        WHERE sd.sensor_id = s.sensor_id AND sd.date_time IS NOT NULL
        ORDER BY sd.date_time DESC LIMIT 1
    ) l
    WHERE s.sensor_id = ANY($1::int[])
    ORDER BY s.sensor_id`;

async function getLatest(sensorIds) {
    if (sensorIds.length === 0) return [];
    const result = await pool.query(LATEST_SQL, [sensorIds]);
    return result.rows.map(row => ({
        sensor_id: row.sensor_id,
        sensor_name: row.sensor_name,
        value: row.value,
        date_time: row.date_time
    }));
}

// Serie de tiempo por sensor. Misma forma de puntos que GET /sensorsData:
// { id, value, comment, date_time_end, time }, orden descendente por tiempo.
// Opciones: start, end (ISO), limit, aggregation, period | maxPoints.
async function getSeries(sensorIds, opts) {
    const { start, end } = opts;
    const limit = opts.limit ? parseInt(opts.limit, 10) : null;
    const aggregation = (opts.aggregation || 'avg').toLowerCase();

    let bucketSeconds = null;
    if (opts.period) {
        bucketSeconds = PERIOD_SECONDS[opts.period];
        if (!bucketSeconds) throw new Error(`period inválido: ${opts.period}`);
    } else if (opts.maxPoints !== undefined && opts.maxPoints !== null) {
        const maxPoints = parseInt(opts.maxPoints, 10);
        if (isNaN(maxPoints) || maxPoints < MAX_POINTS_MIN || maxPoints > MAX_POINTS_MAX) {
            throw new Error(`maxPoints debe estar entre ${MAX_POINTS_MIN} y ${MAX_POINTS_MAX}`);
        }
        const startMs = Date.parse(start), endMs = Date.parse(end);
        if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) throw new Error('maxPoints requiere start y end válidos');
        bucketSeconds = pickBucketSeconds((endMs - startMs) / 1000, maxPoints);
    }
    if (bucketSeconds && !AGGREGATIONS[aggregation]) throw new Error(`aggregation inválida: ${opts.aggregation}`);
    if (limit !== null && (isNaN(limit) || limit < 1)) throw new Error('limit inválido');

    const series = await Promise.all(sensorIds.map(async (sensorId) => {
        const values = [sensorId];
        let where = 'WHERE sd.sensor_id = $1';
        let p = 2;
        if (start) { values.push(start); where += ` AND sd.date_time >= $${p++}`; }
        if (end) { values.push(end); where += ` AND sd.date_time <= $${p++}`; }

        let query;
        if (bucketSeconds) {
            values.push(bucketSeconds);
            const b = `$${p++}::int`;
            const bStart = `to_timestamp(floor(extract(epoch from sd.date_time) / ${b}) * ${b})`;
            const bEnd = `(${bStart} + make_interval(secs => ${b}))`;
            query = `
                SELECT NULL AS sensor_data_id, s.name AS sensor_name,
                       ${AGGREGATIONS[aggregation]} AS value,
                       ${bStart} AS date_time, ${bEnd} AS date_time_end,
                       'Lapso de: ' || ${bStart}::text || ' a ' || ${bEnd}::text AS comment
                FROM mes_sensor_data sd
                JOIN mes_sensors s ON sd.sensor_id = s.sensor_id
                ${where}
                GROUP BY s.name, sd.sensor_id, ${bStart}
                ORDER BY date_time DESC`;
        } else {
            query = `
                SELECT sd.sensor_data_id, s.name AS sensor_name, sd.value, sd.date_time, sd.comment
                FROM mes_sensor_data sd
                JOIN mes_sensors s ON sd.sensor_id = s.sensor_id
                ${where}
                ORDER BY sd.date_time DESC`;
        }
        const cap = bucketSeconds ? limit : Math.min(limit || RAW_MAX, RAW_MAX);
        if (cap) { values.push(cap); query += ` LIMIT $${p++}`; }

        const result = await pool.query(query, values);
        return {
            sensor_id: sensorId,
            sensor_name: result.rows[0]?.sensor_name || null,
            data: result.rows.map(row => ({
                id: row.sensor_data_id,
                value: row.value,
                comment: row.comment,
                date_time_end: row.date_time_end,
                time: row.date_time
            }))
        };
    }));

    return { series, bucketSeconds, aggregation: bucketSeconds ? aggregation : null };
}

// Agregado día × hora (misma forma que GET /sensorsDataHM).
async function getHeatmap(sensorIds, opts) {
    const aggregation = (opts.aggregation || 'avg').toLowerCase();
    if (!AGGREGATIONS[aggregation]) throw new Error(`aggregation inválida: ${opts.aggregation}`);
    if (!opts.start || !opts.end) throw new Error('heatmap requiere start y end');

    return Promise.all(sensorIds.map(async (sensorId) => {
        const result = await pool.query(
            `SELECT (sd.date_time AT TIME ZONE 'UTC')::date AS day,
                    s.name AS sensor_name,
                    EXTRACT(HOUR FROM sd.date_time AT TIME ZONE 'UTC') AS hour,
                    ${AGGREGATIONS[aggregation]} AS calculated_value
             FROM mes_sensors s
             JOIN mes_sensor_data sd ON sd.sensor_id = s.sensor_id
             WHERE s.sensor_id = $1 AND sd.date_time >= $2::timestamptz AND sd.date_time < $3::timestamptz
             GROUP BY 1, 2, 3
             ORDER BY day DESC, hour ASC`,
            [sensorId, opts.start, opts.end]
        );
        return {
            sensor_id: sensorId,
            sensor_name: result.rows[0]?.sensor_name || null,
            data: result.rows.map(row => ({
                value: row.calculated_value !== null ? parseFloat(row.calculated_value) : 0,
                time: `${new Date(row.day).toISOString().split('T')[0]}T${String(row.hour || 0).padStart(2, '0')}:00:00Z`
            }))
        };
    }));
}

module.exports = { toIntIds, filterAccessibleSensors, getLatest, getSeries, getHeatmap, pickBucketSeconds, AGGREGATIONS, LATEST_SQL };
