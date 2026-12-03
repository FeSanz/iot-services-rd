/**
 * Imágenes de widgets (Banner, Imagen) guardadas en la BD (tabla mes_assets, BYTEA).
 * Render tiene disco efímero: no se guardan en el filesystem.
 *
 *   POST /api/assets        (auth)    body JSON { organization_id, name, mime, data(base64) } → { asset: { key, mime, size } }
 *   GET  /api/assets/:key   (público) devuelve la imagen. La clave es aleatoria (no adivinable) para que
 *                                     funcione en <img src> sin cabecera Authorization.
 *
 * Se monta ANTES de express.json() global: este POST trae su propio parser con límite mayor.
 * Si la tabla aún no existe responde 409 (POST) / 404 (GET) sin romper nada.
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const pool = require('../../database/pool');

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB por imagen (el front comprime a WebP antes de subir)
const UNDEFINED_TABLE = '42P01';

// Solo formatos raster; SVG queda fuera (puede contener scripts).
const SIGNATURES = {
    'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/gif': (b) => b.length > 6 && b.toString('ascii', 0, 4) === 'GIF8',
    'image/webp': (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

/** Decodifica y valida la imagen. Devuelve { buffer, mime } o { error }. Exportado para pruebas. */
function decodeImage(mime, data) {
    if (!SIGNATURES[mime]) return { error: 'Formato no permitido (PNG, JPG, WebP o GIF)' };
    if (typeof data !== 'string' || !data) return { error: 'Imagen vacía' };
    const base64 = data.replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(base64)) return { error: 'Imagen mal codificada' };
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) return { error: 'Imagen vacía' };
    if (buffer.length > MAX_BYTES) return { error: 'La imagen supera 2 MB' };
    if (!SIGNATURES[mime](buffer)) return { error: 'El archivo no coincide con su formato' };
    return { buffer, mime };
}

router.post('/assets', express.json({ limit: '4mb' }), authenticateToken, async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const orgId = /^\d+$/.test(String(req.body?.organization_id)) ? Number(req.body.organization_id) : null;
    if (!userId) return res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' });
    if (orgId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Organización inválida' });

    const img = decodeImage(req.body?.mime, req.body?.data);
    if (img.error) return res.status(400).json({ errorsExistFlag: true, message: img.error });
    const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 200) : null;

    try {
        const access = await pool.query('SELECT 1 FROM mes_users_org WHERE user_id = $1 AND organization_id = $2 LIMIT 1', [userId, orgId]);
        if (access.rows.length === 0) return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso a la organización' });

        const key = crypto.randomBytes(18).toString('base64url');
        await pool.query(
            `INSERT INTO mes_assets (public_key, organization_id, name, mime, size, bytes, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [key, orgId, name, img.mime, img.buffer.length, img.buffer, userId]
        );
        res.status(201).json({ errorsExistFlag: false, message: 'OK', asset: { key, mime: img.mime, size: img.buffer.length } });
    } catch (error) {
        if (error.code === UNDEFINED_TABLE) return res.status(409).json({ errorsExistFlag: true, message: 'Falta la tabla mes_assets en la BD' });
        console.error('Error al guardar imagen:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al guardar la imagen' });
    }
});

router.get('/assets/:key', async (req, res) => {
    const key = String(req.params.key || '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return res.status(404).end();
    try {
        const r = await pool.query('SELECT mime, bytes FROM mes_assets WHERE public_key = $1', [key]);
        if (r.rows.length === 0) return res.status(404).end();
        res.set({
            'Content-Type': r.rows[0].mime,
            'Cache-Control': 'public, max-age=31536000, immutable', // la clave nunca cambia de contenido
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'cross-origin',
        });
        res.send(r.rows[0].bytes);
    } catch (error) {
        if (error.code === UNDEFINED_TABLE) return res.status(404).end();
        console.error('Error al leer imagen:', error);
        res.status(500).end();
    }
});

module.exports = router;
module.exports.decodeImage = decodeImage;
