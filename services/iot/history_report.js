/**
 * Histórico de datos con varios sensores (2026-12-04).
 *
 *   GET /sensorsData/stats?sensors=1,2,3&start=ISO&end=ISO
 *       Estadísticas exactas por sensor en el rango (no dependen de cuántos puntos se pinten).
 *   GET /sensorsData/exportMulti?sensors=1,2,3&start=ISO&end=ISO[&period=hour&aggregation=avg][&tz=-360]
 *       Excel con dos hojas: «Resumen» (una fila por sensor) y «Datos»
 *       (con `period`: una fila por lapso y una columna por sensor; sin él: lecturas tal cual, una por fila).
 *
 * Solo lectura. Las fechas del Excel van en la hora local del usuario (`tz` = minutos respecto a UTC,
 * como `-new Date().getTimezoneOffset()`), porque Excel no maneja zonas horarias.
 */
const express = require('express');
const router = express.Router();
const ExcelJS = require('exceljs');
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');

const MAX_SENSORS = 24;
const MAX_ROWS = 200000; // lecturas sin agrupar en un Excel
const PERIOD_SECONDS = { minute: 60, '5_minutes': 300, '15_minutes': 900, '30_minutes': 1800, hour: 3600, '5_hours': 18000, day: 86400 };
const AGGREGATIONS = {
    avg: 'AVG(sd.value)', max: 'MAX(sd.value)', min: 'MIN(sd.value)', sum: 'SUM(sd.value)', count: 'COUNT(sd.value)',
    median: 'percentile_cont(0.5) WITHIN GROUP (ORDER BY sd.value)',
};
const AGG_LABEL = { avg: 'Promedio', max: 'Máximo', min: 'Mínimo', sum: 'Suma', count: 'Conteo', median: 'Mediana' };

function parseQuery(req) {
    const ids = [...new Set(String(req.query.sensors || '').split(',').map(x => parseInt(x.trim(), 10)).filter(Number.isFinite))];
    const start = new Date(String(req.query.start || '')), end = new Date(String(req.query.end || ''));
    if (!ids.length) return { error: 'Falta el parámetro sensors' };
    if (ids.length > MAX_SENSORS) return { error: `Máximo ${MAX_SENSORS} sensores` };
    if (isNaN(start) || isNaN(end) || end <= start) return { error: 'Rango de fechas no válido' };
    return { ids, start, end };
}

const STATS_SQL = `
    SELECT s.sensor_id, s.name AS sensor_name, s.var AS sensor_var, s.color AS sensor_color, s.icon AS sensor_icon,
           m.machine_id, m.name AS machine_name,
           st.count, st.min, st.max, st.avg, st.stddev, st.first_time, st.last_time,
           (SELECT sd.value FROM mes_sensor_data sd WHERE sd.sensor_id = s.sensor_id AND sd.date_time BETWEEN $2 AND $3 ORDER BY sd.date_time DESC LIMIT 1) AS last,
           (SELECT sd.value FROM mes_sensor_data sd WHERE sd.sensor_id = s.sensor_id AND sd.date_time BETWEEN $2 AND $3 ORDER BY sd.date_time ASC LIMIT 1) AS first
    FROM mes_sensors s
    JOIN mes_machines m ON m.machine_id = s.machine_id
    LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS count, MIN(sd.value) AS min, MAX(sd.value) AS max, AVG(sd.value) AS avg, STDDEV_POP(sd.value) AS stddev,
               MIN(sd.date_time) AS first_time, MAX(sd.date_time) AS last_time
        FROM mes_sensor_data sd
        WHERE sd.sensor_id = s.sensor_id AND sd.date_time BETWEEN $2 AND $3
    ) st ON TRUE
    WHERE s.sensor_id = ANY($1)`;

const num = (v) => (v === null || v === undefined ? null : Number(v));

async function loadStats(ids, start, end) {
    const { rows } = await pool.query(STATS_SQL, [ids, start, end]);
    const byId = new Map(rows.map(r => [r.sensor_id, r]));
    return ids.filter(id => byId.has(id)).map(id => {
        const r = byId.get(id);
        return {
            sensor_id: r.sensor_id, sensor_name: r.sensor_name, sensor_var: r.sensor_var, sensor_color: r.sensor_color, sensor_icon: r.sensor_icon,
            machine_id: r.machine_id, machine_name: r.machine_name,
            count: r.count || 0, min: num(r.min), max: num(r.max), avg: num(r.avg), stddev: num(r.stddev),
            first: num(r.first), last: num(r.last), first_time: r.first_time, last_time: r.last_time,
        };
    });
}

router.get('/sensorsData/stats', authenticateToken, requirePermission('history', 'view'), async (req, res) => {
    const q = parseQuery(req);
    if (q.error) return res.status(400).json({ errorsExistFlag: true, message: q.error });
    try {
        const items = await loadStats(q.ids, q.start, q.end);
        res.json({ errorsExistFlag: false, message: 'OK', totalResults: items.length, items });
    } catch (e) {
        console.error('GET /sensorsData/stats:', e.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la base de datos' });
    }
});

router.get('/sensorsData/exportMulti', authenticateToken, requirePermission('history', 'view'), async (req, res) => {
    const q = parseQuery(req);
    if (q.error) return res.status(400).json({ errorsExistFlag: true, message: q.error });
    const period = PERIOD_SECONDS[req.query.period] ? String(req.query.period) : null;
    const aggregation = AGGREGATIONS[String(req.query.aggregation || '').toLowerCase()] ? String(req.query.aggregation).toLowerCase() : 'avg';
    const tz = Math.max(-840, Math.min(840, parseInt(req.query.tz, 10) || 0));
    // Excel no tiene zonas horarias: se desplaza la fecha para que la celda muestre la hora local del usuario
    const local = (d) => (d ? new Date(new Date(d).getTime() + tz * 60000) : null);
    const DATE_FMT = 'dd/mm/yyyy hh:mm:ss';

    try {
        const stats = await loadStats(q.ids, q.start, q.end);
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Condor MES';
        wb.created = new Date();
        const head = (ws) => {
            const row = ws.getRow(ws.rowCount);
            row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
            row.alignment = { vertical: 'middle' };
            ws.views = [{ state: 'frozen', ySplit: ws.rowCount }];
        };

        // ---- Resumen
        const sum = wb.addWorksheet('Resumen');
        sum.addRow(['Histórico de datos']).font = { bold: true, size: 14 };
        sum.addRow(['Desde', local(q.start), 'Hasta', local(q.end), period ? `Agrupado: ${AGG_LABEL[aggregation]} por lapso` : 'Lecturas sin agrupar']);
        sum.getCell('B2').numFmt = DATE_FMT; sum.getCell('D2').numFmt = DATE_FMT;
        sum.addRow([]);
        sum.addRow(['Dispositivo', 'Sensor', 'Variable', 'Registros', 'Mínimo', 'Máximo', 'Promedio', 'Desv. estándar', 'Primer valor', 'Último valor', 'Primer dato', 'Último dato']);
        head(sum);
        for (const s of stats) {
            const r = sum.addRow([s.machine_name, s.sensor_name, s.sensor_var, s.count, s.min, s.max, s.avg, s.stddev, s.first, s.last, local(s.first_time), local(s.last_time)]);
            r.getCell(11).numFmt = DATE_FMT; r.getCell(12).numFmt = DATE_FMT;
            [5, 6, 7, 8, 9, 10].forEach(c => { r.getCell(c).numFmt = '#,##0.00'; });
        }
        sum.columns.forEach((c, i) => { c.width = [22, 26, 18, 11, 12, 12, 12, 14, 13, 13, 20, 20][i] || 14; });

        // ---- Datos
        const data = wb.addWorksheet('Datos');
        const label = (s) => `${s.sensor_name} (${s.machine_name})`;
        if (period) {
            const secs = PERIOD_SECONDS[period];
            const { rows } = await pool.query(
                `SELECT sd.sensor_id, to_timestamp(floor(extract(epoch from sd.date_time) / $4) * $4) AS bucket, ${AGGREGATIONS[aggregation]} AS value
                 FROM mes_sensor_data sd
                 WHERE sd.sensor_id = ANY($1) AND sd.date_time BETWEEN $2 AND $3
                 GROUP BY sd.sensor_id, bucket ORDER BY bucket`,
                [q.ids, q.start, q.end, secs]);
            data.addRow(['Inicio del lapso', ...stats.map(label)]);
            head(data);
            const col = new Map(stats.map((s, i) => [s.sensor_id, i + 1]));
            let cur = null, line = null;
            const flush = () => { if (line) { const r = data.addRow(line); r.getCell(1).numFmt = DATE_FMT; } };
            for (const row of rows) {
                const t = new Date(row.bucket).getTime();
                if (t !== cur) { flush(); cur = t; line = [local(row.bucket), ...stats.map(() => null)]; }
                if (col.has(row.sensor_id)) line[col.get(row.sensor_id)] = num(row.value);
            }
            flush();
            data.columns.forEach((c, i) => { c.width = i === 0 ? 20 : 24; if (i > 0) c.numFmt = '#,##0.00'; });
        } else {
            const { rows } = await pool.query(
                `SELECT sd.sensor_id, sd.date_time, sd.value, sd.comment
                 FROM mes_sensor_data sd
                 WHERE sd.sensor_id = ANY($1) AND sd.date_time BETWEEN $2 AND $3
                 ORDER BY sd.date_time DESC LIMIT $4`,
                [q.ids, q.start, q.end, MAX_ROWS + 1]);
            const byId = new Map(stats.map(s => [s.sensor_id, s]));
            if (rows.length > MAX_ROWS) {
                data.addRow([`Se muestran las ${MAX_ROWS.toLocaleString('es-MX')} lecturas más recientes. Agrupa por lapso o acorta el periodo para verlas todas.`]).font = { italic: true };
                rows.length = MAX_ROWS;
            }
            data.addRow(['Fecha', 'Dispositivo', 'Sensor', 'Valor', 'Comentario']);
            head(data);
            for (const row of rows) {
                const s = byId.get(row.sensor_id) || {};
                const r = data.addRow([local(row.date_time), s.machine_name, s.sensor_name, num(row.value), row.comment || null]);
                r.getCell(1).numFmt = DATE_FMT;
            }
            data.columns.forEach((c, i) => { c.width = [20, 22, 26, 14, 30][i] || 14; });
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="Historico_de_datos.xlsx"');
        await wb.xlsx.write(res);
        res.end();
    } catch (e) {
        console.error('GET /sensorsData/exportMulti:', e.message);
        if (!res.headersSent) res.status(500).json({ errorsExistFlag: true, message: 'No se pudo generar el archivo' });
    }
});

module.exports = router;
