/**
 * Validación de estilos personalizados de dashboards/widgets (no se guarda CSS libre).
 * MISMA lista que el front: mes/src/app/widgets/widget-style.ts (STYLE_SPEC). Si cambias una, cambia la otra.
 *
 * Cada propiedad tiene un tipo:
 *   color  → #rgb, #rrggbb, #rrggbbaa, rgb()/rgba() con rangos válidos, 'transparent'
 *   number → entero dentro de [min, max]
 *   enum   → uno de los valores listados
 * Lo que no valida se descarta y se informa en `errors`.
 */
const STYLE_SPEC = {
    // widget (también valen como valores por defecto del tablero)
    bg: { type: 'color' },
    bg2: { type: 'color' },               // si existe → degradado bg → bg2
    bgAngle: { type: 'number', min: 0, max: 360 },
    textColor: { type: 'color' },
    mutedColor: { type: 'color' },
    headerBg: { type: 'color' },
    headerText: { type: 'color' },
    borderColor: { type: 'color' },
    borderWidth: { type: 'number', min: 0, max: 6 },
    radius: { type: 'number', min: 0, max: 32 },
    shadow: { type: 'enum', values: ['none', 'soft', 'strong'] },
    font: { type: 'enum', values: ['system', 'sans', 'serif', 'mono', 'condensed', 'rounded'] },
    titleSize: { type: 'number', min: 11, max: 28 },
    titleWeight: { type: 'enum', values: ['400', '500', '600', '700', '800'] },
    padding: { type: 'number', min: 0, max: 32 },
    // solo tablero
    pageBg: { type: 'color', scope: 'dashboard' },
    pageBg2: { type: 'color', scope: 'dashboard' },
    pageAngle: { type: 'number', min: 0, max: 360, scope: 'dashboard' },
    // fondo con manchas difuminadas (2026-12-03)
    pagePattern: { type: 'enum', values: ['none', 'blobs'], scope: 'dashboard' },
    pageAccent: { type: 'color', scope: 'dashboard' },
    pageAccent2: { type: 'color', scope: 'dashboard' },
};

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+|1\.0+)\s*)?\)$/i;

function isColor(v) {
    if (typeof v !== 'string') return false;
    const s = v.trim();
    if (s.toLowerCase() === 'transparent' || HEX.test(s)) return true;
    const m = RGB.exec(s);
    return !!m && [m[1], m[2], m[3]].every(n => Number(n) <= 255);
}

/** @returns {{ style: object, errors: string[] }} */
function sanitizeStyle(input, scope = 'widget') {
    const out = {};
    const errors = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { style: out, errors };
    for (const [key, raw] of Object.entries(input)) {
        const spec = STYLE_SPEC[key];
        if (!spec || (spec.scope === 'dashboard' && scope !== 'dashboard')) { errors.push(`${key}: propiedad no permitida`); continue; }
        if (raw === null || raw === undefined || raw === '') continue;
        if (spec.type === 'color') {
            if (isColor(raw)) out[key] = String(raw).trim(); else errors.push(`${key}: color no válido`);
        } else if (spec.type === 'number') {
            const n = Number(raw);
            if (Number.isFinite(n) && n >= spec.min && n <= spec.max) out[key] = Math.round(n);
            else errors.push(`${key}: debe estar entre ${spec.min} y ${spec.max}`);
        } else if (spec.type === 'enum') {
            if (spec.values.includes(String(raw))) out[key] = String(raw); else errors.push(`${key}: valor no válido`);
        }
    }
    return { style: out, errors };
}

module.exports = { STYLE_SPEC, sanitizeStyle, isColor };
