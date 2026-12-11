require('dotenv').config();
const express = require('express');
const cors = require('cors');

const app = express();
const port = process.env.PORT || 3000;

/*app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'DELETE', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type']
}));

app.options('*', cors());
app.use(express.json());*/

app.use(cors({
    origin: ['http://localhost:8100', 'http://localhost:8101', 'https://mes-r495.onrender.com'],
    credentials: true
}));

app.use(cors());
// Imágenes de widgets: antes de express.json() global porque su POST usa un límite de 4 MB
app.use('/api', require('./services/iot/assets'));
app.use(express.json());
// Avisa por WebSocket los cambios de configuración (tableros, dispositivos, usuarios…) a los demás clientes
app.use('/api', require('./middleware/changeNotifier'));

app.use('/api', require('./services/iot/auth'));
app.use('/api', require('./services/iot/users'));
app.use('/api', require('./services/iot/org_admin')); // /admin/company | /admin/organizations (SuperAdmin)
app.use('/api', require('./services/iot/kpis')); // /kpis/summary (disponibilidad, MTBF, MTTR, MTTA por organización)
app.use('/api', require('./services/iot/usage')); // /admin/usage (consumo de datos, solo SuperAdmin)
app.use('/api', require('./services/iot/password_reset')); // /auth/forgot-password, /auth/reset-password
app.use('/api', require('./services/iot/email_templates')); // redacción de correos por compañía
app.use('/api', require('./services/iot/access_requests')); // /public/access-requests (sin sesión) | /admin/access-requests (plataforma)

app.use('/api', require('./services/iot/machines'));
app.use('/api', require('./services/iot/sensor_data'));
app.use('/api', require('./services/iot/sensors'));

app.use('/api', require('./services/iot/alerts'));
app.use('/api', require('./services/iot/events'));
app.use('/api', require('./services/iot/failtures'));
app.use('/api', require('./services/iot/notifications'));

app.use('/api', require('./services/iot/dashboard_data')); // POST /dashboards/data (batch, solo lectura)
app.use('/api', require('./services/iot/organization_dashboard_settings')); // GET/PUT /organizations/:id/dashboard-settings
app.use('/api', require('./services/iot/dashboard_layout')); // PUT /dashboards/layout (antes de /dashboards/:id)
app.use('/api', require('./services/iot/dashboard_group_settings')); // GET/PUT /dashboardsGroup/:id/settings
app.use('/api', require('./services/iot/dashboard_share')); // /dashboardsGroup/:id/share | /public/dashboards/:token (enlace de solo lectura)
app.use('/api', require('./services/iot/dashboard_transfer')); // POST /dashboardsGroup/:id/duplicate | /import
app.use('/api', require('./services/iot/dashboard_sections')); // /dashboards/sections (antes de /dashboards/:id)
app.use('/api', require('./services/iot/dashboard_migration')); // /dashboardsGroup/:id/migration | /migrate | /backups/:id/restore
app.use('/api', require('./services/iot/dashboards'));
app.use('/api', require('./services/iot/dashboardGroups'));

app.use('/api', require('./services/fusion/integrations'));
app.use('/api', require('./services/fusion/organizations'));
app.use('/api', require('./services/fusion/resources'));
app.use('/api', require('./services/fusion/work_centers'));
app.use('/api', require('./services/fusion/items'));
app.use('/api', require('./services/fusion/shifts'));
app.use('/api', require('./services/fusion/work_orders'));
app.use('/api', require('./services/fusion/companies.js'));

app.use('/api', require('./services/fusion/campaigns.js'));

app.use('/api', require('./services/fusion/work_execution'));
app.use('/api', require('./services/fusion/dispatch_orders') );
app.use('/api', require('./services/fusion/dispatch_backflush') );
app.use('/api', require('./services/fusion/codes.js') );

app.use('/api', require('./services/mqtt/mqtt_routes'));
app.use('/api', require('./services/iot/control')); // /control/command | /control/commands (widgets de control)

app.use('/api', require('./services/iot/history_report')); // /sensorsData/stats | /sensorsData/exportMulti (varios sensores)
app.use('/api', require('./services/iot/exportEndpoints'));

app.use('/api', require('./services/ai/router'));
app.use('/api', require('./services/ai/mcp')); // POST /mcp (conector MCP de solo lectura) | /mcp/tokens | /mcp/settings

const { initWebSocket } = require('./services/websocket/websocket');

app.get('/', (req, res) => {
    res.send('Condor MES IIoT Services ');
});

const server = app.listen(port, () => {
    console.log(`[NODE] Servidor inicializado`);
});

initWebSocket(server);

const { initMQTT } = require('./services/mqtt/mqtt_client');

initMQTT().then((mqttClient) => {
    if (mqttClient) {
        console.log('[MQTT] Servicio inicializado');
    } else {
        console.error('[MQTT] No se pudo inicializar');
    }
}).catch((err) => {
    console.error('[MQTT] Error:', err.message);
});

const { startMqttBroker } = require('./services/iot/mqtt_broker');
startMqttBroker().catch((err) => {
    console.error('[MQTT-BROKER] Error al iniciar:', err.message);
});
