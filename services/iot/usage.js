// Consumo de datos (solo SuperAdmin) — 2026-12-05.
// Solo lectura, sin cambios de esquema. Estima cuánto ocupa lo guardado por planta, dispositivo, sensor, tablero y usuario.
//   GET /admin/usage[?refresh=1]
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

router.get('/admin/usage', authenticateToken, requireRole('SuperAdmin'), async (req, res) => {
    try {
        const platform = await isPlatform(req.user.user_id);
        const companyId = await companyOf(req.user.user_id);
        if (!companyId) return res.status(404).json({ errorsExistFlag: true, message: 'Sin compañía' });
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
            const data = await entry.pending;
            return res.json({ errorsExistFlag: false, cached: false, ...scoped(data, platform) });
        }
        if (!entry.data) { const data = await entry.pending; return res.json({ errorsExistFlag: false, cached: false, ...scoped(data, platform) }); }
        res.json({ errorsExistFlag: false, cached: true, ...scoped(entry.data, platform) });
    } catch (err) {
        console.error('[usage]', err.message);
        res.status(500).json({ errorsExistFlag: true, message: 'No se pudo calcular el consumo' });
    }
});

module.exports = router;
