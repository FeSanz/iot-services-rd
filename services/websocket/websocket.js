const { WebSocketServer } = require('ws');
let wss = null;
// Límite de sensores por socket para 'sensor-subscribe' (evita abuso de memoria).
const MAX_SENSORS_PER_SOCKET = 1000;

// Un solo 'upgrade' para el servidor HTTP (2026-12-04): /mqtt va al broker MQTT (MQTT sobre WebSocket,
// para dispositivos donde solo hay HTTP/HTTPS, como Render); cualquier otra ruta, a este WebSocket de
// sensores/alertas, igual que antes (antes aceptaba cualquier ruta y así sigue).
function initWebSocket(server) {
    wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
        let path = '/';
        try { path = new URL(req.url || '/', 'http://localhost').pathname; } catch { }
        if (path === '/mqtt') {
            // require diferido: mqtt_broker → sensor_data_handler → este módulo (evita el ciclo al cargar)
            return require('../iot/mqtt_broker').handleWsUpgrade(req, socket, head);
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });

    // Latido (2026-12-04): cada 30 s se manda un ping; el socket que no contesta dos veces seguidas se cierra.
    // Así no quedan conexiones muertas y los proxys (Render) no cortan las que están en silencio.
    const heartbeat = setInterval(() => {
        wss.clients.forEach((ws) => {
            if (ws.isAlive === false) return ws.terminate();
            ws.isAlive = false;
            try { ws.ping(); } catch { }
        });
    }, 30000);
    wss.on('close', () => clearInterval(heartbeat));

    wss.on('connection', (ws) => {
        ws.isAlive = true;
        ws.on('pong', () => { ws.isAlive = true; });
        ws.on('message', (msg) => {
            ws.isAlive = true;
            try {
                const data = JSON.parse(msg);
                switch (data.typews) {
                    // Latido desde el navegador (no puede ver los ping del protocolo): contesta para que sepa que sigue vivo
                    case 'ping':
                        if (ws.readyState === 1) ws.send('{"typews":"pong"}');
                        break;
                    // Cambios de configuración (tableros, dispositivos, usuarios…): ver notifyChange
                    case 'changes':
                        ws.changesCompany = data.company_id != null ? String(data.company_id) : null;
                        ws.changesClient = data.client_id ? String(data.client_id).slice(0, 64) : null;
                        ws.wsChanges = true;
                        break;
                    case 'sensor':
                        if (data.sensor_id) {
                            ws.suscribedSensorId = data.sensor_id;
                        }
                        break;
                    // Multi-sensor (aditivo): un solo socket puede seguir varios sensores.
                    // No interfiere con 'sensor' (uno por socket), que sigue igual.
                    case 'sensor-subscribe':
                        if (Array.isArray(data.sensors)) {
                            if (!ws.suscribedSensorIds) ws.suscribedSensorIds = new Set();
                            for (const id of data.sensors) {
                                if (ws.suscribedSensorIds.size >= MAX_SENSORS_PER_SOCKET) break;
                                if (id !== null && id !== undefined && id !== '') ws.suscribedSensorIds.add(String(id));
                            }
                        }
                        break;
                    case 'sensor-unsubscribe':
                        if (Array.isArray(data.sensors) && ws.suscribedSensorIds) {
                            for (const id of data.sensors) ws.suscribedSensorIds.delete(String(id));
                        }
                        break;
                    case 'alerts':
                        if (data.organization_id) {
                            ws.suscribedOrganization = data.organization_id;
                            ws.wsType = 'alerts';
                        }
                        break;
                    case 'events':
                        if (data.organization_id) {
                            ws.suscribedOrganization = data.organization_id;
                            ws.wsType = 'events';
                        }
                        break;
                    case 'workorders-new':
                        if (data.organization_id) {
                            ws.subscribedOrganizationId = data.organization_id;
                            ws.wsType = 'workorders-new';
                        }
                        break;
                    case 'workorders-advance':
                        if (data.organization_id) {
                            ws.subscribedOrganizationId = data.organization_id;
                            ws.wsType = 'workorders-advance';
                        }
                        break;
                }
            } catch (e) {
                // mensaje que no es JSON: se ignora
            }
        });
        ws.on('close', () => {
            //console.log('Cliente WebSocket desconectado');
        });

        ws.on('error', (error) => {
            // ECONNRESET y similares son cortes normales del cliente: no ensucian la consola
            if (!['ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(error && error.code)) console.error('[WS] Error:', error && error.message);
        });
    });
}

function notifySensorData(sensor_id, payload) {
    if (!wss) {
        console.warn('WebSocket server de sensores no inicializado');
        return;
    }
    const message = JSON.stringify(payload);
    const key = String(sensor_id);
    wss.clients.forEach((client) => {
        if (client.readyState != 1) return;
        if (client.suscribedSensorId == sensor_id || (client.suscribedSensorIds && client.suscribedSensorIds.has(key))) {
            client.send(message);
        }
    });
}
function notifyAlert(organization_id, payload, action) {
    if (!wss) {
        console.warn('WebSocket server de alertas no inicializado');
        return;
    }
    wss.clients.forEach((client) => {
        if (
            client.readyState === 1 &&
            client.suscribedOrganization == organization_id &&
            client.wsType === 'alerts'
        ) {
            client.send(JSON.stringify({ action, ...payload }));
        }
    });
}

function notifyEvent(organization_id, payload, action) {
    if (!wss) {
        console.warn('WebSocket server de eventos no inicializado');
        return;
    }
    wss.clients.forEach((client) => {
        if (
            client.readyState === 1 &&
            client.suscribedOrganization == organization_id &&
            client.wsType === 'events'
        ) {
            client.send(JSON.stringify({ action, ...payload }));
        }
    });
}

/**
 * Aviso de «algo cambió» (2026-12-04) para que los demás clientes recarguen lo que están viendo.
 * No lleva datos, solo qué área y qué alcance: { typews: 'change', area, scope, action, origin }.
 *   area    'dashboards' | 'devices' | 'users' | 'failures' | 'organizations'
 *   scope   en tableros, el id del tablero (grupo) que el cliente tenía abierto (cabecera X-Change-Scope)
 *   origin  id del cliente que hizo el cambio (cabecera X-Client-Id): ese cliente lo ignora
 * Lo reciben los sockets suscritos con { typews: 'changes', company_id } de la misma empresa.
 * Lo llama middleware/changeNotifier.js al terminar bien un POST/PUT/PATCH/DELETE.
 */
function notifyChange(area, payload = {}) {
    if (!wss) return;
    const { company_id, origin, ...rest } = payload;
    const message = JSON.stringify({ typews: 'change', area, origin: origin || null, ...rest });
    wss.clients.forEach((client) => {
        if (client.readyState !== 1 || !client.wsChanges) return;
        if (origin && client.changesClient === origin) return;
        if (company_id != null && client.changesCompany !== null && client.changesCompany !== String(company_id)) return;
        client.send(message);
    });
}

function notifyNewWorkOrders(organizationId, payload) {
    if (!wss) {
        console.warn('WebSocket server de OT no inicializado');
        return;
    }
    wss.clients.forEach((client) => {
        if (client.readyState === 1 && client.subscribedOrganizationId == organizationId && client.wsType === 'workorders-new') {
            client.send(JSON.stringify(payload));
        }
    });
}

function notifyWorkOrdersAdvance(organizationId, payload) {
    if (!wss) {
        console.warn('WebSocket server de OT no inicializado');
        return;
    }
    wss.clients.forEach((client) => {
        if (client.readyState === 1 && client.subscribedOrganizationId == organizationId && client.wsType === 'workorders-advance') {
            client.send(JSON.stringify(payload));
        }
    });
}

module.exports = {
    initWebSocket,
    notifyAlert,
    notifyEvent,
    notifyChange,
    notifySensorData,
    notifyNewWorkOrders,
    notifyWorkOrdersAdvance
};