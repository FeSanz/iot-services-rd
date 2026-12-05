/**
 * Indicadores de mantenimiento y disponibilidad a partir de los paros (mes_alerts) — 2026-12-05.
 * Puro (sin base de datos): lo usa services/iot/kpis.js y se puede probar con `node lib/kpis.test.js`.
 *
 * Definiciones (por máquina y para el total):
 *   periodo            = fin − inicio
 *   paro programado    = unión de paros cuya falla es «Paro programado»
 *   paro no programado = unión de todos los paros − paro programado
 *   tiempo planeado    = periodo − paro programado
 *   tiempo operando    = periodo − todos los paros
 *   disponibilidad     = tiempo operando / tiempo planeado
 *   paros              = paros no programados que empezaron dentro del periodo
 *   MTTR               = paro no programado / paros          (tiempo medio de reparación)
 *   MTBF               = tiempo operando / paros             (tiempo medio entre fallas)
 *   MTTA               = promedio de (atención − inicio)     (tiempo medio de respuesta)
 * Rendimiento y calidad necesitan conteo de piezas (buenas, rechazadas y ritmo ideal): sin esa fuente van en null,
 * y el OEE también (no se inventa con la sola disponibilidad).
 */

const MIN = 60000;

const ms = (v) => (v == null ? null : new Date(v).getTime());
const isPlanned = (type) => {
    const t = String(type || '').toLowerCase();
    return t.includes('programado') && !/\bno\s+programado/.test(t);
};

/** Une intervalos [s, e] que se tocan o enciman. */
function merge(list) {
    const sorted = list.filter(x => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const [s, e] of sorted) {
        const last = out[out.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else out.push([s, e]);
    }
    return out;
}
const total = (list) => list.reduce((a, x) => a + (x[1] - x[0]), 0);
/** Recorta intervalos (ya unidos) a [s, e]. */
const clip = (list, s, e) => list.map(x => [Math.max(x[0], s), Math.min(x[1], e)]).filter(x => x[1] > x[0]);

function ratios(period, plannedDown, allDown, stops, attend) {
    const plannedTime = Math.max(0, period - plannedDown);
    const run = Math.max(0, period - allDown);
    const unplanned = Math.max(0, allDown - plannedDown);
    return {
        period_min: period / MIN,
        planned_down_min: plannedDown / MIN,
        unplanned_down_min: unplanned / MIN,
        run_min: run / MIN,
        availability: plannedTime > 0 ? run / plannedTime : null,
        stops,
        mttr_min: stops ? unplanned / stops / MIN : null,
        mtbf_min: stops ? run / stops / MIN : null,
        mtta_min: attend.n ? attend.sum / attend.n / MIN : null,
        performance: null,
        quality: null,
        oee: null,
    };
}

/** Tamaño del lapso de la tendencia según lo largo del periodo. */
function pickBucket(spanMs) {
    const h = spanMs / 3600000;
    if (h <= 48) return 'hour';
    if (h <= 24 * 62) return 'day';
    if (h <= 24 * 370) return 'week';
    return 'month';
}

/** Inicio del lapso que contiene a `t`, alineado a la hora local del usuario (`tzOffset` = getTimezoneOffset()). */
function bucketStart(t, bucket, tzOffset) {
    const d = new Date(t - tzOffset * MIN);   // «hora local» leída con los métodos UTC
    if (bucket === 'hour') d.setUTCMinutes(0, 0, 0);
    else {
        d.setUTCHours(0, 0, 0, 0);
        if (bucket === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));   // lunes
        if (bucket === 'month') d.setUTCDate(1);
    }
    return d.getTime() + tzOffset * MIN;
}
function nextBucket(t, bucket, tzOffset) {
    const d = new Date(t - tzOffset * MIN);
    if (bucket === 'hour') d.setUTCHours(d.getUTCHours() + 1);
    else if (bucket === 'day') d.setUTCDate(d.getUTCDate() + 1);
    else if (bucket === 'week') d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d.getTime() + tzOffset * MIN;
}

/**
 * @param {object} p
 * @param {Array}  p.machines  [{ machine_id, name, code, status }]
 * @param {Array}  p.alerts    [{ alert_id, machine_id, name, type, area, status, start_date, end_date, repair_time, response_time }]
 * @param {Date|number|string} p.start, p.end   periodo
 * @param {Date|number} [p.now]                 para paros abiertos (por defecto, ahora)
 * @param {number} [p.tzOffset]                 minutos (getTimezoneOffset del navegador) para alinear días
 * @param {string} [p.bucket]                   hour | day | week | month (por defecto según el periodo)
 */
function computeKpis(p) {
    const now = ms(p.now) || Date.now();
    const start = ms(p.start);
    const end = Math.min(ms(p.end), Math.max(now, start + 1));   // el futuro no cuenta
    const period = Math.max(0, end - start);
    const tz = Number.isFinite(Number(p.tzOffset)) ? Number(p.tzOffset) : 0;
    const bucket = ['hour', 'day', 'week', 'month'].includes(p.bucket) ? p.bucket : pickBucket(period);

    const byMachine = new Map();
    for (const m of p.machines || []) byMachine.set(Number(m.machine_id), { m, all: [], planned: [], stops: 0, attend: { sum: 0, n: 0 }, segs: [] });

    const failures = new Map(), areas = new Map(), types = new Map();
    const bump = (map, key, extra, dur, started) => {
        const k = key || 'Sin asignar';
        const o = map.get(k) || { name: k, ...extra, count: 0, minutes: 0 };
        if (started) o.count += 1;
        o.minutes += dur / MIN;
        map.set(k, o);
    };

    for (const a of p.alerts || []) {
        const g = byMachine.get(Number(a.machine_id));
        if (!g) continue;
        const s0 = ms(a.start_date);
        if (s0 == null) continue;
        const e0 = ms(a.end_date) ?? ms(a.repair_time) ?? now;
        const s = Math.max(s0, start), e = Math.min(e0, end);
        if (e <= s) continue;
        const planned = isPlanned(a.type);
        const started = s0 >= start && s0 < end;
        g.all.push([s, e]);
        if (planned) g.planned.push([s, e]);
        else {
            if (started) g.stops += 1;
            const r = ms(a.response_time);
            if (started && r != null && r >= s0) { g.attend.sum += r - s0; g.attend.n += 1; }
            bump(failures, a.name || 'Sin falla', { type: a.type || '', area: a.area || '' }, e - s, started);
            bump(areas, a.area, {}, e - s, started);
        }
        bump(types, planned ? 'Programado' : 'No programado', {}, e - s, started);
        g.segs.push({ s, e, k: planned ? 'planned' : 'down', name: a.name || '', open: ms(a.end_date) == null && ms(a.repair_time) == null });
    }

    // ---- por máquina
    const machines = [];
    const sum = { planned: 0, all: 0, stops: 0, attend: { sum: 0, n: 0 } };
    const trendSrc = [];
    for (const g of byMachine.values()) {
        const all = merge(g.all), planned = merge(g.planned);
        const plannedDown = total(planned), allDown = total(all);
        sum.planned += plannedDown; sum.all += allDown; sum.stops += g.stops; sum.attend.sum += g.attend.sum; sum.attend.n += g.attend.n;
        trendSrc.push({ all, planned, segs: g.segs });
        machines.push({
            machine_id: Number(g.m.machine_id), name: g.m.name || '', code: g.m.code || '', status: g.m.status || null,
            ...ratios(period, plannedDown, allDown, g.stops, g.attend),
            // Línea de tiempo: solo los paros (lo demás es operación); se limita para no mandar miles de tramos
            timeline: g.segs.sort((a, b) => a.s - b.s).slice(-400).map(x => ({ s: new Date(x.s).toISOString(), e: new Date(x.e).toISOString(), k: x.k, name: x.name, open: x.open })),
        });
    }
    const n = machines.length;
    const totals = ratios(period * n, sum.planned, sum.all, sum.stops, sum.attend);
    totals.period_min = period / MIN;
    totals.machines = n;

    // ---- tendencia
    const trend = [];
    if (period > 0 && n) {
        let t = bucketStart(start, bucket, tz), guard = 0;
        while (t < end && guard++ < 800) {
            const nx = nextBucket(t, bucket, tz);
            const s = Math.max(t, start), e = Math.min(nx, end);
            if (e > s) {
                let allDown = 0, plannedDown = 0, stops = 0;
                for (const g of trendSrc) {
                    allDown += total(clip(g.all, s, e));
                    plannedDown += total(clip(g.planned, s, e));
                    stops += g.segs.filter(x => x.k === 'down' && x.s >= s && x.s < e && x.s > start).length;
                }
                const span = (e - s) * n, plannedTime = span - plannedDown;
                trend.push({
                    t: new Date(s).toISOString(),
                    availability: plannedTime > 0 ? (span - allDown) / plannedTime : null,
                    down_min: (allDown - plannedDown) / MIN,
                    planned_min: plannedDown / MIN,
                    stops,
                });
            }
            t = nx;
        }
    }

    const sortDesc = (map) => [...map.values()].sort((a, b) => b.minutes - a.minutes || b.count - a.count)
        .map(x => ({ ...x, minutes: Math.round(x.minutes * 10) / 10 }));

    return {
        period: { start: new Date(start).toISOString(), end: new Date(end).toISOString(), bucket },
        total: totals,
        machines: machines.sort((a, b) => (a.availability ?? 2) - (b.availability ?? 2)),
        failures: sortDesc(failures).slice(0, 30),
        areas: sortDesc(areas),
        types: sortDesc(types),
        trend,
        notes: { performance: 'Sin conteo de piezas', quality: 'Sin conteo de piezas', oee: 'Requiere rendimiento y calidad' },
    };
}

module.exports = { computeKpis, isPlanned, merge, pickBucket, bucketStart };
