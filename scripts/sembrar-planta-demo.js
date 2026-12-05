#!/usr/bin/env node
/**
 * Siembra la planta de demostración (2026-12-05): dispositivos y sensores nuevos, histórico simulado
 * y paros de andón pasados, para que tableros, mapas de calor, KPIs y alertas tengan con qué trabajar.
 *
 *   node scripts/sembrar-planta-demo.js <organization_id> [--dias 21] [--paros 30]
 *
 * - Solo agrega (no borra ni modifica lecturas). Se puede repetir: no duplica dispositivos, sensores,
 *   lecturas (rellena únicamente antes de la primera lectura de cada sensor) ni paros (si ya hay, no agrega).
 * - El histórico sale de los mismos modelos del simulador (scripts/simulador-planta.js), una lectura cada 5 min.
 * - Agrega los dispositivos nuevos a scripts/simulador.local.json (no se sube a git) para mandarles datos en vivo.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const pool = require('../database/pool');
const { MODELS } = require('./simulador-planta');

const ORG = Number(process.argv[2]);
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? Number(process.argv[i + 1]) : def; };
const DAYS = arg('dias', 21), ALERT_DAYS = arg('paros', 30);
if (!Number.isInteger(ORG)) { console.error('Uso: node scripts/sembrar-planta-demo.js <organization_id> [--dias 21] [--paros 30]'); process.exit(1); }

const STEP_S = 300, SUB_S = 10;

/** Dispositivos de la planta: `code` los identifica dentro de la organización. `dx`/`dy` = desplazamiento en el mapa. */
const PLANT = [
  { kind: 'envasadora', code: 'L1-ENV', name: 'Línea 1 · Envasadora', icon: 'cube-outline', dx: 0, dy: 0, weight: 3, sensors: {} },
  { kind: 'servicios', code: 'SRV-CM', name: 'Servicios · Cuarto de máquinas', icon: 'construct-outline', dx: -0.0006, dy: 0.0004, weight: 1, sensors: {} },
  { kind: 'llenadora', code: 'L2-LLE', name: 'Línea 2 · Llenadora', icon: 'flask-outline', dx: 0.0005, dy: 0.0001, weight: 3, sensors: {
    mixer: ['Agitador', 'sync-outline'], mix_level: ['Nivel de mezcla', 'water-outline'], mix_temp: ['Temp. de mezcla', 'thermometer-outline'],
    dose: ['Bomba dosificadora', 'water-outline'], valve: ['Válvula de llenado', 'water-outline'], fill_flow: ['Flujo de llenado', 'speedometer-outline'],
    conv: ['Banda', 'cube-outline'], conv_speed: ['Velocidad de banda', 'speedometer-outline'], bottles: ['Botellas', 'pulse-outline'], alarm: ['Paro / alarma', 'warning-outline'],
  } },
  { kind: 'caldera', code: 'SRV-CAL', name: 'Servicios · Caldera', icon: 'flame-outline', dx: -0.0007, dy: -0.0003, weight: 1, sensors: {
    burner: ['Quemador', 'flame-outline'], steam_pres: ['Presión de vapor', 'speedometer-outline'], steam_temp: ['Temp. de vapor', 'thermometer-outline'],
    water_level: ['Nivel de agua', 'water-outline'], feed_pump: ['Bomba de alimentación', 'water-outline'], gas_flow: ['Flujo de gas', 'speedometer-outline'],
    stack_temp: ['Temp. de chimenea', 'thermometer-outline'],
  } },
  { kind: 'chiller', code: 'SRV-CHI', name: 'Servicios · Chiller', icon: 'snow-outline', dx: 0.0002, dy: -0.0005, weight: 1, sensors: {
    chiller: ['Chiller', 'snow-outline'], t_supply: ['Agua helada · salida', 'thermometer-outline'], t_return: ['Agua helada · retorno', 'thermometer-outline'],
    cw_pump: ['Bomba de recirculación', 'water-outline'], cw_flow: ['Flujo de agua helada', 'speedometer-outline'], fan: ['Ventilador de torre', 'sync-outline'],
    fan_speed: ['Velocidad del ventilador', 'speedometer-outline'],
  } },
];

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function main() {
  const org = (await pool.query('SELECT organization_id, company_id, name FROM mes_organizations WHERE organization_id = $1', [ORG])).rows[0];
  if (!org) throw new Error('No existe la organización ' + ORG);
  console.log(`Organización ${org.organization_id}: ${org.name}`);

  // ---------------------------------------------------------------- dispositivos y sensores
  const machines = (await pool.query('SELECT machine_id, code, token, latitude, longitude FROM mes_machines WHERE organization_id = $1', [ORG])).rows;
  const base = machines.find(m => m.latitude !== null && m.longitude !== null) || { latitude: 19.4326, longitude: -99.1332 };
  const created = [];
  for (const d of PLANT) {
    let m = machines.find(x => x.code === d.code);
    if (!m) {
      const token = crypto.randomUUID();
      m = (await pool.query(
        `INSERT INTO mes_machines (organization_id, code, name, class, token, is_active, icon, latitude, longitude)
         VALUES ($1, $2, $3, 'A1', $4, 'Y', $5, $6, $7) RETURNING machine_id, code, token, latitude, longitude`,
        [ORG, d.code, d.name, token, d.icon, base.latitude + d.dy, base.longitude + d.dx])).rows[0];
      created.push({ kind: d.kind, token });
      console.log(`+ dispositivo ${m.machine_id} ${d.name}`);
    } else if (m.latitude === null || m.longitude === null) {
      await pool.query('UPDATE mes_machines SET latitude = $2, longitude = $3 WHERE machine_id = $1', [m.machine_id, base.latitude + d.dy, base.longitude + d.dx]);
      console.log(`~ ubicación del dispositivo ${m.machine_id} ${d.name}`);
    }
    d.machine_id = m.machine_id;
    const have = (await pool.query('SELECT sensor_id, var FROM mes_sensors WHERE machine_id = $1', [m.machine_id])).rows;
    for (const [v, [name, icon]] of Object.entries(d.sensors)) {
      if (have.some(s => s.var === v)) continue;
      const s = (await pool.query(
        `INSERT INTO mes_sensors (machine_id, name, icon, var, created_by, updated_by) VALUES ($1, $2, $3, $4, 'demo', 'demo') RETURNING sensor_id, var`,
        [m.machine_id, name, icon, v])).rows[0];
      have.push(s);
    }
    d.ids = Object.fromEntries(have.map(s => [s.var, s.sensor_id]));
    console.log(`  ${d.code}: ${have.length} sensores`);
  }

  // dispositivos nuevos → configuración local del simulador (para datos en vivo)
  if (created.length) {
    const file = path.join(__dirname, 'simulador.local.json');
    const local = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    local.devices = [...(local.devices || []), ...created];
    fs.writeFileSync(file, JSON.stringify(local, null, 2));
    console.log(`  simulador.local.json: +${created.length} dispositivos`);
  }

  // ---------------------------------------------------------------- histórico (antes de la primera lectura de cada sensor)
  const now = Date.now(), from = now - DAYS * 86400000;
  for (const d of PLANT) {
    const ids = Object.values(d.ids);
    const first = (await pool.query('SELECT sensor_id, min(date_time) AS t FROM mes_sensor_data WHERE sensor_id = ANY($1) GROUP BY 1', [ids])).rows;
    const until = Object.fromEntries(ids.map(id => [id, now - 60000]));
    for (const r of first) until[r.sensor_id] = new Date(r.t).getTime() - STEP_S * 1000;
    const step = MODELS[d.kind]();
    const sid = [], val = [], at = [];
    for (let t = from; t <= now; t += STEP_S * 1000) {
      let out = [];
      for (let k = STEP_S / SUB_S - 1; k >= 0; k--) out = step(SUB_S, t - k * SUB_S * 1000); // el modelo avanza cada 10 s; se guarda una de cada 30
      for (const [v, value] of out) {
        const id = d.ids[v];
        if (id && t <= until[id]) { sid.push(id); val.push(value); at.push(new Date(t).toISOString()); }
      }
    }
    for (let i = 0; i < sid.length; i += 5000) {
      await pool.query(
        `INSERT INTO mes_sensor_data (sensor_id, value, date_time)
         SELECT * FROM unnest($1::int[], $2::numeric[], $3::timestamptz[])`,
        [sid.slice(i, i + 5000), val.slice(i, i + 5000), at.slice(i, i + 5000)]);
    }
    console.log(`  ${d.code}: +${sid.length} lecturas`);
  }

  // ---------------------------------------------------------------- paros de andón pasados
  const ids = PLANT.map(d => d.machine_id);
  const already = Number((await pool.query('SELECT count(*) AS n FROM mes_alerts WHERE machine_id = ANY($1)', [ids])).rows[0].n);
  if (already) {
    console.log(`Paros: ya hay ${already}, no se agregan`);
  } else {
    const fails = (await pool.query(`SELECT failure_id, type FROM mes_failures WHERE company_id = $1 AND coalesce(type, '') <> ''`, [org.company_id])).rows;
    const planned = fails.filter(f => /programado/i.test(f.type) && !/no\s+programado/i.test(f.type));
    const unplanned = fails.filter(f => /no\s+programado/i.test(f.type));
    if (!unplanned.length) { console.log('Paros: la compañía no tiene fallas de «Paro NO programado»'); }
    else {
      // cada máquina repite unas cuantas fallas (como en una planta real: Pareto con pocas causas dominantes)
      const rows = [];
      for (const d of PLANT) {
        const own = Array.from({ length: 6 }, () => pick(unplanned));
        let t = now - ALERT_DAYS * 86400000 + rand(0, 6) * 3600000;
        while (t < now - 2 * 3600000) {
          const hour = new Date(t).getHours();
          const isPlanned = planned.length && Math.random() < 0.18;
          const f = isPlanned ? pick(planned) : (Math.random() < 0.75 ? own[Math.floor(Math.random() ** 2 * own.length)] : pick(unplanned));
          const attend = rand(1, hour >= 22 || hour < 6 ? 18 : 9) * 60000;          // de noche se tarda más en llegar
          const repair = (isPlanned ? rand(20, 90) : rand(4, 14) + (Math.random() < 0.15 ? rand(25, 110) : 0)) * 60000;
          const close = rand(0.5, 4) * 60000;
          rows.push([d.machine_id, f.failure_id, t, t + attend, t + attend + repair, t + attend + repair + close]);
          t += attend + repair + close + rand(2, 26) * 3600000 / d.weight;           // las líneas paran más que los servicios
        }
      }
      for (let i = 0; i < rows.length; i += 500) {
        const part = rows.slice(i, i + 500);
        const iso = (k) => part.map(r => new Date(r[k]).toISOString());
        await pool.query(
          `INSERT INTO mes_alerts (machine_id, failure_id, status, start_date, response_time, repair_time, end_date)
           SELECT m, f, 'completed', s, a, r, e FROM unnest($1::int[], $2::int[], $3::timestamptz[], $4::timestamptz[], $5::timestamptz[], $6::timestamptz[]) AS t(m, f, s, a, r, e)`,
          [part.map(r => r[0]), part.map(r => r[1]), iso(2), iso(3), iso(4), iso(5)]);
      }
      console.log(`Paros: +${rows.length} en ${ALERT_DAYS} días`);
    }
  }
  await pool.end();
}

main().catch(async (e) => { console.error(e.message); await pool.end().catch(() => {}); process.exit(1); });
