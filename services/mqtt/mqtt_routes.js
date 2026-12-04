// services/iot/mqtt_routes.js
const express = require('express');
const router = express.Router();
const { publishMessage, getMQTTStatus } = require('../mqtt/mqtt_client');
const authenticateToken = require('../../middleware/authenticateToken');
const { requireRole } = require('../../middleware/roles');

// 2026-12-03: antes cualquiera (sin sesión) podía publicar en cualquier topic.
// Ahora: sesión de SuperAdmin. Con MQTT_PUBLISH_OPEN=true vuelve el comportamiento anterior (solo si alguna integración lo necesita).
const publishGuard = process.env.MQTT_PUBLISH_OPEN === 'true'
    ? [(req, res, next) => next()]
    : [authenticateToken, requireRole('SuperAdmin')];

// GET /api/mqtt/status
router.get('/mqtt/status', authenticateToken, (req, res) => {
    res.json({ success: true, mqtt: getMQTTStatus() });
});

// POST /api/mqtt/publish
router.post('/mqtt/publish', ...publishGuard, (req, res) => {
    const { topic, message } = req.body;
    if (!topic || !message) {
        return res.status(400).json({ success: false, message: 'Faltan topic y message' });
    }
    publishMessage(topic, typeof message === 'string' ? message : JSON.stringify(message));
    res.json({ success: true, message: `Publicado en ${topic}` });
});

module.exports = router;
