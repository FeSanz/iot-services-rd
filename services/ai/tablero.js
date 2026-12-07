/**
 * Tableros a partir de una descripcion (2026-12-07).
 *
 * El modelo NO crea nada. Devuelve un borrador en JSON, este modulo lo limpia
 * y el borrador vuelve al navegador; el tablero lo crea el usuario con los
 * endpoints de siempre (POST /dashboardsGroup + /import), con sus permisos.
 *
 * Donde vive cada guardrail:
 *   1. La organizacion se comprueba contra el alcance del token   -> router.js
 *   2. Al modelo solo le llegan NOMBRES de maquinas y sensores de esa
 *      organizacion. Ni lecturas, ni usuarios, ni otras organizaciones.
 *   3. Solo se aceptan los tipos de TIPOS_PERMITIDOS. Los de control (mandan
 *      ordenes a equipos), SCADA, mapa e imagen quedan fuera a proposito.
 *   4. Todo sensor o maquina que nombre el modelo tiene que estar en la lista
 *      que se le dio; si no, se quita.
 *   5. Cada parametro se valida contra el catalogo: clave conocida, valor del
 *      tipo esperado, textos sin < ni >. Lo demas se tira.
 *
 * El prompt no carga seguridad: lo que diga el usuario (o el nombre de un
 * sensor) solo puede cambiar un JSON que de todos modos pasa por 3, 4 y 5.
 */
const pool = require('../../database/pool');
const llm = require('./llm.client');

const TIPOS_PERMITIDOS = new Set([
    'metric', 'number', 'counter', 'sparkline', 'availability', 'kpi',
    'chart', 'heatgrid',
    'indicator', 'gauge', 'thermo', 'watertank', 'progressbar', 'onoff',
    'table', 'alerts',
    'banner', 'text', 'clock', 'separator',
]);

const MAX_TABLEROS = 5;
const MAX_WIDGETS = 60;
const MAX_SENSORES_PROMPT = 300;
const MAX_CATALOGO_BYTES = 60 * 1024;
const COLS = 12;

const HEX = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const acotar = (v, min, max) => Math.min(Math.max(v, min), max);
const entero = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);
/** Texto plano y corto: sin < > (ningun widget lo necesita) ni caracteres de control. */
const texto = (v, largo) => String(v ?? '').replace(/[<>]/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, largo);

/**
 * El catalogo lo manda el navegador (sale del registro de widgets, que es la
 * unica fuente). No se confia en el: se queda solo con los tipos permitidos y
 * con campos de forma conocida. Sirve para dos cosas: contarle al modelo que
 * existe y validar lo que conteste.
 */
function sanearCatalogo(crudo) {
    if (!Array.isArray(crudo)) return {};
    if (JSON.stringify(crudo).length > MAX_CATALOGO_BYTES) return {};
    const out = {};
    for (const t of crudo) {
        if (!t || typeof t.type !== 'string' || !TIPOS_PERMITIDOS.has(t.type)) continue;
        const campos = {};
        for (const f of Array.isArray(t.fields) ? t.fields.slice(0, 40) : []) {
            if (!f || typeof f.key !== 'string' || !ID.test(f.key) || f.key === 'widgetType' || f.key === 'layout') continue;
            const kind = String(f.kind);
            if (!['text', 'textarea', 'number', 'range', 'color', 'toggle', 'select', 'segment', 'swatches', 'icon', 'statuses'].includes(kind)) continue;
            const c = { kind, label: texto(f.label, 60) };
            if (Array.isArray(f.options)) {
                c.options = f.options.slice(0, 40).filter((o) => ['string', 'number'].includes(typeof o)).map((o) => (typeof o === 'string' ? o.slice(0, 40) : o));
            }
            if (Number.isFinite(f.min)) c.min = f.min;
            if (Number.isFinite(f.max)) c.max = f.max;
            campos[f.key] = c;
        }
        out[t.type] = {
            label: texto(t.label, 60),
            description: texto(t.description, 200),
            w: acotar(entero(t.w, 4), 2, COLS),
            h: acotar(entero(t.h, 4), 2, 16),
            sensors: ['one', 'many'].includes(t.sensors) ? t.sensors : 'none',
            machine: t.machine === true,
            ranges: Array.isArray(t.ranges) ? t.ranges.slice(0, 12).filter((r) => typeof r === 'string' && ID.test(r)) : [],
            presets: Array.isArray(t.presets) ? t.presets.slice(0, 16).filter((r) => typeof r === 'string' && ID.test(r)) : [],
            fields: campos,
        };
    }
    return out;
}

/** Temas que ofrece el navegador: solo ids con forma de id. */
function sanearTemas(crudo) {
    if (!Array.isArray(crudo)) return [];
    return crudo.slice(0, 30)
        .filter((t) => t && typeof t.id === 'string' && ID.test(t.id))
        .map((t) => ({ id: t.id, label: texto(t.label, 40) }));
}

/** Maquinas y sensores de UNA organizacion ya comprobada contra el alcance. Solo nombres. */
async function equiposDeLaOrganizacion(organizationId) {
    const { rows } = await pool.query(
        `SELECT m.machine_id, m.name AS machine_name, s.sensor_id, s.name AS sensor_name, s.var AS sensor_var
           FROM mes_machines m
           LEFT JOIN mes_sensors s ON s.machine_id = m.machine_id
          WHERE m.organization_id = $1
          ORDER BY m.name, s.name
          LIMIT $2`,
        [organizationId, MAX_SENSORES_PROMPT]
    );
    return rows;
}

function instrucciones(catalogo, temas, equipos) {
    const tipos = Object.entries(catalogo).map(([type, d]) => {
        const partes = [`- ${type} (${d.label}): ${d.description || ''} tamaño sugerido ${d.w}x${d.h}.`];
        partes.push(d.sensors === 'none' ? 'Sin sensores.' : d.sensors === 'one' ? 'UN sensor.' : 'Uno o varios sensores.');
        if (d.machine) partes.push('Lleva "machine".');
        if (d.ranges.length) partes.push(`range: ${d.ranges.join('|')}.`);
        if (d.presets.length) partes.push(`preset: ${d.presets.join('|')}.`);
        const campos = Object.entries(d.fields).map(([k, f]) => {
            if (f.options && f.options.length) return `${k}=${f.options.join('|')}`;
            if (f.kind === 'toggle') return `${k}=Y|N`;
            if (f.kind === 'color') return `${k}=#rrggbb`;
            if (f.kind === 'number' || f.kind === 'range') return `${k}=numero`;
            return `${k}=texto`;
        });
        if (campos.length) partes.push(`params: ${campos.join(', ')}.`);
        return partes.join(' ');
    }).join('\n');

    const lista = equipos.length
        ? equipos.map((e) => (e.sensor_id
            ? `sensor ${e.sensor_id} | maquina ${e.machine_id} "${texto(e.machine_name, 60)}" | "${texto(e.sensor_name, 60)}"${e.sensor_var ? ` (${texto(e.sensor_var, 30)})` : ''}`
            : `maquina ${e.machine_id} "${texto(e.machine_name, 60)}" | sin sensores`)).join('\n')
        : '(la organizacion no tiene equipos: usa solo widgets sin sensores)';

    return [
        'Diseñas tableros de monitoreo industrial. Contestas SOLO con un objeto JSON, sin texto antes ni despues y sin ```.',
        '',
        'Forma exacta:',
        '{"dashboards":[{"name":"","description":"","theme":"<id de tema>","tint":"#rrggbb o null",',
        ' "widgets":[{"type":"","name":"","w":3,"h":4,"sensors":[id],"machine":id,"range":"","preset":"","params":{}}]}]}',
        '',
        'Reglas:',
        `- Hasta ${MAX_TABLEROS} tableros y ${MAX_WIDGETS} widgets por tablero. Uno solo si no piden mas.`,
        '- La cuadricula tiene 12 columnas. Los widgets se acomodan en el orden en que los des, de izquierda a derecha, y bajan de renglon al llenarse: haz que los anchos de cada renglon sumen 12.',
        '- "w" va de 2 a 12 y "h" de 2 a 16 (cada unidad son unos 52 px). Prefiere widgets compactos.',
        '- Usa "separator" (w 12, h 2) para titular cada grupo y, si ayuda, un "banner" (w 12, h 2) al inicio.',
        '- "sensors" y "machine" solo con ids de la lista de equipos. No inventes ids. Si no hay un sensor adecuado, no pongas ese widget.',
        '- "name" es el titulo visible: corto y en el idioma del usuario.',
        '- "params" solo con las claves que se listan para ese tipo. Omite lo que no haga falta.',
        '- El texto visible de "separator" va en params.label, el de "banner" en params.title y params.subtitle, y el de "text" en params.text.',
        '- No uses tipos que no esten en la lista.',
        '',
        `Temas: ${temas.map((t) => `${t.id} (${t.label})`).join(', ') || 'app'}.`,
        '',
        'Tipos de widget:',
        tipos,
        '',
        'Equipos de la organizacion:',
        lista,
    ].join('\n');
}

/** El primer objeto JSON del texto (los modelos a veces lo envuelven en ``` o le ponen saludo). */
function extraerJson(contenido) {
    const s = String(contenido || '');
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

function sanearValor(campo, v) {
    switch (campo.kind) {
        case 'text': return typeof v === 'string' || typeof v === 'number' ? texto(v, 200) : undefined;
        case 'textarea': return typeof v === 'string' ? texto(v, 1000) : undefined;
        case 'number':
        case 'range': {
            const n = Number(v);
            if (v === null || v === '' || !Number.isFinite(n)) return undefined;
            return acotar(n, campo.min ?? -1e9, campo.max ?? 1e9);
        }
        case 'color': return typeof v === 'string' && HEX.test(v) ? v : undefined;
        case 'toggle': return v === 'Y' || v === true ? 'Y' : v === 'N' || v === false ? 'N' : undefined;
        case 'statuses': {
            if (!Array.isArray(v)) return undefined;
            const ok = v.filter((x) => (campo.options || []).includes(x));
            return ok.length ? [...new Set(ok)] : undefined;
        }
        default: // select, segment, swatches, icon
            return (campo.options || []).includes(v) ? v : undefined;
    }
}

/**
 * Lo que contesto el modelo -> borrador limpio. Nada de lo que sale de aqui
 * viene sin pasar por una lista blanca.
 * @returns {{dashboards: object[], dropped: number}}
 */
function sanearBorrador(crudo, { catalogo, temas, equipos }) {
    const sensores = new Map();   // sensor_id -> machine_id
    const maquinas = new Set();
    for (const e of equipos) {
        maquinas.add(Number(e.machine_id));
        if (e.sensor_id) sensores.set(Number(e.sensor_id), Number(e.machine_id));
    }
    const idsTema = new Set(temas.map((t) => t.id));
    let dropped = 0;

    const lista = Array.isArray(crudo?.dashboards) ? crudo.dashboards : (Array.isArray(crudo?.widgets) ? [crudo] : []);
    const dashboards = [];
    for (const d of lista.slice(0, MAX_TABLEROS)) {
        if (!d || typeof d !== 'object') continue;
        const widgets = [];
        for (const w of Array.isArray(d.widgets) ? d.widgets : []) {
            if (widgets.length >= MAX_WIDGETS) { dropped++; continue; }
            const def = w && typeof w === 'object' ? catalogo[w.type] : null;
            if (!def) { dropped++; continue; }

            let ids = [];
            if (def.sensors !== 'none') {
                ids = [...new Set((Array.isArray(w.sensors) ? w.sensors : []).map(Number))].filter((id) => sensores.has(id));
                ids = ids.slice(0, def.sensors === 'one' ? 1 : 8);
                // Un widget de datos sin sensor valido no dibuja nada: fuera.
                if (!ids.length) { dropped++; continue; }
            }
            let machine = null;
            if (def.machine) {
                machine = maquinas.has(Number(w.machine)) ? Number(w.machine) : null;
                if (machine === null) { dropped++; continue; }
            }

            const params = {};
            if (w.params && typeof w.params === 'object' && !Array.isArray(w.params)) {
                for (const [k, v] of Object.entries(w.params)) {
                    const campo = def.fields[k];
                    if (!campo) continue;
                    const limpio = sanearValor(campo, v);
                    // Un enlace solo puede ser http(s): nada de javascript: ni data:.
                    if (/link|url|href/i.test(k) && !/^https?:\/\//i.test(String(limpio ?? ''))) continue;
                    if (limpio !== undefined) params[k] = limpio;
                }
            }
            const ancho = def.w === COLS && ['banner', 'separator'].includes(w.type) ? COLS : acotar(entero(w.w, def.w), 2, COLS);
            widgets.push({
                type: w.type,
                name: texto(w.name, 80) || def.label,
                w: ancho,
                h: acotar(entero(w.h, def.h), 2, 16),
                sensors: ids,
                machine,
                range: def.ranges.includes(w.range) ? w.range : null,
                preset: def.presets.includes(w.preset) ? w.preset : null,
                params,
            });
        }
        if (!widgets.length) continue;
        dashboards.push({
            name: texto(d.name, 80) || 'Tablero',
            description: texto(d.description, 150),
            theme: idsTema.has(d.theme) ? d.theme : null,
            tint: typeof d.tint === 'string' && HEX.test(d.tint) ? d.tint.slice(0, 7) : null,
            widgets,
        });
    }
    return { dashboards, dropped };
}

/**
 * Pide el borrador al modelo y lo devuelve ya limpio.
 * @param {object} p.credencial  la de la compañia, de obtenerCredencialActiva
 * @param {number} p.organizationId  YA comprobada contra el alcance
 */
async function proponerTableros({ credencial, organizationId, peticion, catalogo: catalogoCrudo, temas: temasCrudos }) {
    const catalogo = sanearCatalogo(catalogoCrudo);
    if (!Object.keys(catalogo).length) {
        throw Object.assign(new Error('Falta el catalogo de widgets'), { status: 400 });
    }
    const temas = sanearTemas(temasCrudos);
    const equipos = await equiposDeLaOrganizacion(organizationId);

    const r = await llm.chat({
        baseUrl: credencial.baseUrl,
        apiKey: credencial.apiKey,
        model: credencial.model,
        messages: [
            { role: 'system', content: instrucciones(catalogo, temas, equipos) },
            { role: 'user', content: peticion },
        ],
        maxTokens: Number(process.env.AI_TABLERO_MAX_TOKENS || 6000),
    });
    const tokens = { prompt: r.usage?.prompt_tokens || 0, completion: r.usage?.completion_tokens || 0 };

    const crudo = extraerJson(r.message.content);
    if (!crudo) {
        throw Object.assign(new Error('El modelo no devolvio un JSON de tablero'), {
            status: 502, publico: 'No se pudo generar el tablero. Intenta con otra descripcion.', codigo: 'TABLERO_RARO',
        });
    }
    const { dashboards, dropped } = sanearBorrador(crudo, { catalogo, temas, equipos });
    if (!dashboards.length) {
        throw Object.assign(new Error('El borrador quedo vacio tras validarlo'), {
            status: 422, publico: 'No salio ningun widget valido. Describe que equipos o sensores quieres ver.', codigo: 'TABLERO_VACIO',
        });
    }
    return { dashboards, dropped, tokens };
}

module.exports = { proponerTableros, sanearCatalogo, sanearTemas, sanearBorrador, extraerJson, TIPOS_PERMITIDOS };
