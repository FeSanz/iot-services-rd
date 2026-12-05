/**
 * Avisa por WebSocket cuando una petición cambió configuración (2026-12-04).
 *
 * Se monta una sola vez (index.js, antes de las rutas). Al terminar bien un POST/PUT/PATCH/DELETE de las
 * áreas de abajo, manda `notifyChange(area, …)`: los demás clientes de la empresa que estén viendo eso
 * recargan y no trabajan sobre datos viejos. No cambia ninguna respuesta ni toca la base de datos.
 *
 * El frontend manda dos cabeceras opcionales:
 *   X-Client-Id     id de la pestaña (para no avisarle a quien hizo el cambio)
 *   X-Change-Company  empresa del usuario (el aviso solo va a clientes de esa empresa; no lleva datos)
 *   X-Change-Scope  en tableros, id del tablero abierto (para avisar solo a quien ve ese tablero)
 */
const { notifyChange } = require('../services/websocket/websocket');

// [área, ruta]. Solo configuración: nada de ingesta de datos, lecturas por POST, login ni Fusion.
const AREAS = [
    ['dashboards', /^\/(dashboards|dashboardsGroup|dashboardsDuplicate)(\/|$)/],
    ['dashboards', /^\/organizations\/\d+\/dashboard-settings$/],
    ['devices', /^\/(machines|sensors|updateMachineStatus)(\/|$)/],
    ['users', /^\/(users|roles)(\/|$)/],
    ['organizations', /^\/admin\/(company|organizations)(\/|$)/],
    ['failures', /^\/failures(\/|$)/],
];
// Lecturas o cambios personales que no deben recargar a nadie
const SKIP = [/^\/dashboards\/data$/, /^\/dashboards\/dateRange$/, /^\/sensors\/formula\//];

function changeNotifier(req, res, next) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const path = req.path;
    if (SKIP.some(r => r.test(path))) return next();
    const hit = AREAS.find(([, r]) => r.test(path));
    if (!hit) return next();
    res.on('finish', () => {
        if (res.statusCode >= 400) return;
        try {
            const scope = req.headers['x-change-scope'];
            notifyChange(hit[0], {
                company_id: req.headers['x-change-company'] ? String(req.headers['x-change-company']).slice(0, 20) : null,
                origin: req.headers['x-client-id'] ? String(req.headers['x-client-id']).slice(0, 64) : null,
                scope: scope ? String(scope).slice(0, 40) : null,
                action: req.method === 'POST' ? 'new' : req.method === 'DELETE' ? 'delete' : 'update',
            });
        } catch { /* un aviso fallido nunca rompe la petición */ }
    });
    next();
}

module.exports = changeNotifier;
