// Pruebas de lib/kpis.js: `node lib/kpis.test.js`
const assert = require('assert');
const { computeKpis, isPlanned, merge } = require('./kpis');

assert.strictEqual(isPlanned('Paro programado'), true);
assert.strictEqual(isPlanned('Paro NO programado'), false);
assert.strictEqual(isPlanned(''), false);
assert.deepStrictEqual(merge([[5, 9], [0, 3], [2, 4], [9, 10]]), [[0, 4], [5, 10]]);

const H = 3600000, t0 = Date.UTC(2026, 0, 5, 0, 0, 0);
const iso = (h) => new Date(t0 + h * H).toISOString();
const r = computeKpis({
    machines: [{ machine_id: 1, name: 'A' }, { machine_id: 2, name: 'B' }],
    alerts: [
        // A: 2 h de paro no programado (1 h + 1 h), atendidos a los 15 y 45 min; 2 h programadas
        { alert_id: 1, machine_id: 1, name: 'Banda', type: 'Paro NO programado', area: 'Mantenimiento', start_date: iso(2), end_date: iso(3), response_time: iso(2.25) },
        { alert_id: 2, machine_id: 1, name: 'Banda', type: 'Paro NO programado', area: 'Mantenimiento', start_date: iso(10), end_date: iso(11), response_time: iso(10.75) },
        { alert_id: 3, machine_id: 1, name: 'Limpieza', type: 'Paro programado', area: 'Producción', start_date: iso(20), end_date: iso(22) },
        // empezó antes del periodo: cuenta su tiempo, no como paro nuevo
        { alert_id: 4, machine_id: 2, name: 'Sensor', type: 'Paro NO programado', area: 'Calidad', start_date: iso(-2), end_date: iso(1) },
        // de otra máquina: se ignora
        { alert_id: 5, machine_id: 9, name: 'X', type: 'Paro NO programado', start_date: iso(1), end_date: iso(2) },
    ],
    start: iso(0), end: iso(24), now: t0 + 48 * H, tzOffset: 0,
});
const a = r.machines.find(m => m.machine_id === 1), b = r.machines.find(m => m.machine_id === 2);
assert.strictEqual(a.unplanned_down_min, 120);
assert.strictEqual(a.planned_down_min, 120);
assert.strictEqual(a.stops, 2);
assert.strictEqual(a.mttr_min, 60);
assert.strictEqual(a.mtbf_min, (24 - 4) * 60 / 2);
assert.strictEqual(a.mtta_min, 30);
assert.ok(Math.abs(a.availability - 20 / 22) < 1e-9);
assert.strictEqual(b.unplanned_down_min, 60);
assert.strictEqual(b.stops, 0);
assert.strictEqual(b.mttr_min, null);
assert.ok(Math.abs(r.total.availability - (48 - 5) / (48 - 2)) < 1e-9);
assert.strictEqual(r.total.stops, 2);
assert.strictEqual(r.total.oee, null);
assert.strictEqual(r.period.bucket, 'hour');
assert.strictEqual(r.trend.length, 24);
assert.strictEqual(r.trend[2].down_min, 60);
assert.strictEqual(r.failures[0].name, 'Banda');
assert.strictEqual(r.failures[0].count, 2);
assert.strictEqual(r.failures[0].minutes, 120);
assert.strictEqual(r.types.find(t => t.name === 'Programado').minutes, 120);

// paro abierto: llega hasta «ahora», no hasta el fin pedido en el futuro
const open = computeKpis({ machines: [{ machine_id: 1 }], alerts: [{ machine_id: 1, type: 'Paro NO programado', start_date: iso(1) }], start: iso(0), end: iso(100), now: t0 + 4 * H });
assert.strictEqual(open.machines[0].unplanned_down_min, 180);
assert.strictEqual(open.machines[0].period_min, 240);
assert.strictEqual(open.machines[0].timeline[0].open, true);

// días alineados a la hora local (UTC−6)
const day = computeKpis({ machines: [{ machine_id: 1 }], alerts: [], start: iso(0), end: iso(24 * 5), now: t0 + 24 * 30 * H, tzOffset: 360 });
assert.strictEqual(day.period.bucket, 'day');
assert.strictEqual(new Date(day.trend[1].t).getUTCHours(), 6);
assert.strictEqual(day.total.availability, 1);

console.log('kpis: TODO OK');
