/**
 * Conector MCP de solo lectura (2026-12-10).
 *
 * Deja que una IA externa (Claude, ChatGPT, Cursor...) consulte MES con las
 * MISMAS herramientas del bot (services/ai/tools.js) y el MISMO aislamiento:
 * el alcance sale del token y de la base, nunca de lo que mande la IA.
 *
 * Tres llaves, y las tres se revisan en CADA llamada (no solo al conectar):
 *   1. La empresa tiene encendido el acceso por IA (mes_settings MCP_FLAG).
 *   2. El rol del usuario tiene el área 'ai' en 'view' o más.
 *   3. El token es suyo, no está revocado ni vencido, y el usuario sigue activo
 *      y dentro de esa empresa.
 * Además cada herramienta pide el área que ya le corresponde en la app
 * (producción → manufactura, paros → mantenimiento, sensores → histórico).
 *
 * Transporte: MCP "Streamable HTTP" sin sesión y con respuestas JSON (sin SSE):
 * POST /api/mcp con JSON-RPC 2.0. Solo herramientas; nada escribe en la base.
 *
 * Los tokens se guardan como SHA-256: el valor completo se muestra una sola vez.
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');
const { accessForUser, can } = require('../iot/permissions');
const { resolveScope, scopeDeCompania } = require('./scope');
const { TOOLS, ejecutarTool } = require('./tools');
const { tomarLugar, soltarLugar } = require('./cupo');
const { registrarTurno } = require('./audit');
const { redactar } = require('./credentials');

const PROTOCOLOS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVIDOR = { name: 'mes-iot', title: 'MES IoT (solo lectura)', version: '1.0.0' };
const INSTRUCCIONES =
    'Datos de planta de MES, solo lectura. Las fechas van en AAAA-MM-DD y los días se cortan en hora de México. ' +
    'Solo ves las plantas del usuario dueño del token. Contesta con lo que devuelvan las herramientas; si algo no está, dilo. ' +
    'Cada conexión tiene un cupo de consultas por día: cada resultado dice cuántas quedan y mi_consumo lo dice sin gastar. ' +
    'Ahorra: prefiere panorama_planta y rangos amplios a muchas llamadas pequeñas, no repitas consultas y avisa al usuario si quedan pocas.';

// Herramienta → áreas que la habilitan (basta una en 'view'). Lo que no está aquí
// no se expone: generar_reporte y programar_reporte quedan fuera (botón y escritura).
const AREAS_DE_HERRAMIENTA = {
    panorama_planta: ['manufacturing', 'maintenance'],
    listar_ordenes: ['manufacturing'],
    resumen_produccion: ['manufacturing'],
    detalle_orden: ['manufacturing'],
    cumplimiento_vs_plan: ['manufacturing'],
    comparar_periodos: ['manufacturing'],
    top_items: ['manufacturing'],
    turno_vigente: ['manufacturing', 'maintenance'],
    paros_de_maquina: ['maintenance', 'events'],
    oee: ['maintenance', 'manufacturing'],
    estado_sensores: ['history', 'devices'],
    historico_sensor: ['history', 'devices'],
    tendencia_sensor: ['history', 'devices'],
};

const MAX_TEXTO = 60000;            // caracteres por resultado: va a un contexto de IA
const LLAMADAS_POR_MINUTO = 60;     // por token
const TOKENS_ACTIVOS_MAX = 10;      // por usuario
const DIAS_VALIDOS = [30, 90, 365, 0]; // 0 = sin vencimiento
const CUPO_DIARIO = 200;            // consultas por conexión y día si la empresa no fija otro
const CUPO_MIN = 10, CUPO_MAX = 5000;
const HOY_MX = "(now() AT TIME ZONE 'America/Mexico_City')::date";
const HERRAMIENTA_CONSUMO = 'mi_consumo'; // propia del conector: no cuenta

const err = (status, message) => Object.assign(new Error(message), { status });
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// ---------------------------------------------------------------- interruptor por empresa

async function mcpEncendido(companyId) {
    const { rows } = await pool.query(
        `SELECT value FROM mes_settings WHERE company_id = $1 AND name = 'MCP_FLAG' AND enabled_flag = 'Y'`,
        [companyId]
    );
    return rows.length > 0 && String(rows[0].value).trim().toLowerCase() === 'true';
}

async function fijarMcp(companyId, encendido, userId) {
    // Igual que interruptor.js: la secuencia de mes_settings puede venir atrasada.
    await pool.query(
        `SELECT setval(pg_get_serial_sequence('mes_settings', 'setting_id'),
                GREATEST((SELECT COALESCE(max(setting_id), 1) FROM mes_settings), 1))`
    );
    await pool.query(
        `INSERT INTO mes_settings (company_id, name, value, description, type, status, enabled_flag, created_by, updated_by)
         SELECT $1, 'MCP_FLAG', 'false', 'Acceso por IA externa (MCP, solo lectura)', 'AI', 'Verificado', 'Y', $2, $2
          WHERE NOT EXISTS (SELECT 1 FROM mes_settings WHERE company_id = $1 AND name = 'MCP_FLAG')`,
        [companyId, String(userId)]
    );
    await pool.query(
        `UPDATE mes_settings SET value = $2, enabled_flag = 'Y', updated_by = $3, updated_date = now()
          WHERE company_id = $1 AND name = 'MCP_FLAG'`,
        [companyId, encendido ? 'true' : 'false', String(userId)]
    );
}

// ---------------------------------------------------------------- cupo diario

/** Límite de la empresa (mes_settings MCP_DAILY_LIMIT) o el de fábrica. */
async function cupoEmpresa(companyId) {
    const { rows } = await pool.query(
        `SELECT value FROM mes_settings WHERE company_id = $1 AND name = 'MCP_DAILY_LIMIT' AND enabled_flag = 'Y'`,
        [companyId]
    );
    const n = rows.length ? parseInt(rows[0].value, 10) : NaN;
    return Number.isInteger(n) && n >= CUPO_MIN && n <= CUPO_MAX ? n : CUPO_DIARIO;
}

async function fijarCupo(companyId, limite, userId) {
    await pool.query(
        `SELECT setval(pg_get_serial_sequence('mes_settings', 'setting_id'),
                GREATEST((SELECT COALESCE(max(setting_id), 1) FROM mes_settings), 1))`
    );
    await pool.query(
        `INSERT INTO mes_settings (company_id, name, value, description, type, status, enabled_flag, created_by, updated_by)
         SELECT $1, 'MCP_DAILY_LIMIT', $2, 'Consultas por día de cada conexión de IA (MCP)', 'AI', 'Verificado', 'Y', $3, $3
          WHERE NOT EXISTS (SELECT 1 FROM mes_settings WHERE company_id = $1 AND name = 'MCP_DAILY_LIMIT')`,
        [companyId, String(limite), String(userId)]
    );
    await pool.query(
        `UPDATE mes_settings SET value = $2, enabled_flag = 'Y', updated_by = $3, updated_date = now()
          WHERE company_id = $1 AND name = 'MCP_DAILY_LIMIT'`,
        [companyId, String(limite), String(userId)]
    );
}

/**
 * Gasta una consulta del día si queda cupo (atómico: dos llamadas a la vez no se
 * pasan del límite). Devuelve las usadas hoy, o null si ya no hay.
 */
async function gastarConsulta(tokenId, limite) {
    const { rows } = await pool.query(
        `UPDATE mes_mcp_tokens
            SET calls_count = CASE WHEN calls_day = ${HOY_MX} THEN calls_count + 1 ELSE 1 END,
                calls_day = ${HOY_MX}
          WHERE token_id = $1 AND (calls_day IS DISTINCT FROM ${HOY_MX} OR calls_count < $2)
          RETURNING calls_count`,
        [tokenId, limite]
    );
    return rows.length ? rows[0].calls_count : null;
}

const leyendaCupo = (usadas, limite) =>
    `Consultas de hoy: ${usadas} de ${limite} (quedan ${Math.max(0, limite - usadas)}; se renueva a las 00:00, hora de México).`;

// ---------------------------------------------------------------- permisos

/** Herramientas que el usuario puede usar según su matriz de permisos. */
function herramientasPermitidas(permissions) {
    return Object.keys(AREAS_DE_HERRAMIENTA).filter(nombre =>
        TOOLS[nombre] && AREAS_DE_HERRAMIENTA[nombre].some(area => can(permissions, area, 'view')));
}

/** Empresa sobre la que se opera: la única del usuario, o la pedida si está en su alcance. */
function empresaDe(scope, pedida) {
    if (pedida === undefined || pedida === null || pedida === '') {
        if (scope.companyIds.length === 1) return scope.companyIds[0];
        throw err(409, 'Perteneces a varias empresas: indica company_id');
    }
    const id = Number(pedida);
    if (!scope.companyIds.includes(id)) throw err(403, 'Empresa fuera de alcance');
    return id;
}

// ---------------------------------------------------------------- autenticación del conector

const ultimoUso = new Map();     // token_id → ms (para no escribir last_used_at en cada llamada)
const llamadas = new Map();      // token_id → [ms...]

async function autenticarMcp(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    if (!m) throw err(401, 'Falta el token del conector (Authorization: Bearer ...)');
    const { rows } = await pool.query(
        `SELECT t.token_id, t.user_id, t.company_id, t.expires_at, t.revoked_at, t.daily_limit, u.role,
                CASE WHEN t.calls_day = ${HOY_MX} THEN t.calls_count ELSE 0 END AS calls_today
           FROM mes_mcp_tokens t JOIN mes_users u ON u.user_id = t.user_id
          WHERE t.token_hash = $1`,
        [sha(m[1])]
    );
    const t = rows[0];
    if (!t || t.revoked_at || (t.expires_at && new Date(t.expires_at) < new Date())) {
        throw err(401, 'Token inválido, vencido o revocado');
    }
    if (!(await mcpEncendido(t.company_id))) throw err(403, 'El acceso por IA está apagado en tu empresa');

    const access = await accessForUser(t.user_id, t.role);
    if (!can(access.permissions, 'ai', 'view')) throw err(403, 'Tu rol no tiene acceso por IA');

    let scope;
    try {
        scope = scopeDeCompania(await resolveScope(t.user_id), t.company_id);
    } catch {
        throw err(403, 'Tu usuario ya no tiene acceso a esta empresa');
    }

    const ahora = Date.now();
    if (ahora - (ultimoUso.get(t.token_id) || 0) > 60000) {
        ultimoUso.set(t.token_id, ahora);
        pool.query('UPDATE mes_mcp_tokens SET last_used_at = now() WHERE token_id = $1', [t.token_id]).catch(() => { });
    }
    const limite = t.daily_limit || await cupoEmpresa(t.company_id);
    return { token: t, access, scope, limite, permitidas: herramientasPermitidas(access.permissions) };
}

function dentroDelLimite(tokenId) {
    const ahora = Date.now();
    const recientes = (llamadas.get(tokenId) || []).filter(x => ahora - x < 60000);
    if (recientes.length >= LLAMADAS_POR_MINUTO) { llamadas.set(tokenId, recientes); return false; }
    recientes.push(ahora);
    llamadas.set(tokenId, recientes);
    if (llamadas.size > 5000) llamadas.delete(llamadas.keys().next().value);
    return true;
}

// ---------------------------------------------------------------- JSON-RPC

const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const texto = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

function descripcionHerramienta(nombre) {
    const t = TOOLS[nombre];
    return {
        name: nombre,
        title: nombre.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()),
        description: t.descripcion,
        inputSchema: t.esquema || { type: 'object', properties: {} },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
}

const HERRAMIENTA_CONSUMO_DESC = {
    name: HERRAMIENTA_CONSUMO,
    title: 'Mi consumo',
    description: 'Cuántas consultas lleva hoy esta conexión y cuántas le quedan. No gasta cupo.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

async function llamarHerramienta(params, auth) {
    const nombre = params && params.name;
    if (nombre === HERRAMIENTA_CONSUMO) {
        const usadas = auth.token.calls_today;
        return { result: texto(JSON.stringify({ usadas_hoy: usadas, limite_diario: auth.limite, quedan: Math.max(0, auth.limite - usadas) })) };
    }
    if (!auth.permitidas.includes(nombre)) return { rpc: [-32602, `Herramienta desconocida o sin permiso: ${nombre}`] };
    if (!dentroDelLimite(auth.token.token_id)) return { result: texto('Demasiadas consultas seguidas; espera un minuto.', true) };
    const usadas = await gastarConsulta(auth.token.token_id, auth.limite);
    if (usadas === null) {
        return { result: texto(`Llegaste al límite de ${auth.limite} consultas de hoy de esta conexión. Se renueva a las 00:00 (hora de México); quien administra usuarios puede subirlo en MES → Conectar IA.`, true) };
    }

    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const companyId = auth.token.company_id;
    try { tomarLugar(companyId); } catch (e) { return { result: texto(e.message, true) }; }

    const inicio = Date.now();
    let salida;
    try {
        salida = await ejecutarTool(nombre, args, { scope: auth.scope });
    } finally {
        soltarLugar(companyId);
    }
    const ms = Date.now() - inicio;
    const fallo = salida && salida.error;

    registrarTurno({
        userId: auth.token.user_id, companyId,
        pregunta: `[MCP] ${nombre}`,
        respuesta: fallo ? String(salida.error) : 'ok',
        herramientas: [{ nombre, argumentos: args, origen: 'mcp', token_id: auth.token.token_id }],
        tokens: null, ms,
    });

    const cupo = { type: 'text', text: leyendaCupo(usadas, auth.limite) };
    if (fallo) { const r = texto(String(salida.error), true); r.content.push(cupo); return { result: r }; }
    let t = JSON.stringify(salida);
    if (t.length > MAX_TEXTO) t = t.slice(0, MAX_TEXTO) + '… [recortado: acota fechas o filtros]';
    const r = texto(t); r.content.push(cupo);
    return { result: r };
}

async function responder(m, auth) {
    const id = m.id;
    try {
        switch (m.method) {
            case 'initialize': {
                const pedida = m.params && m.params.protocolVersion;
                return rpcOk(id, {
                    protocolVersion: PROTOCOLOS.includes(pedida) ? pedida : PROTOCOLOS[0],
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: SERVIDOR,
                    instructions: INSTRUCCIONES,
                });
            }
            case 'ping':
                return rpcOk(id, {});
            case 'tools/list':
                return rpcOk(id, { tools: auth.permitidas.map(descripcionHerramienta).concat(HERRAMIENTA_CONSUMO_DESC) });
            case 'tools/call': {
                const r = await llamarHerramienta(m.params, auth);
                return r.rpc ? rpcError(id, r.rpc[0], r.rpc[1]) : rpcOk(id, r.result);
            }
            default:
                return rpcError(id, -32601, `Método no soportado: ${m.method}`);
        }
    } catch (e) {
        console.error('[MCP]', m.method, redactar(e.message));
        return rpcError(id, -32603, 'Error interno');
    }
}

router.post('/mcp', async (req, res) => {
    let auth;
    try {
        auth = await autenticarMcp(req);
    } catch (e) {
        const status = e.status || 500;
        if (status === 401) res.set('WWW-Authenticate', 'Bearer realm="mes", error="invalid_token"');
        if (status >= 500) console.error('[MCP] auth:', redactar(e.message));
        return res.status(status).json(rpcError(null, -32001, status >= 500 ? 'Error interno' : e.message));
    }

    const cuerpo = req.body;
    const lote = Array.isArray(cuerpo);
    const mensajes = lote ? cuerpo : [cuerpo];
    if (!mensajes.length || mensajes.some(x => !x || typeof x !== 'object' || x.jsonrpc !== '2.0')) {
        return res.status(400).json(rpcError(null, -32600, 'Petición JSON-RPC inválida'));
    }

    const respuestas = [];
    for (const m of mensajes) {
        // Notificaciones (sin id) y respuestas del cliente: se aceptan sin contestar
        if (m.id === undefined || m.id === null || !m.method) continue;
        respuestas.push(await responder(m, auth));
    }
    if (!respuestas.length) return res.status(202).end();
    res.json(lote ? respuestas : respuestas[0]);
});

// Sin SSE ni sesiones: GET y DELETE no aplican
const sinMetodo = (req, res) => res.status(405).set('Allow', 'POST').json(rpcError(null, -32000, 'Usa POST'));
router.get('/mcp', sinMetodo);
router.delete('/mcp', sinMetodo);

// ---------------------------------------------------------------- administración (sesión de la app)

async function contextoApp(req, companyIdPedida) {
    let scope;
    try { scope = await resolveScope(req.user.user_id); } catch { throw err(403, 'Sin acceso'); }
    const companyId = empresaDe(scope, companyIdPedida);
    const access = await accessForUser(req.user.user_id, req.user.role);
    return {
        scope, companyId, access,
        puedeUsar: can(access.permissions, 'ai', 'view'),
        puedeAdministrar: can(access.permissions, 'users', 'admin'),
    };
}

const fila = (r, cupo) => ({
    token_id: r.token_id, name: r.name, prefix: r.prefix, created_at: r.created_at, expires_at: r.expires_at,
    last_used_at: r.last_used_at, revoked_at: r.revoked_at, user_id: r.user_id, user_name: r.user_name,
    calls_today: r.calls_today === undefined ? 0 : r.calls_today,
    own_limit: r.daily_limit || null,
    daily_limit: r.daily_limit || cupo || CUPO_DIARIO,
});
// Inicio del día de hoy en México, como timestamptz (para mes_ai_audit.created_date)
const INICIO_HOY_MX = "(date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City')";

/** Consultas de hoy por conexión y herramienta, de la bitácora (mes_ai_audit). */
async function consumoPorHerramienta(companyId) {
    const { rows } = await pool.query(
        `SELECT (tools->0->>'token_id')::int AS token_id, substring(question FROM 7) AS tool, count(*)::int AS n
           FROM mes_ai_audit
          WHERE company_id = $1 AND question LIKE '[MCP] %' AND created_date >= ${INICIO_HOY_MX}
            AND tools->0->>'token_id' ~ '^[0-9]+$'
          GROUP BY 1, 2`,
        [companyId]
    );
    const m = new Map();
    for (const x of rows) {
        if (!m.has(x.token_id)) m.set(x.token_id, {});
        m.get(x.token_id)[x.tool] = x.n;
    }
    return m;
}
const conConsumo = (porTool) => (f) => ({ ...f, today_by_tool: porTool.get(f.token_id) || {} });

const COLS_FILA = `t.*, u.name AS user_name, CASE WHEN t.calls_day = ${HOY_MX} THEN t.calls_count ELSE 0 END AS calls_today`;

function responderError(res, e, donde) {
    const status = e.status || 500;
    if (status >= 500) console.error(`[MCP] ${donde}:`, redactar(e.message));
    res.status(status).json({ errorsExistFlag: true, message: status >= 500 ? 'Error en el servidor' : e.message });
}

// Estado del conector y tokens: los míos, y los de toda la empresa si administro usuarios
router.get('/mcp/tokens', authenticateToken, async (req, res) => {
    try {
        const c = await contextoApp(req, req.query.company_id);
        const enabled = await mcpEncendido(c.companyId);
        const cupo = await cupoEmpresa(c.companyId);
        const porTool = await consumoPorHerramienta(c.companyId);
        const mios = await pool.query(
            `SELECT ${COLS_FILA} FROM mes_mcp_tokens t JOIN mes_users u ON u.user_id = t.user_id
              WHERE t.user_id = $1 AND t.company_id = $2 AND t.revoked_at IS NULL ORDER BY t.created_at DESC`,
            [req.user.user_id, c.companyId]
        );
        let todos;
        if (c.puedeAdministrar) {
            const r = await pool.query(
                `SELECT ${COLS_FILA} FROM mes_mcp_tokens t JOIN mes_users u ON u.user_id = t.user_id
                  WHERE t.company_id = $1 AND t.revoked_at IS NULL ORDER BY t.created_at DESC LIMIT 500`,
                [c.companyId]
            );
            todos = r.rows.map(x => fila(x, cupo)).map(conConsumo(porTool));
        }
        res.json({
            errorsExistFlag: false, message: 'OK',
            company_id: c.companyId, enabled, canUse: c.puedeUsar, canManage: c.puedeAdministrar,
            daily_limit: cupo, limit_range: [CUPO_MIN, CUPO_MAX],
            tools: herramientasPermitidas(c.access.permissions),
            items: mios.rows.map(x => fila(x, cupo)).map(conConsumo(porTool)), all: todos,
        });
    } catch (e) { responderError(res, e, 'GET /mcp/tokens'); }
});

// Crear token (se muestra completo solo en esta respuesta)
router.post('/mcp/tokens', authenticateToken, async (req, res) => {
    try {
        const c = await contextoApp(req, req.body.company_id);
        if (!(await mcpEncendido(c.companyId))) throw err(403, 'El acceso por IA está apagado en tu empresa');
        if (!c.puedeUsar) throw err(403, 'Tu rol no tiene acceso por IA');

        const name = String(req.body.name || '').trim().slice(0, 80) || 'Mi IA';
        const dias = req.body.days === undefined ? 90 : Number(req.body.days);
        if (!DIAS_VALIDOS.includes(dias)) throw err(400, 'Vigencia no válida');

        const activos = await pool.query(
            `SELECT count(*)::int n FROM mes_mcp_tokens
              WHERE user_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
            [req.user.user_id]
        );
        if (activos.rows[0].n >= TOKENS_ACTIVOS_MAX) throw err(400, `Máximo ${TOKENS_ACTIVOS_MAX} conexiones activas; revoca alguna`);

        const token = 'mes_mcp_' + crypto.randomBytes(24).toString('base64url');
        const r = await pool.query(
            `INSERT INTO mes_mcp_tokens (user_id, company_id, name, token_hash, prefix, expires_at)
             VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int > 0 THEN now() + make_interval(days => $6::int) END)
             RETURNING *`,
            [req.user.user_id, c.companyId, name, sha(token), token.slice(0, 12), dias]
        );
        res.status(201).json({ errorsExistFlag: false, message: 'Conexión creada', token, item: fila(r.rows[0], await cupoEmpresa(c.companyId)) });
    } catch (e) { responderError(res, e, 'POST /mcp/tokens'); }
});

// Revocar: el dueño, o quien administra usuarios en esa empresa
router.delete('/mcp/tokens/:id', authenticateToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id)) throw err(400, 'Id no válido');
        const r = await pool.query('SELECT token_id, user_id, company_id FROM mes_mcp_tokens WHERE token_id = $1', [id]);
        const t = r.rows[0];
        if (!t) throw err(404, 'No existe');
        if (t.user_id !== req.user.user_id) {
            const c = await contextoApp(req, t.company_id).catch(() => null);
            if (!c || !c.puedeAdministrar) throw err(404, 'No existe');
        }
        await pool.query('UPDATE mes_mcp_tokens SET revoked_at = now() WHERE token_id = $1 AND revoked_at IS NULL', [id]);
        res.json({ errorsExistFlag: false, message: 'Conexión revocada' });
    } catch (e) { responderError(res, e, 'DELETE /mcp/tokens/:id'); }
});

// Actividad de una conexión (de la bitácora): el dueño o quien administra usuarios
router.get('/mcp/tokens/:id/activity', authenticateToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id)) throw err(400, 'Id no válido');
        const r = await pool.query('SELECT token_id, user_id, company_id FROM mes_mcp_tokens WHERE token_id = $1', [id]);
        const t = r.rows[0];
        if (!t) throw err(404, 'No existe');
        if (t.user_id !== req.user.user_id) {
            const c = await contextoApp(req, t.company_id).catch(() => null);
            if (!c || !c.puedeAdministrar) throw err(404, 'No existe');
        }
        const dias = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 90);
        const limite = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const a = await pool.query(
            `SELECT created_date AS at, substring(question FROM 7) AS tool, answer = 'ok' AS ok,
                    CASE WHEN answer = 'ok' THEN NULL ELSE left(answer, 200) END AS error,
                    elapsed_ms AS ms, tools->0->'argumentos' AS args
               FROM mes_ai_audit
              WHERE company_id = $1 AND question LIKE '[MCP] %' AND tools->0->>'token_id' = $2
                AND created_date >= now() - make_interval(days => $3::int)
              ORDER BY created_date DESC LIMIT $4`,
            [t.company_id, String(id), dias, limite]
        );
        res.json({ errorsExistFlag: false, message: 'OK', days: dias, items: a.rows });
    } catch (e) { responderError(res, e, 'GET /mcp/tokens/:id/activity'); }
});

const cupoValido = (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < CUPO_MIN || n > CUPO_MAX) throw err(400, `El límite va de ${CUPO_MIN} a ${CUPO_MAX} consultas por día`);
    return n;
};

// Límite propio de una conexión (quien administra usuarios). null = el de la empresa.
router.put('/mcp/tokens/:id', authenticateToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id)) throw err(400, 'Id no válido');
        const r = await pool.query('SELECT token_id, company_id FROM mes_mcp_tokens WHERE token_id = $1 AND revoked_at IS NULL', [id]);
        const t = r.rows[0];
        if (!t) throw err(404, 'No existe');
        const c = await contextoApp(req, t.company_id).catch(() => null);
        if (!c || !c.puedeAdministrar) throw err(403, 'Solo quien administra usuarios puede cambiar el límite');
        const v = req.body.daily_limit;
        const limite = v === null || v === '' || v === undefined ? null : cupoValido(v);
        await pool.query('UPDATE mes_mcp_tokens SET daily_limit = $2 WHERE token_id = $1', [id, limite]);
        res.json({ errorsExistFlag: false, message: limite ? `Límite: ${limite} por día` : 'Usa el límite de la empresa', daily_limit: limite });
    } catch (e) { responderError(res, e, 'PUT /mcp/tokens/:id'); }
});

// Encender o apagar el acceso por IA de la empresa, y su límite diario por conexión
router.put('/mcp/settings', authenticateToken, async (req, res) => {
    try {
        const c = await contextoApp(req, req.body.company_id);
        if (!c.puedeAdministrar) throw err(403, 'Solo quien administra usuarios puede cambiar esto');
        if (req.body.daily_limit !== undefined) {
            const n = cupoValido(req.body.daily_limit);
            await fijarCupo(c.companyId, n, req.user.user_id);
            if (req.body.enabled === undefined) return res.json({ errorsExistFlag: false, message: `Límite: ${n} consultas por día`, daily_limit: n });
        }
        await fijarMcp(c.companyId, !!req.body.enabled, req.user.user_id);
        res.json({ errorsExistFlag: false, message: req.body.enabled ? 'Acceso por IA encendido' : 'Acceso por IA apagado', enabled: !!req.body.enabled });
    } catch (e) { responderError(res, e, 'PUT /mcp/settings'); }
});

module.exports = router;
module.exports._test = { herramientasPermitidas, AREAS_DE_HERRAMIENTA, sha, gastarConsulta, leyendaCupo };
