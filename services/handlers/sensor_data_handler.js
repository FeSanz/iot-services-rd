/**
 * Ingesta de lecturas de dispositivos (HTTP `POST /sensorData`, `POST /sensorsData` y MQTT).
 *
 * Cuerpos aceptados (2026-12-05; los dos primeros son los de siempre):
 *   A) una lectura      { token, sensor_var, value, comment?, ts? }
 *   B) lote             { token, items: [{ sensor_var, value, comment?, ts? }], ts? }
 *   C) lote compacto    { token, values: { temp: 21.5, hum: 40 }, ts? }
 *
 *  - value: número, texto numérico o booleano (true = 1, false = 0).
 *  - ts (opcional): hora de la lectura en el dispositivo (ISO 8601, o epoch en segundos o milisegundos).
 *    Sin `ts` se usa la hora del servidor. Sirve para mandar lo que el equipo guardó sin red.
 *    Se acepta de hasta 30 días atrás y 5 minutos adelante; una lectura atrasada (> 2 min) se guarda
 *    pero no se anuncia en vivo ni dispara eventos.
 *  - En el lote, un renglón malo no tumba a los demás: cada uno trae su resultado.
 *  - En el lote, una variable que no existe se da de alta sola; en la lectura única no (404).
 *    Al darse de alta (2026-12-12) toma del renglón `name` (máx. 60) e `icon` (nombre del catálogo de
 *    sensor_icons.js); sin `icon` válido se propone por el nombre o la variable, y si nada coincide queda
 *    'help-outline'. En sensores que ya existen, `name` e `icon` se ignoran.
 *
 * Resultado (misma plantilla en los dos caminos):
 *   { success, status, message, accepted, rejected, server_time,
 *     items: [{ sensor_var, status, code, value?, time?, message? }] }
 *   code: ok | created | invalid_var | invalid_value | invalid_ts | sensor_not_found | error
 */
const pool = require('../../database/pool');
const { notifySensorData } = require('../websocket/websocket');
const { evaluateSensorRules } = require('./rule_engine');
const { applySensorFormula } = require('./sensor_formula');
const { isSensorIcon, suggestSensorIcon } = require('./sensor_icons');

const MAX_ITEMS = 200;
const MAX_PAST_MS = 30 * 24 * 3600 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const LIVE_WINDOW_MS = 2 * 60 * 1000;
/** Nombre de variable que se puede dar de alta sola (las ya creadas a mano se aceptan como estén). */
const AUTO_VAR = /^[A-Za-z0-9_.\-]{1,64}$/;

/** Valor numérico de lo recibido, o null si no sirve. Exportado para pruebas. */
function toNumber(value) {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value.trim());
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

/**
 * Hora de la lectura: undefined = no vino (hora del servidor); null = inválida; Date si sirve.
 * Exportado para pruebas.
 */
function parseTs(ts, now = Date.now()) {
    if (ts === undefined || ts === null || ts === '') return undefined;
    let ms;
    if (typeof ts === 'number' || (typeof ts === 'string' && /^\d+(\.\d+)?$/.test(ts.trim()))) {
        const n = Number(ts);
        ms = n < 1e11 ? n * 1000 : n;          // segundos o milisegundos
    } else if (typeof ts === 'string') {
        ms = Date.parse(ts);
    }
    if (!Number.isFinite(ms)) return null;
    if (ms > now + MAX_FUTURE_MS || ms < now - MAX_PAST_MS) return null;
    return new Date(ms);
}

/** Renglones del cuerpo, venga como venga (lote o lote compacto). Exportado para pruebas. */
function itemsOf(data) {
    if (Array.isArray(data?.items)) return data.items.map(it => ({ ...it, ts: it?.ts ?? data.ts }));
    if (data?.values && typeof data.values === 'object' && !Array.isArray(data.values)) {
        return Object.entries(data.values).map(([sensor_var, value]) => ({ sensor_var, value, ts: data.ts }));
    }
    return null;
}

const reject = (sensor_var, code, message) => ({ sensor_var: sensor_var ?? null, status: 'Error', code, message });
const SENSOR_SQL = 'SELECT sensor_id, machine_id, var, formula, formula_enabled FROM mes_sensors WHERE machine_id = $1 AND var = $2 LIMIT 1';

/**
 * Guarda los renglones de un dispositivo. `autoCreate`: dar de alta las variables que no existan.
 * Devuelve { items, live }: resultado por renglón y los sensores a evaluar en el motor de eventos.
 */
async function store(db, machineId, rows, autoCreate) {
    const now = Date.now();
    const results = [];
    const live = [];
    // Valores del mismo envío: una fórmula puede usar otras variables del dispositivo
    const batchVars = {};
    for (const it of rows) { const n = toNumber(it?.value); if (it && typeof it.sensor_var === 'string' && n !== null) batchVars[it.sensor_var] = n; }

    for (const it of rows) {
        const sensor_var = typeof it?.sensor_var === 'string' ? it.sensor_var.trim() : '';
        if (!sensor_var) { results.push(reject(it?.sensor_var, 'invalid_var', 'Falta sensor_var')); continue; }
        const value = toNumber(it.value);
        if (value === null) { results.push(reject(sensor_var, 'invalid_value', 'value debe ser un número')); continue; }
        const when = parseTs(it.ts, now);
        if (when === null) { results.push(reject(sensor_var, 'invalid_ts', 'ts fuera de rango o con formato inválido')); continue; }

        try {
            let created = false;
            let sensor = (await db.query(SENSOR_SQL, [machineId, sensor_var])).rows[0];
            if (!sensor) {
                if (!autoCreate) { results.push(reject(sensor_var, 'sensor_not_found', 'Sensor no encontrado para ese token y variable')); continue; }
                if (!AUTO_VAR.test(sensor_var)) { results.push(reject(sensor_var, 'invalid_var', 'Nombre de variable no válido (letras, números, _ . -; máx. 64)')); continue; }
                // Índice único (machine_id, var): si otro envío la creó a la vez, se usa esa
                const name = typeof it.name === 'string' && it.name.trim() ? it.name.trim().slice(0, 60) : sensor_var.toUpperCase();
                const icon = isSensorIcon(it.icon) ? it.icon : (suggestSensorIcon(`${name} ${sensor_var}`) || 'help-outline');
                const ins = await db.query(
                    `INSERT INTO mes_sensors (var, name, icon, created_by, machine_id) VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT DO NOTHING RETURNING sensor_id, machine_id, var, formula, formula_enabled`,
                    [sensor_var, name, icon, 'Auto', machineId]);
                sensor = ins.rows[0] || (await db.query(SENSOR_SQL, [machineId, sensor_var])).rows[0];
                created = !!ins.rows[0];
            }

            const finalValue = await applySensorFormula(db, sensor, value, batchVars);
            const saved = (await db.query(
                `INSERT INTO mes_sensor_data (sensor_id, value, comment, date_time)
                 VALUES ($1, $2, $3, COALESCE($4::timestamptz, CURRENT_TIMESTAMP)) RETURNING value, date_time`,
                [sensor.sensor_id, finalValue, typeof it.comment === 'string' ? it.comment.slice(0, 500) : '', when || null])).rows[0];

            // Lo atrasado (memoria del equipo) se guarda, pero no es «en vivo»
            if (!when || now - when.getTime() <= LIVE_WINDOW_MS) {
                notifySensorData(sensor.sensor_id, { data: { sensorId: sensor.sensor_id, sensor_var, value: saved.value, time: saved.date_time } });
                live.push(sensor.sensor_id);
            }
            results.push({
                sensor_var, status: created ? 'Sensor creado automáticamente' : 'OK', code: created ? 'created' : 'ok',
                value: Number(saved.value), time: saved.date_time, sensor_id: sensor.sensor_id,
            });
        } catch (err) {
            console.error('[INGESTA] Error guardando', sensor_var, err.message);
            results.push(reject(sensor_var, 'error', 'No se pudo guardar'));
        }
    }
    return { items: results, live };
}

async function runRules(sensorIds) {
    for (const id of [...new Set(sensorIds)]) {
        try { await evaluateSensorRules(id); }
        catch (err) { console.error('[EVENTS] Error evaluando reglas para el sensor', id, err); }
    }
}

const summary = (items) => {
    const accepted = items.filter(i => i.code === 'ok' || i.code === 'created').length;
    return { accepted, rejected: items.length - accepted, server_time: new Date().toISOString() };
};

async function machineOf(db, token) {
    const r = await db.query('SELECT machine_id FROM mes_machines WHERE token = $1 LIMIT 1', [token]);
    return r.rows[0]?.machine_id ?? null;
}

/** Una lectura: { token, sensor_var, value, comment?, ts? }. La variable debe existir. */
async function sensorDataHandler(data) {
    const { token, sensor_var, value } = data || {};
    if (!token || !sensor_var || value === undefined || value === null) {
        return { success: false, status: 400, message: 'Faltan campos: token, sensor_var, value', ...summary([]), items: [] };
    }
    const machineId = await machineOf(pool, String(token));
    if (machineId === null) {
        // 404 como siempre (no se dice si falló el token o la variable)
        return { success: false, status: 404, message: 'Sensor no encontrado para ese token y variable', ...summary([]), items: [] };
    }
    const { items, live } = await store(pool, machineId, [data], false);
    const it = items[0];
    const ok = it.code === 'ok';
    await runRules(live);
    const { sensor_id, ...pub } = it;
    return {
        success: ok,
        status: ok ? 201 : (it.code === 'sensor_not_found' ? 404 : it.code === 'error' ? 500 : 400),
        message: ok ? 'OK' : it.message,
        ...summary(items), items: [pub],
        data: ok ? { sensorId: sensor_id, sensor_var: it.sensor_var, value: it.value, time: it.time } : undefined,
    };
}

/** Lote: { token, items: [...] } o { token, values: { var: valor } }. */
async function sensorsDataHandler(data) {
    const token = data?.token;
    const rows = itemsOf(data);
    if (!token || !rows) {
        return { success: false, status: 400, message: 'Faltan parámetros o estructura incorrecta', ...summary([]), items: [] };
    }
    if (rows.length === 0 || rows.length > MAX_ITEMS) {
        return { success: false, status: 400, message: `Se aceptan de 1 a ${MAX_ITEMS} lecturas por envío`, ...summary([]), items: [] };
    }

    // Una sola conexión para todo el lote (sin transacción: un renglón malo no deshace a los demás)
    const client = await pool.connect();
    let out;
    try {
        const machineId = await machineOf(client, String(token));
        if (machineId === null) {
            return { success: false, status: 404, message: 'Token no válido: máquina no encontrada', ...summary([]), items: [] };
        }
        out = await store(client, machineId, rows, true);
    } finally {
        client.release();
    }

    // Después de soltar la conexión, para no ocupar el pool con las consultas del motor de reglas
    await runRules(out.live);

    const items = out.items.map(({ sensor_id, ...pub }) => pub);
    const s = summary(items);
    const ok = s.accepted > 0;
    return {
        success: ok,
        status: ok ? 200 : 422,
        message: ok ? (s.rejected ? `OK con ${s.rejected} rechazada(s)` : 'OK') : 'Ninguna lectura válida',
        ...s, items,
    };
}

module.exports = { sensorDataHandler, sensorsDataHandler, toNumber, parseTs, itemsOf, MAX_ITEMS };
