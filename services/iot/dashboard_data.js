// services/iot/dashboard_data.js
//
// POST /api/dashboards/data — endpoint batch (solo lectura) para cargar los datos de
// todos los widgets de un dashboard en UNA petición, en lugar de una por widget.
//
// Body:
// {
//   "requests": [
//     { "key": "w12", "kind": "latest",  "sensors": [1, 2] },
//     { "key": "w13", "kind": "series",  "sensors": [3], "start": "ISO", "end": "ISO",
//       "maxPoints": 500, "aggregation": "avg", "period": "hour", "limit": 100 },
//     { "key": "w14", "kind": "heatmap", "sensors": [4], "start": "ISO", "end": "ISO", "aggregation": "max" }
//   ]
// }
// Respuesta: { errorsExistFlag, message, totalResults, items: { [key]: { kind, items, ... } | { error } } }
// Un error en un request no tumba a los demás: ese key trae { error } y el cliente decide (p.ej. usar el endpoint viejo).
// Solo devuelve sensores de las organizaciones del usuario (mes_users_org).

const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const q = require('./sensor_queries');

const MAX_REQUESTS = 100;
const MAX_SENSORS_PER_REQUEST = 200;
const KINDS = ['latest', 'series', 'heatmap'];

/**
 * Resuelve el lote. `filterAccessible(ids)` devuelve el Set de sensores permitidos (por usuario, o por
 * enlace compartido: services/iot/dashboard_share.js). Devuelve { status, body }.
 */
async function runBatch(requests, filterAccessible) {
    if (!Array.isArray(requests) || requests.length === 0) {
        return { status: 400, body: { errorsExistFlag: true, message: 'Debe enviar requests (arreglo no vacío)' } };
    }
    if (requests.length > MAX_REQUESTS) {
        return { status: 400, body: { errorsExistFlag: true, message: `Máximo ${MAX_REQUESTS} requests por llamada` } };
    }
    // Normalizar y validar cada request
    const normalized = requests.map((r, i) => {
        const key = r && r.key !== undefined && r.key !== null ? String(r.key) : String(i);
        const sensors = q.toIntIds(r?.sensors);
        if (!KINDS.includes(r?.kind)) return { key, error: `kind inválido (use ${KINDS.join(', ')})` };
        if (sensors.length === 0) return { key, error: 'sensors vacío o inválido' };
        if (sensors.length > MAX_SENSORS_PER_REQUEST) return { key, error: `Máximo ${MAX_SENSORS_PER_REQUEST} sensores por request` };
        return { key, kind: r.kind, sensors, opts: r };
    });

    // Validar acceso una sola vez para todos los sensores
    const allSensors = [...new Set(normalized.flatMap(r => r.sensors || []))];
    const accessible = await filterAccessible(allSensors);

    // "latest" de todos los requests se resuelve en una sola query
    const latestIds = [...new Set(normalized.filter(r => r.kind === 'latest').flatMap(r => r.sensors).filter(id => accessible.has(id)))];
    const latestRows = await q.getLatest(latestIds);
    const latestBySensor = new Map(latestRows.map(row => [row.sensor_id, row]));

    const items = {};
    await Promise.all(normalized.map(async (r) => {
        if (r.error) { items[r.key] = { error: r.error }; return; }
        const denied = r.sensors.filter(id => !accessible.has(id));
        if (denied.length > 0) { items[r.key] = { error: 'Sin acceso a sensores', denied }; return; }
        try {
            if (r.kind === 'latest') {
                items[r.key] = { kind: 'latest', items: r.sensors.map(id => latestBySensor.get(id)).filter(Boolean) };
            } else if (r.kind === 'series') {
                const { series, bucketSeconds, aggregation } = await q.getSeries(r.sensors, r.opts);
                items[r.key] = { kind: 'series', items: series, bucketSeconds, aggregation };
            } else if (r.kind === 'heatmap') {
                items[r.key] = { kind: 'heatmap', items: await q.getHeatmap(r.sensors, r.opts) };
            }
        } catch (err) {
            items[r.key] = { error: err.message };
        }
    }));
    return { status: 200, body: { errorsExistFlag: false, message: 'OK', totalResults: Object.keys(items).length, items } };
}

router.post('/dashboards/data', authenticateToken, async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    if (!userId) {
        return res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' });
    }
    try {
        const out = await runBatch(req.body?.requests, (ids) => q.filterAccessibleSensors(userId, ids));
        res.status(out.status).json(out.body);
    } catch (error) {
        console.error('[DASHBOARD-DATA] Error:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar datos del dashboard' });
    }
});

module.exports = router;
module.exports.runBatch = runBatch;
