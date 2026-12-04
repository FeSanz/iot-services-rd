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

    wss.on('connection', (ws) => {
        ws.on('message', (msg) => {
            try {
                const data = JSON.parse(msg);
                switch (data.typews) {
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
                console.error('Error 1', e);
            }
        });
        ws.on('close', () => {
            //console.log('Cliente WebSocket desconectado');
        });

        ws.on('error', (error) => {
            console.error('Error en WebSocket: ', error);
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
    notifySensorData,
    notifyNewWorkOrders,
    notifyWorkOrdersAdvance
};