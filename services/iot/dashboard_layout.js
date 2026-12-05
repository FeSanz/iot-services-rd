/**
 * PUT /api/dashboards/layout — guarda la posición/tamaño de varios widgets de un dashboard en una
 * sola transacción (Fase 3 del plan de dashboards, cuadrícula 2D).
 *
 * Sin cambios de esquema: el layout se guarda dentro de `parameters.layout` ({x, y, w, h}).
 * Para que el renderer anterior siga funcionando también se actualizan `col_size` (= w) e
 * `index` (orden por fila y columna). Solo se tocan esas tres cosas; el resto de `parameters`
 * se conserva (merge con `||`).
 *
 * Body: { dashboard_group_id, items: [{ dashboard_id, x, y, w, h }] }
 * Seguridad: el grupo debe pertenecer a una organización del usuario (mes_users_org) y los
 * widgets deben pertenecer a ese grupo; los demás se ignoran y se reportan en `skipped`.
 */
const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission } = require('../../middleware/permissions');
const pool = require('../../database/pool');

const COLS = 12;
const MAX_ITEMS = 200;
const MAX_H = 48;
const MAX_Y = 2000;

const toInt = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v))
    ? Math.round(Number(v)) : null;
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

/** Normaliza un item o devuelve null si no es válido. Exportado para pruebas. */
function normalizeItem(item) {
    if (!item || typeof item !== 'object') return null;
    const id = toInt(item.dashboard_id);
    const x = toInt(item.x), y = toInt(item.y), w = toInt(item.w), h = toInt(item.h);
    if (id === null || id <= 0 || [x, y, w, h].some(v => v === null)) return null;
    const ww = clamp(w, 1, COLS);
    return { dashboard_id: id, x: clamp(x, 0, COLS - ww), y: clamp(y, 0, MAX_Y), w: ww, h: clamp(h, 1, MAX_H) };
}

router.put('/dashboards/layout', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const groupId = toInt(req.body?.dashboard_group_id);
    const rawItems = req.body?.items;

    if (!userId) return res.status(401).json({ errorsExistFlag: true, message: 'Token sin usuario' });
    if (groupId === null) return res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar dashboard_group_id' });
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        return res.status(400).json({ errorsExistFlag: true, message: 'Debe enviar items (arreglo no vacío)' });
    }
    if (rawItems.length > MAX_ITEMS) {
        return res.status(400).json({ errorsExistFlag: true, message: `Máximo ${MAX_ITEMS} items por llamada` });
    }
    const items = rawItems.map(normalizeItem);
    if (items.some(i => i === null)) {
        return res.status(400).json({ errorsExistFlag: true, message: 'Cada item requiere dashboard_id, x, y, w, h numéricos' });
    }

    const client = await pool.connect();
    try {
        const access = await client.query(
            `SELECT 1 FROM mes_dashboards_group g
               JOIN mes_users_org uo ON uo.organization_id = g.organization_id
              WHERE g.dashboard_group_id = $1 AND uo.user_id = $2
              LIMIT 1`,
            [groupId, userId]
        );
        if (access.rows.length === 0) {
            return res.status(403).json({ errorsExistFlag: true, message: 'Sin acceso a este dashboard' });
        }

        const owned = await client.query(
            `SELECT dashboard_id FROM mes_dashboards WHERE dashboard_group_id = $1 AND dashboard_id = ANY($2::int[])`,
            [groupId, items.map(i => i.dashboard_id)]
        );
        const ownedIds = new Set(owned.rows.map(r => r.dashboard_id));
        const valid = items.filter(i => ownedIds.has(i.dashboard_id));
        const skipped = items.filter(i => !ownedIds.has(i.dashboard_id)).map(i => i.dashboard_id);

        // index para el renderer anterior: orden de lectura (fila, luego columna)
        const ordered = [...valid].sort((a, b) => a.y - b.y || a.x - b.x);

        await client.query('BEGIN');
        for (let index = 0; index < ordered.length; index++) {
            const it = ordered[index];
            await client.query(
                `UPDATE mes_dashboards
                    SET parameters = COALESCE(parameters, '{}'::jsonb) || jsonb_build_object('layout', $1::jsonb),
                        col_size = $2, index = $3, updated_date = CURRENT_TIMESTAMP, updated_by = $4
                  WHERE dashboard_id = $5`,
                [JSON.stringify({ x: it.x, y: it.y, w: it.w, h: it.h }), it.w, index, String(userId), it.dashboard_id]
            );
        }
        await client.query('COMMIT');

        res.json({ errorsExistFlag: false, message: 'OK', updated: ordered.length, skipped });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => { });
        console.error('Error al guardar layout:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al guardar el layout' });
    } finally {
        client.release();
    }
});

module.exports = router;
module.exports.normalizeItem = normalizeItem;
