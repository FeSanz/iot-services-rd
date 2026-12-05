/**
 * Fórmulas de sensores (variables calculadas, 2026-12-04).
 *
 * Una fórmula transforma el valor que manda el equipo antes de guardarlo. Es texto (mes_sensors.formula) y solo se
 * aplica si mes_sensors.formula_enabled no es false.
 *
 * Variables:
 *   sensor_value | x | valor   valor recibido de este sensor
 *   prev | anterior            último valor guardado de este sensor (o el recibido si no hay)
 *   <variable>                 último valor de OTRO sensor del mismo dispositivo, por su `var` (p. ej. `temp`, `presion`);
 *                              si viene en el mismo envío se usa ese valor
 * Funciones: las de FUNCTIONS (abajo) + operadores + - * / ^ %, comparaciones, and/or/not y `cond ? a : b`.
 *
 * Seguridad: mathjs con las funciones peligrosas apagadas (import, evaluate, parse, createUnit…), largo máximo y
 * el resultado debe ser un número finito; si no, se guarda el valor original.
 */
const { create, all } = require('mathjs');

const math = create(all);
const MAX_LENGTH = 500;

/** Catálogo (también lo usa el editor del frontend: src/app/models/sensor-formula.ts). */
const FUNCTIONS = {
    // Escala y límites
    map: (x, inMin, inMax, outMin, outMax) => (inMax === inMin ? outMin : (x - inMin) * (outMax - outMin) / (inMax - inMin) + outMin),
    scale: (x, factor, offset = 0) => x * factor + offset,
    clamp: (x, lo, hi) => Math.min(Math.max(x, Math.min(lo, hi)), Math.max(lo, hi)),
    deadband: (x, prev, band) => (Math.abs(x - prev) < Math.abs(band) ? prev : x),
    // Lógica
    iff: (cond, a, b) => (cond ? a : b),
    between: (x, lo, hi) => (x >= lo && x <= hi ? 1 : 0),
    // Redondeo
    rnd: (x, decimals = 0) => { const f = Math.pow(10, Math.max(0, Math.min(10, Math.trunc(decimals)))); return Math.round(x * f) / f; },
    // Conversión de unidades
    c2f: (c) => c * 9 / 5 + 32,
    f2c: (f) => (f - 32) * 5 / 9,
    c2k: (c) => c + 273.15,
    k2c: (k) => k - 273.15,
    psi2bar: (p) => p * 0.0689476,
    bar2psi: (b) => b / 0.0689476,
    kpa2psi: (k) => k * 0.145038,
    psi2kpa: (p) => p / 0.145038,
    in2mm: (i) => i * 25.4,
    mm2in: (m) => m / 25.4,
    gal2l: (g) => g * 3.78541,
    l2gal: (l) => l / 3.78541,
    lb2kg: (l) => l * 0.453592,
    kg2lb: (k) => k / 0.453592,
    hp2kw: (h) => h * 0.7457,
    kw2hp: (k) => k / 0.7457,
    // Señales
    ma2pct: (ma) => (ma - 4) / 16 * 100,              // lazo 4–20 mA → 0–100 %
    ma2range: (ma, lo, hi) => lo + (ma - 4) / 16 * (hi - lo), // lazo 4–20 mA → rango de ingeniería
    v2range: (v, vMax, lo, hi) => (vMax ? lo + v / vMax * (hi - lo) : lo), // 0–vMax V → rango
    // Bits (entradas digitales empaquetadas)
    bit: (x, n) => (Math.trunc(x) >> Math.trunc(n)) & 1,
};

math.import(FUNCTIONS, { override: true });
const parse = math.parse; // referencia propia: abajo se apaga para las fórmulas
// Lo que permitiría salirse de una expresión numérica
const blocked = (name) => () => { throw new Error(`Función no permitida: ${name}`); };
math.import({
    import: blocked('import'), createUnit: blocked('createUnit'), evaluate: blocked('evaluate'), parse: blocked('parse'),
    simplify: blocked('simplify'), derivative: blocked('derivative'), compile: blocked('compile'), resolve: blocked('resolve'),
    parser: blocked('parser'), reviver: blocked('reviver'),
}, { override: true });

const VALUE_ALIASES = ['sensor_value', 'x', 'valor'];
const PREV_ALIASES = ['prev', 'anterior'];
const CONSTANTS = new Set(['pi', 'e', 'true', 'false', 'PI', 'E', 'Infinity', 'NaN', 'null', 'tau', 'phi']);

const cache = new Map(); // texto → { code, symbols } | { error }
function compile(formula) {
    const text = String(formula ?? '').trim();
    if (!text) return null;
    if (cache.has(text)) return cache.get(text);
    let entry;
    try {
        if (text.length > MAX_LENGTH) throw new Error(`Fórmula muy larga (máx. ${MAX_LENGTH} caracteres)`);
        // El editor viejo guardaba map(X, …): X es el valor del sensor
        const src = text.replace(/\bX\b/g, 'sensor_value');
        const node = parse(src);
        const symbols = new Set();
        node.traverse((n, path, parent) => {
            if (n.type === 'AssignmentNode' || n.type === 'FunctionAssignmentNode' || n.type === 'BlockNode') throw new Error('Solo se permite una expresión (sin asignaciones)');
            if (n.type === 'SymbolNode' && !(parent && parent.type === 'FunctionNode' && path === 'fn')) symbols.add(n.name);
            if (n.type === 'FunctionNode' && n.fn && n.fn.name && typeof math[n.fn.name] !== 'function') throw new Error(`Función desconocida: ${n.fn.name}`);
        });
        entry = { code: node.compile(), symbols: [...symbols] };
    } catch (e) {
        entry = { error: cleanError(e) };
    }
    if (cache.size > 2000) cache.clear();
    cache.set(text, entry);
    return entry;
}

function cleanError(e) {
    const m = String((e && e.message) || e);
    if (/Undefined symbol (\S+)/.test(m)) return `Variable desconocida: ${RegExp.$1}`;
    if (/Undefined function (\S+)/.test(m)) return `Función desconocida: ${RegExp.$1}`;
    if (/Unexpected end of expression|Parenthesis \) expected|Value expected|Unexpected operator|Unexpected part/.test(m)) return 'Fórmula incompleta o mal escrita';
    if (/Too (few|many) arguments/.test(m)) return 'Número de argumentos incorrecto';
    return m.replace(/\s*\(char \d+\)/, '');
}

/** Variables de otros sensores que usa la fórmula (para saber si hay que consultar sus últimos valores). */
function externalVars(formula) {
    const c = compile(formula);
    if (!c || c.error) return [];
    return c.symbols.filter(s => !VALUE_ALIASES.includes(s) && !PREV_ALIASES.includes(s) && !CONSTANTS.has(s) && typeof math[s] === 'undefined');
}

/**
 * Evalúa la fórmula.
 * @param {string} formula
 * @param {number} value  valor recibido
 * @param {{ prev?: number, vars?: Record<string, number> }} [ctx]
 * @returns {{ ok: true, value: number } | { ok: false, error: string }}
 */
function evaluateFormula(formula, value, ctx = {}) {
    const c = compile(formula);
    if (!c) return { ok: true, value };
    if (c.error) return { ok: false, error: c.error };
    const v = Number(value);
    if (!Number.isFinite(v)) return { ok: false, error: 'El valor recibido no es un número' };
    const prev = Number.isFinite(Number(ctx.prev)) && ctx.prev !== null && ctx.prev !== undefined && ctx.prev !== '' ? Number(ctx.prev) : v;
    const scope = {};
    for (const [k, val] of Object.entries(ctx.vars || {})) { const n = Number(val); if (Number.isFinite(n)) scope[k] = n; }
    for (const a of VALUE_ALIASES) scope[a] = v;
    for (const a of PREV_ALIASES) scope[a] = prev;
    try {
        let out = c.code.evaluate(scope);
        if (typeof out === 'boolean') out = out ? 1 : 0;
        if (out && typeof out.toNumber === 'function') out = out.toNumber();
        if (typeof out !== 'number' || !Number.isFinite(out)) return { ok: false, error: 'El resultado no es un número' };
        return { ok: true, value: out };
    } catch (e) {
        return { ok: false, error: cleanError(e) };
    }
}

/** Valida sin evaluar con datos reales (para guardar). */
function validateFormula(formula) {
    const c = compile(formula);
    if (!c) return { ok: true };
    return c.error ? { ok: false, error: c.error } : { ok: true, vars: externalVars(formula) };
}

module.exports = { evaluateFormula, validateFormula, externalVars, FUNCTIONS, MAX_LENGTH };
