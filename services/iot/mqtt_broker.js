// services/iot/mqtt_broker.js
//
// Broker MQTT local (Aedes sobre TCP) para ingesta directa de datos de sensores.
// Reusa sensorDataHandler/sensorsDataHandler -- los mismos que usan
// POST /sensorData y POST /sensorsData -- para que el dato entre por HTTP o
// por MQTT de forma idéntica (misma inserción, mismo aviso por WebSocket).
//
// Distinto del cliente MQTT existente (services/mqtt/mqtt_client.js), que se
// CONECTA a un broker externo cargado desde mes_settings. Este archivo LEVANTA
// un broker propio para que los dispositivos se conecten directo a este proceso.

const net = require('net');
const { Aedes } = require('aedes');
const { WebSocketServer, createWebSocketStream } = require('ws');
const pool = require('../../database/pool');
const { sensorDataHandler, sensorsDataHandler } = require('../handlers/sensor_data_handler');

// Nota de nombre: no reusamos MQTT_PORT porque esa env/valor de mes_settings ya
// identifica el puerto del broker EXTERNO al que se conecta mqtt_client.js.
// Usamos una variable separada para el puerto de este broker local.
const PORT = parseInt(process.env.MQTT_BROKER_PORT) || 1883;
// En Render el 1883 no sale a internet y su sondeo de puertos (HTTP) llenaba el log de
// connectionError. Ahí NO se abre el puerto TCP: los equipos entran por /mqtt (WebSocket).
// MQTT_BROKER_HOST lo vuelve a abrir en esa interfaz (p. ej. 0.0.0.0).
const HOST = process.env.MQTT_BROKER_HOST || undefined;
const TCP_ENABLED = !!process.env.MQTT_BROKER_HOST || !process.env.RENDER;

// Errores de conexión repetidos (sondeos, clientes que no hablan MQTT): se registra el primero
// con su origen y después un resumen por minuto, para no tapar el resto del log.
const connErrors = new Map();
function logConnError(kind, client, err) {
    const conn = client && client.conn;
    const req = client && client.req;
    const via = req && req.url ? 'ws' : 'tcp';
    const from = (req && (req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress)) || conn?.remoteAddress || '?';
    const key = `${kind}|${via}|${err.message}`;
    const now = Date.now();
    const e = connErrors.get(key);
    if (!e) {
        connErrors.set(key, { n: 0, at: now });
        console.error(`[MQTT-BROKER] ${kind} cliente=${client?.id || 'desconocido'} via=${via} origen=${from}:`, err.message);
        return;
    }
    e.n++;
    if (now - e.at >= 60000) {
        console.error(`[MQTT-BROKER] ${kind} via=${via} repetido ${e.n} veces en el ultimo minuto (ultimo origen=${from}):`, err.message);
        e.n = 0; e.at = now;
    }
}

// ================================================================
// AUTENTICACIÓN DE DISPOSITIVO
// ----------------------------------------------------------------
// No es JWT. Igual que en sensor_data_handler.js, un dispositivo se
// identifica por el token plano de mes_machines.token, comparado
// directo en SQL (WHERE m.token = $1). Replicamos aquí el mismo
// lookup mínimo solo para aceptar/rechazar la conexión MQTT; el
// handler vuelve a validar el token al insertar (no se modifica),
// así que no hay bypass de seguridad, solo una validación duplicada.
// Ver nota al final del archivo sobre cómo desacoplar esto.
// ================================================================
async function verifyDeviceToken(token) {
    if (!token) return null;

    const result = await pool.query(
        'SELECT machine_id FROM mes_machines WHERE token = $1 LIMIT 1',
        [token]
    );

    // machine_id del dispositivo (o null si el token no existe)
    return result.rows.length > 0 ? result.rows[0].machine_id : null;
}

// Instancia del broker para que otros módulos publiquen (widgets de control). 2026-12-03.
let brokerInstance = null;
const getBroker = () => brokerInstance;

async function buildAedes() {
    const aedes = await Aedes.createBroker();

    // Convención: el token del dispositivo viaja en el username del CONNECT
    // (fallback a password si el firmware solo soporta ese campo).
    aedes.authenticate = async (client, username, password, callback) => {
        const token = username || (password ? password.toString() : null);

        try {
            const machineId = await verifyDeviceToken(token);

            if (machineId === null) {
                const error = new Error('Token de dispositivo inválido');
                error.returnCode = 4; // MQTT 3.1.1: Bad username or password
                return callback(error, false);
            }

            // Se guarda para no exigir que el dispositivo repita el token en
            // cada publish; sensorDataHandler/sensorsDataHandler igual lo
            // vuelven a validar contra mes_machines al insertar.
            client.deviceToken = token;
            client.machineId = machineId;
            callback(null, true);
        } catch (err) {
            console.error('[MQTT-BROKER] Error autenticando dispositivo:', err.message);
            const error = new Error('Error de autenticación');
            error.returnCode = 5; // Not authorized
            callback(error, false);
        }
    };

    // ============================================================
    // TOPICS (equivalentes a las rutas HTTP)
    // ------------------------------------------------------------
    // sensores/<sensor_var>/data   ->  valor único   (== POST /sensorData)
    // sensores/batch/<device_id>   ->  varios valores (== POST /sensorsData)
    //
    // El segmento tras "sensores/" en el topic individual es el
    // `sensor_var` (código de variable del sensor) que ya exige
    // sensorDataHandler, NO el sensor_id numérico de la BD.
    // ============================================================
    aedes.on('publish', async (packet, client) => {
        if (!client || packet.topic.startsWith('$SYS')) return;

        const parts = packet.topic.split('/');
        if (parts[0] !== 'sensores') return;

        let payload;
        try {
            payload = JSON.parse(packet.payload.toString());
        } catch (err) {
            console.error(`[MQTT-BROKER] Payload no es JSON válido en topic ${packet.topic}`);
            return;
        }

        try {
            if (parts[1] === 'batch') {
                // sensores/batch/<device_id>
                const result = await sensorsDataHandler({
                    token: client.deviceToken,
                    items: payload.items,
                    values: payload.values,   // lote compacto { var: valor }
                    ts: payload.ts
                });

                if (!result.success) {
                    console.error(`[MQTT-BROKER] Lote rechazado (cliente ${client.id}): ${result.message}`);
                }
            } else {
                // sensores/<sensor_var>/data
                const result = await sensorDataHandler({
                    token: client.deviceToken,
                    sensor_var: parts[1],
                    value: payload.value,
                    comment: payload.comment,
                    ts: payload.ts
                });

                if (!result.success) {
                    console.error(`[MQTT-BROKER] Dato rechazado (cliente ${client.id}): ${result.message}`);
                }
            }
            // notifySensorData ya se dispara DENTRO de sensorDataHandler/
            // sensorsDataHandler (igual que la ruta POST actual, que también
            // delega en el handler) -- no se vuelve a llamar aquí para no
            // duplicar el broadcast por WebSocket.
        } catch (err) {
            console.error(`[MQTT-BROKER] Error procesando publish en ${packet.topic}:`, err.message);
        }
    });

    // ============================================================
    // COMANDOS (widgets de control) — 2026-12-03
    // ------------------------------------------------------------
    // comandos/<machine_id>/<sensor_var>   payload {"value", "command_id", "sensor_id", "ts"}
    // Un dispositivo solo puede suscribirse a los comandos de SU máquina
    // (comandos/<su machine_id>/... o comandos/<su machine_id>/#).
    // Nadie publica en comandos/ salvo el servidor (los clientes MQTT no).
    // ============================================================
    aedes.authorizeSubscribe = (client, sub, callback) => {
        const parts = String(sub.topic || '').split('/');
        if (parts[0] === 'comandos' || parts[0] === '#' || parts[0] === '+') {
            const own = client && String(client.machineId) === parts[1];
            // Se niega solo esa suscripción (SUBACK 0x80) sin cerrar la conexión del dispositivo
            if (!own) return callback(null, null);
        }
        callback(null, sub);
    };
    aedes.authorizePublish = (client, packet, callback) => {
        if (client && String(packet.topic || '').startsWith('comandos/')) {
            return callback(new Error('Los comandos solo los publica el servidor'));
        }
        callback(null);
    };

    aedes.on('clientError', (client, err) => {
        logConnError('clientError', client, err);
    });

    aedes.on('connectionError', (client, err) => {
        logConnError('connectionError', client, err);
    });

    return aedes;
}

// ================================================================
// MQTT SOBRE WEBSOCKET (2026-12-04)
// ----------------------------------------------------------------
// En Render (y cualquier hosting que solo publica HTTP/HTTPS) el puerto TCP 1883 no es accesible desde
// fuera. El mismo broker atiende también en  ws(s)://<host>/mqtt  sobre el puerto HTTP de la app:
// mismo token, mismos topics y mismas reglas que por TCP. websocket.js manda aquí el 'upgrade' de /mqtt.
// MQTT_WS_ENABLED=false lo apaga.
// ================================================================
const WS_ENABLED = process.env.MQTT_WS_ENABLED !== 'false';
const WS_MAX_PAYLOAD = 256 * 1024;
let mqttWss = null;

function rejectUpgrade(socket, code, text) {
    try { socket.write(`HTTP/1.1 ${code} ${text}
Connection: close

`); } catch { }
    socket.destroy();
}

function handleWsUpgrade(req, socket, head) {
    if (!WS_ENABLED) return rejectUpgrade(socket, 404, 'Not Found');
    const aedes = brokerInstance;
    if (!aedes) return rejectUpgrade(socket, 503, 'Service Unavailable');
    if (!mqttWss) {
        mqttWss = new WebSocketServer({
            noServer: true,
            maxPayload: WS_MAX_PAYLOAD,
            // Subprotocolo estándar de MQTT sobre WebSocket ('mqtt'; 'mqttv3.1' en clientes viejos).
            handleProtocols: (protocols) => (protocols.has('mqtt') ? 'mqtt' : protocols.has('mqttv3.1') ? 'mqttv3.1' : false),
        });
    }
    mqttWss.handleUpgrade(req, socket, head, (ws) => {
        const stream = createWebSocketStream(ws);
        stream.on('error', (err) => console.error('[MQTT-WS] Error de conexión:', err.message));
        aedes.handle(stream, req);
    });
}

async function startMqttBroker() {
    const aedes = await buildAedes();
    brokerInstance = aedes;
    if (!TCP_ENABLED) {
        console.log(`[MQTT-BROKER] Broker Aedes sin puerto TCP (Render)${WS_ENABLED ? '; atiende en /mqtt (WebSocket)' : ''}`);
        return { aedes, server: null };
    }
    const server = net.createServer(aedes.handle);

    server.listen(PORT, HOST, () => {
        console.log(`[MQTT-BROKER] Broker Aedes escuchando en ${HOST ? HOST + ':' : 'puerto '}${PORT}${WS_ENABLED ? ' y en /mqtt (WebSocket)' : ''}`);
    });

    server.on('error', (err) => {
        console.error('[MQTT-BROKER] Error del servidor TCP:', err.message);
    });

    return { aedes, server };
}

module.exports = { startMqttBroker, getBroker, handleWsUpgrade };
