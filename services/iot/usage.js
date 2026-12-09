// Consumo de datos (solo SuperAdmin) — 2026-12-05.
// Solo lectura, sin cambios de esquema. Estima cuánto ocupa lo guardado por planta, dispositivo, sensor, tablero y usuario.
//   GET /admin/usage[?refresh=1][&company_id=]   (company_id solo para la plataforma)
//   GET /admin/usage/traffic?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=<min>[&company_id=]   lecturas por día (u hora) y planta
// El conteo por sensor recorre el índice de mes_sensor_data (tarda varios segundos): el resultado se guarda
// 30 min en memoria por compañía; `refresh=1` lo recalcula (máx. una vez por minuto).
// El peso es una ESTIMACIÓN: tamaño total de la tabla (datos + índices) ÷ filas × lecturas del sensor.
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { requireRole, companyOf } = require('../../middleware/roles');
const { isPlatform } = require('./access_requests');

const TTL_MS = 30 * 60 * 1000;
const MIN_REFRESH_MS = 60 * 1000;
const cache = new Map();   // company_id → { at, data, pending }

async function compute(companyId) {
    const started = Date.now();
    const [sizes, tables, orgs, machines, sensors, boards, users, commands] = await Promise.all([
        pool.query(`
            SELECT pg_database_size(current_database())::bigint AS db_bytes,
                   pg_total_relation_size('mes_sensor_data')::bigint AS data_total,
                   pg_relation_size('mes_sensor_data')::bigint AS data_heap,
                   (SELECT GREATEST(reltuples, 1)::bigint FROM pg_class WHERE oid = 'mes_sensor_data'::regclass) AS data_rows`),
        pool.query(`
            SELECT c.relname AS name, GREATEST(c.reltuples, 0)::bigint AS rows, pg_total_relation_size(c.oid)::bigint AS bytes
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r'
            ORDER BY 3 DESC LIMIT 8`),
        pool.query(`SELECT organization_id, name, code FROM mes_organizations WHERE company_id = $1 ORDER BY name`, [companyId]),
        pool.query(`
            SELECT m.machine_id, m.name, m.code, m.organization_id
            FROM mes_machines m JOIN mes_organizations o ON o.organization_id = m.organization_id
            WHERE o.company_id = $1`, [companyId]),
        pool.query(`
            SELECT s.sensor_id, s.name, s.var, s.machine_id
            FROM mes_sensors s JOIN mes_machines m ON m.machine_id = s.machine_id
            JOIN mes_organizations o ON o.organization_id = m.organization_id
            WHERE o.company_id = $1`, [companyId]),
        pool.query(`
            SELECT g.dashboard_group_id AS id, g.name, g.organization_id, g.created_by,
                   COUNT(d.dashboard_id)::int AS widgets,
                   (pg_column_size(g.*) + COALESCE(SUM(pg_column_size(d.*)), 0))::bigint AS bytes
            FROM mes_dashboards_group g
            JOIN mes_organizations o ON o.organization_id = g.organization_id
            LEFT JOIN mes_dashboards d ON d.dashboard_group_id = g.dashboard_group_id
            WHERE o.company_id = $1
            GROUP BY g.dashboard_group_id`, [companyId]),
        pool.query(`
            SELECT DISTINCT u.user_id, u.name, u.role
            FROM mes_users u JOIN mes_users_org uo ON uo.user_id = u.user_id
            JOIN mes_organizations o ON o.organization_id = uo.organization_id
            WHERE o.company_id = $1`, [companyId]),
        pool.query(`
            SELECT c.user_id, COUNT(*)::int AS n
            FROM mes_control_commands c JOIN mes_organizations o ON o.organization_id = c.organization_id
            WHERE o.company_id = $1 GROUP BY 1`, [companyId]).catch(() => ({ rows: [] })),
    ]);

    const sensorIds = sensors.rows.map(s => s.sensor_id);
    const counts = sensorIds.length ? await pool.query(`
        SELECT sensor_id, COUNT(*)::bigint AS n, MIN(date_time) AS first, MAX(date_time) AS last,
               COUNT(*) FILTER (WHERE date_time > now() - interval '24 hours')::bigint AS n24,
               COUNT(*) FILTER (WHERE date_time > now() - interval '30 days')::bigint AS n30
        FROM mes_sensor_data WHERE sensor_id = ANY($1::int[]) GROUP BY 1`, [sensorIds]) : { rows: [] };

    const z = sizes.rows[0];
    const rowBytes = Number(z.data_total) / Number(z.data_rows);
    const bySensor = new Map(counts.rows.map(r => [r.sensor_id, r]));
    const machineById = new Map(machines.rows.map(m => [m.machine_id, m]));
    const orgById = new Map(orgs.rows.map(o => [o.organization_id, o]));

    const blank = () => ({ readings: 0, readings_24h: 0, readings_30d: 0, bytes: 0, last: null });
    const add = (acc, r) => {
        acc.readings += r.readings; acc.readings_24h += r.readings_24h; acc.readings_30d += r.readings_30d; acc.bytes += r.bytes;
        if (r.last && (!acc.last || r.last > acc.last)) acc.last = r.last;
    };

    const sensorRows = sensors.rows.map(s => {
        const c = bySensor.get(s.sensor_id);
        const m = machineById.get(s.machine_id);
        const readings = c ? Number(c.n) : 0;
        return {
            id: s.sensor_id, name: s.name, var: s.var, machine_id: s.machine_id, machine: m ? m.name : null,
            organization_id: m ? m.organization_id : null,
            readings, readings_24h: c ? Number(c.n24) : 0, readings_30d: c ? Number(c.n30) : 0,
            bytes: Math.round(readings * rowBytes),
            first: c ? c.first : null, last: c ? c.last : null,
        };
    });

    const machineAcc = new Map(machines.rows.map(m => [m.machine_id, { id: m.machine_id, name: m.name, code: m.code, organization_id: m.organization_id, sensors: 0, ...blank() }]));
    const orgAcc = new Map(orgs.rows.map(o => [o.organization_id, { id: o.organization_id, name: o.name, code: o.code, devices: 0, sensors: 0, dashboards: 0, widgets: 0, ...blank() }]));
    const total = { sensors: sensorRows.length, devices: machines.rows.length, ...blank() };
    for (const s of sensorRows) {
        const m = machineAcc.get(s.machine_id);
        if (m) { m.sensors++; add(m, s); }
        const o = orgAcc.get(s.organization_id);
        if (o) { o.sensors++; add(o, s); }
        add(total, s);
    }
    for (const m of machines.rows) { const o = orgAcc.get(m.organization_id); if (o) o.devices++; }

    const userName = new Map(users.rows.map(u => [String(u.user_id), u.name]));
    const boardRows = boards.rows.map(b => {
        const o = orgAcc.get(b.organization_id);
        if (o) { o.dashboards++; o.widgets += b.widgets; }
        return { id: b.id, name: b.name, organization_id: b.organization_id, organization: (orgById.get(b.organization_id) || {}).name || null,
            widgets: b.widgets, bytes: Number(b.bytes), created_by: userName.get(String(b.created_by)) || null };
    });

    const widgetsBy = await pool.query(`
        SELECT d.created_by, COUNT(*)::int AS n, COALESCE(SUM(pg_column_size(d.*)), 0)::bigint AS bytes
        FROM mes_dashboards d JOIN mes_dashboards_group g ON g.dashboard_group_id = d.dashboard_group_id
        JOIN mes_organizations o ON o.organization_id = g.organization_id
        WHERE o.company_id = $1 GROUP BY 1`, [companyId]);
    const wBy = new Map(widgetsBy.rows.map(r => [String(r.created_by), r]));
    const cBy = new Map(commands.rows.map(r => [String(r.user_id), r.n]));
    const userRows = users.rows.map(u => {
        const w = wBy.get(String(u.user_id));
        return { id: u.user_id, name: u.name, role: u.role,
            dashboards: boards.rows.filter(b => String(b.created_by) === String(u.user_id)).length,
            widgets: w ? w.n : 0, bytes: w ? Number(w.bytes) : 0, commands: cBy.get(String(u.user_id)) || 0 };
    });

    const byBytes = (a, b) => b.bytes - a.bytes;
    return {
        computed_at: new Date().toISOString(),
        took_ms: Date.now() - started,
        database: {
            bytes: Number(z.db_bytes), readings_bytes: Number(z.data_total), readings_heap_bytes: Number(z.data_heap),
            readings_rows: Number(z.data_rows), row_bytes: Math.round(rowBytes),
            tables: tables.rows.map(t => ({ name: t.name, rows: Number(t.rows), bytes: Number(t.bytes) })),
        },
        total: { ...total, organizations: orgs.rows.length, dashboards: boardRows.length, users: userRows.length,
            bytes_per_day: Math.round(total.readings_24h * rowBytes) },
        organizations: [...orgAcc.values()].sort(byBytes),
        devices: [...machineAcc.values()].sort(byBytes),
        sensors: sensorRows.sort(byBytes),
        dashboards: boardRows.sort(byBytes),
        users: userRows.sort((a, b) => (b.bytes - a.bytes) || (b.commands - a.commands)),
    };
}

// Tamaño total de la BD y tablas son datos de toda la plataforma: solo los ve el dueño (platform_role).
function scoped(data, platform) {
    if (platform || !data) return data;
    const { database, ...rest } = data;
    return { ...rest, database: { row_bytes: database.row_bytes } };
}

/** Compañía a consultar: la propia; la plataforma puede elegir otra con ?company_id=. */
async function targetCompany(req, platform) {
    const asked = parseInt(req.query.company_id, 10);
    if (platform && Number.isInteger(asked)) {
        const r = await pool.query('SELECT 1 FROM mes_companies WHERE company_id = $1', [asked]);
        return r.rowCount ? asked : null;
    }
    return companyOf(req.user.user_id);
}
async function companyList(platform, companyId) {
    if (!platform) return undefined;
    const r = await pool.query("SELECT company_id AS id, name FROM mes_companies WHERE COALESCE(enabled_flag, 'Y') = 'Y' ORDER BY name");
    return { companies: r.rows, company_id: companyId };
}

router.get('/admin/usage', authenticateToken, requireRole('SuperAdmin'), async (req, res) => {
    try {
        const platform = await isPlatform(req.user.user_id);
        const companyId = await targetCompany(req, platform);
        if (!companyId) return res.status(404).json({ errorsExistFlag: true, message: 'Sin compañía' });
        const extra = await companyList(platform, companyId);
        const send = (cached, data) => res.json({ errorsExistFlag: false, cached, ...scoped(data, platform), ...(extra || {}) });
        let entry = cache.get(companyId);
        const now = Date.now();
        const wantsRefresh = req.query.refresh === '1' && (!entry || !entry.at || now - entry.at > MIN_REFRESH_MS);
        if (!entry || wantsRefresh || (entry.at && now - entry.at > TTL_MS)) {
            if (!entry || !entry.pending) {
                const pending = compute(companyId)
                    .then(data => { cache.set(companyId, { at: Date.now(), data, pending: null }); return data; })
                    .catch(err => { const e = cache.get(companyId); if (e) e.pending = null; if (e && !e.data) cache.delete(companyId); throw err; });
                entry = { at: entry ? entry.at : 0, data: entry ? entry.data : null, pending };
                cache.set(companyId, entry);
            }
            return send(false, await entry.pending);
        }
        if (!entry.data) return send(false, await entry.pending);
        send(true, entry.data);
    } catch (err) {
        console.error('[usage]', err.message);
        res.status(500).json({ errorsExistFlag: true, message: 'No se pudo calcular el consumo' });
    }
});

// ── Tráfico: lecturas por día (u hora) en un rango (2026-12-08) ──────────────────────────────────────────────
// Sin tablas nuevas: se cuenta en mes_sensor_data con el índice (sensor_id, date_time). Contar 30 días de una
// compañía grande recorre ~800 mil entradas (~5 s), así que los DÍAS YA CERRADOS se guardan en memoria (nunca
// cambian): cada día se cuenta una vez y luego sale al instante. «Hoy» y la vista por hora se recalculan (baratos).
const MAX_RANGE_DAYS = 92;
const DAY_CACHE_DAYS = 200;                 // días guardados por compañía y zona horaria
const dayCache = new Map();                 // `${company}|${tz}` → Map('YYYY-MM-DD' → Map(sensor_id → n))
const pendingCounts = new Map();            // misma consulta en curso → se comparte
const shortCache = new Map();               // hoy / por hora: 60 s

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

/** Lecturas por sensor y bucket local ('day' | 'hour') entre dos fechas locales [from, toExcl). */
async function countBuckets(sensorIds, fromDay, toDayExcl, tz, unit) {
    const key = [unit, tz, fromDay, toDayExcl, sensorIds.join(',')].join('|');
    if (pendingCounts.has(key)) return pendingCounts.get(key);
    // Hora local = UTC − tz minutos (tz como getTimezoneOffset del navegador)
    const p = pool.query(`
        SELECT sd.sensor_id,
               to_char(date_trunc('${unit}', sd.date_time - make_interval(mins => $4)), '${unit === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM-DD"T"HH24'}') AS b,
               COUNT(*)::int AS n
          FROM mes_sensor_data sd
         WHERE sd.sensor_id = ANY($1::int[])
           AND sd.date_time >= ($2::date + make_interval(mins => $4)) AT TIME ZONE 'UTC'
           AND sd.date_time <  ($3::date + make_interval(mins => $4)) AT TIME ZONE 'UTC'
         GROUP BY 1, 2`, [sensorIds, fromDay, toDayExcl, tz])
        .then(r => r.rows)
        .finally(() => pendingCounts.delete(key));
    pendingCounts.set(key, p);
    return p;
}

async function traffic(companyId, from, to, tz) {
    const started = Date.now();
    const [sensors, rb] = await Promise.all([
        pool.query(`
            SELECT s.sensor_id, s.machine_id, m.organization_id
              FROM mes_sensors s JOIN mes_machines m ON m.machine_id = s.machine_id
              JOIN mes_organizations o ON o.organization_id = m.organization_id
             WHERE o.company_id = $1`, [companyId]),
        pool.query(`SELECT pg_total_relation_size('mes_sensor_data')::float / GREATEST((SELECT reltuples FROM pg_class WHERE oid = 'mes_sensor_data'::regclass), 1) AS row_bytes`),
    ]);
    const ids = sensors.rows.map(s => s.sensor_id).sort((a, b) => a - b);
    const today = ymd(new Date(Date.now() - tz * 60000));
    const span = daysBetween(from, to) + 1;
    const unit = span <= 2 ? 'hour' : 'day';

    // labels del eje
    const labels = [];
    if (unit === 'day') for (let d = from; d <= to; d = addDays(d, 1)) labels.push(d);
    else for (let d = from; d <= to; d = addDays(d, 1)) for (let h = 0; h < 24; h++) labels.push(d + 'T' + String(h).padStart(2, '0'));

    const counts = new Map();   // bucket → Map(sensor → n)
    const put = (rows) => { for (const r of rows) { if (!counts.has(r.b)) counts.set(r.b, new Map()); counts.get(r.b).set(r.sensor_id, r.n); } };
    if (ids.length) {
        if (unit === 'hour') {
            const k = ['h', companyId, tz, from, to].join('|');
            const hit = shortCache.get(k);
            if (hit && Date.now() - hit.at < 60000) put(hit.rows);
            else { const rows = await countBuckets(ids, from, addDays(to, 1), tz, 'hour'); shortCache.set(k, { at: Date.now(), rows }); put(rows); }
        } else {
            const ck = companyId + '|' + tz;
            if (!dayCache.has(ck)) dayCache.set(ck, new Map());
            const days = dayCache.get(ck);
            const closed = labels.filter(d => d < today);
            const missing = closed.filter(d => !days.has(d));
            if (missing.length) {
                const rows = await countBuckets(ids, missing[0], addDays(missing[missing.length - 1], 1), tz, 'day');
                for (let d = missing[0]; d <= missing[missing.length - 1]; d = addDays(d, 1)) if (d < today) days.set(d, new Map());
                for (const r of rows) if (days.has(r.b)) days.get(r.b).set(r.sensor_id, r.n);
                while (days.size > DAY_CACHE_DAYS) days.delete(days.keys().next().value);
            }
            for (const d of closed) if (days.has(d)) counts.set(d, days.get(d));
            if (labels.includes(today)) {
                const k = ['t', companyId, tz, today].join('|');
                const hit = shortCache.get(k);
                const rows = hit && Date.now() - hit.at < 60000 ? hit.rows : await countBuckets(ids, today, addDays(today, 1), tz, 'day');
                if (!hit || hit.rows !== rows) shortCache.set(k, { at: Date.now(), rows });
                put(rows);
            }
        }
    }
    if (shortCache.size > 500) shortCache.clear();

    // Agregar: serie por planta, total por dispositivo y por sensor
    const orgOf = new Map(sensors.rows.map(s => [s.sensor_id, s.organization_id]));
    const machineOf = new Map(sensors.rows.map(s => [s.sensor_id, s.machine_id]));
    const orgSeries = new Map(), devTotal = new Map(), senTotal = new Map();
    labels.forEach((b, i) => {
        const m = counts.get(b);
        if (!m) return;
        for (const [sid, n] of m) {
            const org = orgOf.get(sid);
            if (org === undefined) continue;
            if (!orgSeries.has(org)) orgSeries.set(org, new Array(labels.length).fill(0));
            orgSeries.get(org)[i] += n;
            devTotal.set(machineOf.get(sid), (devTotal.get(machineOf.get(sid)) || 0) + n);
            senTotal.set(sid, (senTotal.get(sid) || 0) + n);
        }
    });
    return {
        from, to, tz, unit, labels, row_bytes: Math.round(rb.rows[0].row_bytes),
        organizations: [...orgSeries].map(([id, series]) => ({ id, series, total: series.reduce((a, b) => a + b, 0) })),
        devices: [...devTotal].map(([id, total]) => ({ id, total })),
        sensors: [...senTotal].map(([id, total]) => ({ id, total })),
        took_ms: Date.now() - started,
    };
}

const warming = new Set();
function prewarm(companyId, tz) {
    const k = companyId + '|' + tz;
    if (warming.has(k)) return;
    warming.add(k);
    const today = ymd(new Date(Date.now() - tz * 60000));
    traffic(companyId, addDays(today, -30), today, tz)
        .catch(e => console.warn('[usage/traffic] precarga:', e.message))
        .finally(() => setTimeout(() => warming.delete(k), 10 * 60000));
}

router.get('/admin/usage/traffic', authenticateToken, requireRole('SuperAdmin'), async (req, res) => {
    const from = String(req.query.from || ''), to = String(req.query.to || '');
    const tz = Math.max(-840, Math.min(840, parseInt(req.query.tz, 10) || 0));
    const okDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z'));
    if (!okDate(from) || !okDate(to) || to < from) return res.status(400).json({ errorsExistFlag: true, message: 'Fechas inválidas (from y to en AAAA-MM-DD)' });
    if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return res.status(400).json({ errorsExistFlag: true, message: `Máximo ${MAX_RANGE_DAYS} días` });
    try {
        const platform = await isPlatform(req.user.user_id);
        const companyId = await targetCompany(req, platform);
        if (!companyId) return res.status(404).json({ errorsExistFlag: true, message: 'Sin compañía' });
        const out = await traffic(companyId, from, to, tz);
        res.json({ errorsExistFlag: false, ...out });
        // Después de responder: precargar los últimos 31 días para que cambiar de rango sea inmediato
        if (out.unit === 'day') prewarm(companyId, tz);
    } catch (err) {
        console.error('[usage/traffic]', err.message);
        res.status(500).json({ errorsExistFlag: true, message: 'No se pudo calcular el tráfico' });
    }
});

module.exports = router;
