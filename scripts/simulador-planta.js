#!/usr/bin/env node
/**
 * Simulador de planta: manda lecturas periódicas como si fueran equipos reales.
 *
 * Usa POST /api/sensorsData (lo mismo que un ESP32): { token, items: [{ sensor_var, value }] }.
 * Sin dependencias: Node 18+ (fetch incluido). Corre en PC, servidor o Android (Termux).
 *
 * Configuración (en este orden):
 *   1. scripts/simulador.local.json (no se sube a git):
 *        { "url": "https://…/api", "interval": 10,
 *          "devices": [ { "kind": "envasadora", "token": "…" }, { "kind": "servicios", "token": "…" } ] }
 *      Tipos (kind): envasadora, servicios, llenadora, caldera, chiller (cada uno con el token de su dispositivo).
 *   2. Variables: SIM_URL, SIM_INTERVAL (s), SIM_ENVASADORA_TOKEN, SIM_SERVICIOS_TOKEN
 *
 * Uso:  node scripts/simulador-planta.js          (Ctrl+C para detener)
 *       node scripts/simulador-planta.js --once   (una sola lectura, para probar)
 */
const fs = require('fs');
const path = require('path');

// ------------------------------------------------------------------ configuración
const DEFAULT_URL = 'https://iot-services-rd-ww45.onrender.com/api';
const localFile = path.join(__dirname, 'simulador.local.json');
const local = fs.existsSync(localFile) ? JSON.parse(fs.readFileSync(localFile, 'utf8')) : {};
const URL_API = (process.env.SIM_URL || local.url || DEFAULT_URL).replace(/\/+$/, '');
const INTERVAL_S = Math.max(2, Number(process.env.SIM_INTERVAL || local.interval || 10));
const ONCE = process.argv.includes('--once');
/** SIM_ONLY=llenadora,caldera → solo esos tipos (p. ej. cuando otro equipo ya manda los demás). */
const ONLY = (process.env.SIM_ONLY || '').split(',').map(x => x.trim()).filter(Boolean);
const devices = (local.devices || [
  { kind: 'envasadora', token: process.env.SIM_ENVASADORA_TOKEN },
  { kind: 'servicios', token: process.env.SIM_SERVICIOS_TOKEN },
]).filter(d => d.token).filter(d => !ONLY.length || ONLY.includes(d.kind));

if (require.main === module && !devices.length) {
  console.error('Falta el token: crea scripts/simulador.local.json o define SIM_ENVASADORA_TOKEN / SIM_SERVICIOS_TOKEN.');
  process.exit(1);
}

// ------------------------------------------------------------------ utilidades
const rand = (a, b) => a + Math.random() * (b - a);
const noise = (amp) => (Math.random() - 0.5) * 2 * amp;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
/** Se acerca a `target` poco a poco (inercia térmica, presión, etc.). */
const approach = (v, target, k) => v + (target - v) * k;
/** Hora del día con decimales (ciclos diarios). */
const dayHour = (now) => { const d = new Date(now); return d.getHours() + d.getMinutes() / 60; };

// ------------------------------------------------------------------ modelos
/**
 * Envasadora: trabaja por ciclos; cada ~20-40 min tiene un paro de 1-4 min (alarma).
 * Al arrancar sube la velocidad gradualmente; temperatura y vibración siguen al motor.
 */
function envasadora() {
  const s = { running: true, untilChange: rand(1200, 2400), speed: 0, temp: 145, vib: 1.2, alarm: 0 };
  return (dt, now = Date.now()) => {
    s.untilChange -= dt;
    if (s.untilChange <= 0) {
      s.running = !s.running;
      s.untilChange = s.running ? rand(1200, 2400) : rand(60, 240);
      s.alarm = s.running ? 0 : (Math.random() < 0.7 ? 1 : 0); // algunos paros son programados (sin alarma)
    }
    const targetSpeed = s.running ? 120 + 8 * Math.sin(now / 600000) : 0;
    s.speed = clamp(approach(s.speed, targetSpeed, s.running ? 0.35 : 0.6) + (s.running ? noise(2) : 0), 0, 140);
    s.temp = approach(s.temp, s.running ? 182 : 150, 0.08) + noise(0.6);
    const spike = s.running && Math.random() < 0.03 ? rand(2, 4) : 0; // golpe ocasional
    s.vib = s.running ? clamp(2.2 + noise(0.4) + spike, 0.3, 9) : clamp(approach(s.vib, 0.3, 0.5), 0.2, 9);
    const pzs = s.running ? Math.round((s.speed / 60) * dt * rand(0.96, 1)) : 0; // piezas en este intervalo
    const power = s.running ? 6.5 + s.speed * 0.025 + noise(0.25) : 0.4 + noise(0.05);
    return [
      ['motor', s.running ? 1 : 0], ['speed', round(s.speed, 1)], ['pzs', pzs], ['temp', round(s.temp, 1)],
      ['vib', round(s.vib, 2)], ['power', round(power, 2)], ['alarm', s.alarm],
    ];
  };
}

/**
 * Servicios: compresor con histéresis (arranca a 6.0 bar, para a 7.5 bar), tanque de agua
 * que se consume y una bomba que lo rellena (20 % ↔ 90 %), ambiente con ciclo diario.
 */
function servicios() {
  const s = { comp: 1, pres: 6.4, level: 62, pump: 0 };
  return (dt, now = Date.now()) => {
    s.pres += (s.comp ? 0.012 : -0.007) * dt + noise(0.02);
    if (s.pres >= 7.5) s.comp = 0;
    if (s.pres <= 6.0) s.comp = 1;
    const use = rand(0.03, 0.06) * dt; // consumo de agua (%/s)
    const fill = s.pump ? 0.12 * dt : 0;
    s.level = clamp(s.level - use + fill, 0, 100);
    if (s.level <= 20) s.pump = 1;
    if (s.level >= 90) s.pump = 0;
    const flow = s.pump ? 48 + noise(3) : 0;
    const hour = dayHour(now);
    const tamb = 24 + 5 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + noise(0.3);
    const hum = 55 - 8 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + noise(1);
    return [
      ['comp', s.comp], ['pres', round(s.pres, 2)], ['level', round(s.level, 1)], ['pump', s.pump],
      ['flow', round(flow, 1)], ['tamb', round(tamb, 1)], ['hum', round(hum, 1)],
    ];
  };
}

/**
 * Llenadora (línea 2): tanque de mezcla con agitador que se vacía al llenar y se repone con la bomba
 * dosificadora (25 % ↔ 85 %); válvula de llenado, banda y conteo de botellas. Paros cortos cada 15-35 min.
 */
function llenadora() {
  const s = { running: true, untilChange: rand(900, 2100), level: 68, temp: 38, dose: 0, conv: 0, alarm: 0 };
  return (dt, now = Date.now()) => {
    s.untilChange -= dt;
    if (s.untilChange <= 0) {
      s.running = !s.running;
      s.untilChange = s.running ? rand(900, 2100) : rand(60, 300);
      s.alarm = s.running ? 0 : (Math.random() < 0.6 ? 1 : 0);
    }
    const use = s.running ? rand(0.02, 0.04) * dt : 0;
    s.level = clamp(s.level - use + (s.dose ? 0.11 * dt : 0), 0, 100);
    if (s.level <= 25) s.dose = 1;
    if (s.level >= 85) s.dose = 0;
    const mixer = s.alarm ? 0 : 1; // el agitador solo se detiene en paro por alarma
    s.temp = approach(s.temp, mixer ? 42 + 2 * Math.sin(now / 900000) : 31, 0.06) + noise(0.25);
    s.conv = clamp(approach(s.conv, s.running ? 18 : 0, 0.4) + (s.running ? noise(0.4) : 0), 0, 25);
    const flow = s.running ? 32 + noise(1.5) : 0;
    const bottles = s.running ? Math.round((92 / 60) * dt * rand(0.95, 1)) : 0;
    return [
      ['mixer', mixer], ['mix_level', round(s.level, 1)], ['mix_temp', round(s.temp, 1)], ['dose', s.dose],
      ['valve', s.running ? 1 : 0], ['fill_flow', round(flow, 1)], ['conv', s.running ? 1 : 0], ['conv_speed', round(s.conv, 1)],
      ['bottles', bottles], ['alarm', s.alarm],
    ];
  };
}

/**
 * Caldera: quemador con histéresis de presión (enciende a 6.5 bar, apaga a 8.5 bar); el nivel de agua baja
 * al producir vapor y la bomba de alimentación lo repone (40 % ↔ 75 %). Chimenea y gas siguen al quemador.
 */
function caldera() {
  const s = { burner: 1, pres: 7.2, level: 62, feed: 0, stack: 170 };
  return (dt) => {
    s.pres = clamp(s.pres + (s.burner ? 0.009 : -0.006) * dt + noise(0.02), 0, 12);
    if (s.pres >= 8.5) s.burner = 0;
    if (s.pres <= 6.5) s.burner = 1;
    s.level = clamp(s.level - (s.burner ? rand(0.02, 0.035) : 0.006) * dt + (s.feed ? 0.1 * dt : 0), 0, 100);
    if (s.level <= 40) s.feed = 1;
    if (s.level >= 75) s.feed = 0;
    s.stack = approach(s.stack, s.burner ? 188 : 125, 0.05) + noise(0.8);
    return [
      ['burner', s.burner], ['steam_pres', round(s.pres, 2)], ['steam_temp', round(100 + s.pres * 9.6 + noise(0.5), 1)],
      ['water_level', round(s.level, 1)], ['feed_pump', s.feed], ['gas_flow', round(s.burner ? 42 + noise(2) : 0, 1)],
      ['stack_temp', round(s.stack, 1)],
    ];
  };
}

/**
 * Chiller: enfría el agua de proceso con histéresis (arranca a 9 °C, para a 6 °C); el retorno llega unos
 * grados arriba según la carga del día. Bomba de recirculación siempre en marcha y ventilador de torre.
 */
function chiller() {
  const s = { on: 1, supply: 7.5, fan: 0 };
  return (dt, now = Date.now()) => {
    const load = 1 + 0.35 * Math.sin(((dayHour(now) - 9) / 24) * 2 * Math.PI); // más carga por la tarde
    s.supply = clamp(s.supply + (s.on ? -0.008 : 0.005 * load) * dt + noise(0.03), 3, 18);
    if (s.supply >= 9) s.on = 1;
    if (s.supply <= 6) s.on = 0;
    s.fan = approach(s.fan, s.on ? 55 + 25 * (load - 0.65) : 0, 0.3);
    return [
      ['chiller', s.on], ['t_supply', round(s.supply, 1)], ['t_return', round(s.supply + 4 * load + noise(0.3), 1)],
      ['cw_pump', 1], ['cw_flow', round(180 + noise(4), 1)], ['fan', s.fan > 3 ? 1 : 0], ['fan_speed', round(clamp(s.fan, 0, 100), 0)],
    ];
  };
}

const MODELS = { envasadora, servicios, llenadora, caldera, chiller };

// ------------------------------------------------------------------ envío
module.exports = { MODELS };
if (require.main === module) main();

function main() {
async function send(dev, items) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000); // Render gratis puede tardar al "despertar"
  try {
    const res = await fetch(`${URL_API}/sensorsData`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: dev.token, items: items.map(([sensor_var, value]) => ({ sensor_var, value })) }),
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.errorsExistFlag) throw new Error(`${res.status} ${body.message || ''}`.trim());
    return true;
  } finally {
    clearTimeout(t);
  }
}

const state = devices.map(d => {
  if (!MODELS[d.kind]) { console.error(`Tipo desconocido: ${d.kind} (usa: ${Object.keys(MODELS).join(', ')})`); process.exit(1); }
  return { ...d, step: MODELS[d.kind](), fails: 0 };
});

let busy = false;
async function tick() {
  if (busy) return; // si el servidor tarda, no se enciman los envíos
  busy = true;
  const time = new Date().toLocaleTimeString('es-MX');
  for (const d of state) {
    const items = d.step(INTERVAL_S);
    try {
      await send(d, items);
      d.fails = 0;
      console.log(`${time}  ${d.kind.padEnd(10)}  ok   ${items.map(([k, v]) => `${k}=${v}`).join('  ')}`);
    } catch (e) {
      d.fails++;
      console.warn(`${time}  ${d.kind.padEnd(10)}  error (${d.fails}): ${e.name === 'AbortError' ? 'tiempo agotado' : e.message}`);
    }
  }
  busy = false;
}

console.log(`Simulador → ${URL_API}  ·  cada ${INTERVAL_S} s  ·  ${state.map(d => d.kind).join(', ')}`);
tick().then(() => {
  if (ONCE) return;
  setInterval(tick, INTERVAL_S * 1000);
});
process.on('SIGINT', () => { console.log('\nDetenido.'); process.exit(0); });
}
