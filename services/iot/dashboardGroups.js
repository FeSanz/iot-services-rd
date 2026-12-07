const express = require('express');
const router = express.Router();
const authenticateToken = require('../../middleware/authenticateToken');
const { requirePermission, requireDashboardScope, loadAccess, inScope } = require('../../middleware/permissions');
const { can } = require('./permissions');

/** Solo los tableros del alcance del usuario (sin permiso de ver tableros: ninguno). 2026-12-04. */
async function visibleGroups(req, rows) {
    const a = await loadAccess(req);
    if (!can(a.permissions, 'dashboards', 'view')) return [];
    return rows.filter(r => inScope(a, r.dashboard_group_id));
}

const pool = require('../../database/pool');

/**
 * Identificador público del tablero (2026-12-07): la dirección /dashboard/<public_id> ya no muestra el id de la BD.
 * GET /dashboardsGroup/resolve?keys=31,t3140989a1 → [{ id, public_id }] de los que el usuario puede ver.
 * Acepta id numérico o public_id; lo que no existe o no es suyo simplemente no viene (no revela si existe).
 */
router.get('/dashboardsGroup/resolve', authenticateToken, async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const keys = String(req.query.keys || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean).slice(0, 50);
    const ids = keys.filter(k => /^\d{1,9}$/.test(k)).map(Number);
    const pubs = keys.filter(k => /^t[0-9a-f]{9}$/.test(k));
    if (!userId || (!ids.length && !pubs.length)) return res.json({ errorsExistFlag: false, items: [] });
    try {
        const r = await pool.query(
            `SELECT g.dashboard_group_id, g.public_id
               FROM mes_dashboards_group g
              WHERE (g.dashboard_group_id = ANY($1::int[]) OR g.public_id = ANY($2::text[]))
                AND EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $3 AND uo.organization_id = g.organization_id)`,
            [ids, pubs, userId]);
        const rows = await visibleGroups(req, r.rows);
        res.json({ errorsExistFlag: false, items: rows.map(x => ({ id: x.dashboard_group_id, public_id: x.public_id })) });
    } catch (error) {
        console.error('Error al resolver tableros:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar el tablero' });
    }
});

/**
 * Vista previa de tableros (2026-12-07) para la página «Tableros»: solo el acomodo, sin datos de sensores.
 * GET /dashboardsGroup/previews?ids=30,32 → [{ id, style, sections, total, widgets: [{ t, x, y, w, h, c, i, bg }] }]
 * Solo la vista principal (sin sección), máximo 60 widgets por tablero; lo que el usuario no puede ver no viene.
 */
router.get('/dashboardsGroup/previews', authenticateToken, async (req, res) => {
    const userId = req.user?.user_id || req.user?.userId;
    const ids = [...new Set(String(req.query.ids || '').split(',').map(k => k.trim()).filter(k => /^\d{1,9}$/.test(k)).map(Number))].slice(0, 100);
    if (!userId || !ids.length) return res.json({ errorsExistFlag: false, items: [] });
    try {
        const g = await pool.query(
            `SELECT g.dashboard_group_id, g.settings->'style' AS style
               FROM mes_dashboards_group g
              WHERE g.dashboard_group_id = ANY($1::int[])
                AND EXISTS (SELECT 1 FROM mes_users_org uo WHERE uo.user_id = $2 AND uo.organization_id = g.organization_id)`,
            [ids, userId]);
        const groups = await visibleGroups(req, g.rows);
        const ok = groups.map(x => x.dashboard_group_id);
        if (!ok.length) return res.json({ errorsExistFlag: false, items: [] });
        const [w, s] = await Promise.all([
            pool.query(
                `SELECT dashboard_group_id AS g, section_id, index AS i, col_size AS c,
                        parameters->>'widgetType' AS t, parameters->'layout' AS l,
                        COALESCE(parameters->>'bgColor', parameters->>'background') AS bg
                   FROM mes_dashboards WHERE dashboard_group_id = ANY($1::int[])
                  ORDER BY dashboard_group_id, index, dashboard_id`, [ok]),
            pool.query(`SELECT dashboard_group_id AS g, count(*)::int AS n FROM mes_dashboard_sections
                         WHERE dashboard_group_id = ANY($1::int[]) GROUP BY dashboard_group_id`, [ok]),
        ]);
        const pick = (st) => {
            if (!st || typeof st !== 'object') return null;
            const o = {};
            for (const k of ['pageBg', 'bg', 'radius', 'textColor', 'pageAccent', 'pageAccent2', 'headerBg']) if (st[k] != null) o[k] = st[k];
            return o;
        };
        const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
        const items = groups.map(x => {
            const all = w.rows.filter(r => r.g === x.dashboard_group_id);
            const main = all.filter(r => r.section_id == null);
            return {
                id: x.dashboard_group_id,
                style: pick(x.style),
                sections: s.rows.find(r => r.g === x.dashboard_group_id)?.n || 0,
                total: all.length,
                widgets: main.slice(0, 60).map(r => {
                    const l = r.l && typeof r.l === 'object' ? r.l : {};
                    return { t: r.t || null, x: num(l.x), y: num(l.y), w: num(l.w), h: num(l.h), c: num(r.c), i: r.i ?? 0,
                        bg: typeof r.bg === 'string' && /^#[0-9a-f]{3,8}$/i.test(r.bg) ? r.bg : undefined };
                }),
            };
        });
        res.json({ errorsExistFlag: false, items });
    } catch (error) {
        console.error('Error en vista previa de tableros:', error.message);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al consultar la vista previa' });
    }
});

router.get('/dashboardsGroup/byOrganizations', authenticateToken, async (req, res) => {
    const orgParam = req.query.organizations;

    if (!orgParam) {
        return res.status(400).json({ error: 'Se requiere el parámetro "organizations"' });
    }

    const organizationIds = String(orgParam)
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));

    if (organizationIds.length === 0) {
        return res.status(400).json({ error: 'No se proporcionaron IDs de organización válidos' });
    }

    try {
        const result = await pool.query(`
            SELECT 
              g.dashboard_group_id,
              g.name AS group_name,
              g.description,
              g.created_by,
              g.created_date,
              g.organization_id,
              g.index,
              g.public_id,
              g.settings->>'icon' AS icon,
              o.name AS organization_name
            FROM mes_dashboards_group g
            INNER JOIN mes_organizations o ON g.organization_id = o.organization_id
            WHERE g.organization_id = ANY($1)
            ORDER BY g.index ASC NULLS LAST
        `, [organizationIds]);

        const rows = await visibleGroups(req, result.rows);
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: rows.length,
            items: rows
        });
    } catch (error) {
        console.error('Error al obtener grupos por organizaciones:', error);
        res.status(500).json({ error: 'Error al consultar dashboard groups por organizaciones' });
    }
});
// Consultar grupos de dashboards por companyId (incluye todos sus dashboards agrupados)
router.get('/dashboardsGroup/company/:companyId', authenticateToken, async (req, res) => {
    const { companyId } = req.params;

    try {
        const result = await pool.query(`
            SELECT 
              g.dashboard_group_id,
              g.name AS group_name,
              g.description,
              g.created_by,
              g.created_date,
              g.organization_id,
              o.name AS organization_name
            FROM mes_dashboards_group g
            INNER JOIN mes_organizations o ON g.organization_id = o.organization_id
            LEFT JOIN mes_dashboards d ON d.dashboard_group_id = g.dashboard_group_id
            WHERE o.company_id = $1
            GROUP BY g.dashboard_group_id, g.name, g.description, g.created_by, g.created_date, g.organization_id, o.name
            ORDER BY g.dashboard_group_id ASC
        `, [companyId]);

        const rows = await visibleGroups(req, result.rows);
        res.json({
            errorsExistFlag: false,
            message: 'OK',
            totalResults: rows.length,
            items: rows
        });
    } catch (error) {
        console.error('Error al obtener grupos por compañía:', error);
        res.status(500).json({ error: 'Error al consultar dashboard groups por compañía' });
    }
});
//Agregar nuevo grupo de dashboards
router.post('/dashboardsGroup', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const { group_name, description, created_by, organization_id } = req.body;

    try {
        // La organización tiene que ser del usuario: antes se aceptaba cualquier id.
        const mine = await pool.query(
            'SELECT 1 FROM mes_users_org WHERE user_id = $1 AND organization_id = $2',
            [req.user?.user_id, Number(organization_id) || 0]);
        if (mine.rowCount === 0) {
            return res.status(403).json({ errorsExistFlag: true, error: 'Organización fuera de tu alcance', message: 'Organización fuera de tu alcance' });
        }
        // Obtener el último índice actual
        const maxResult = await pool.query(
            `SELECT COALESCE(MAX(index), 0) + 1 AS next_index
             FROM mes_dashboards_group
             WHERE organization_id = $1`,
            [organization_id]
        );

        const nextIndex = maxResult.rows[0].next_index;

        const result = await pool.query(
            `INSERT INTO mes_dashboards_group 
             (name, description, created_by, created_date, organization_id, index) 
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4, $5)
             RETURNING *`,
            [group_name, description, created_by, organization_id, nextIndex]
        );

        res.status(201).json({
            existError: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        console.error('Error al crear grupo de dashboards:', error);
        res.status(500).json({ error: 'Error al crear grupo de dashboards' });
    }
});

//Eliminar dashboards
router.delete('/dashboardsGroup/:id', authenticateToken, requirePermission('dashboards', 'admin'), requireDashboardScope('id'), async (req, res) => {
    const groupId = req.params.id;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // 1. Primero eliminar todos los dashboards del grupo
        await client.query(
            'DELETE FROM mes_dashboards WHERE dashboard_group_id = $1',
            [groupId]
        );

        // 2. Luego eliminar el grupo
        const result = await client.query(
            'DELETE FROM mes_dashboards_group WHERE dashboard_group_id = $1 RETURNING *',
            [groupId]
        );

        if (result.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                errorsExistFlag: true,
                error: 'Grupo no encontrado'
            });
        }

        await client.query('COMMIT');

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error al eliminar grupo:', error);
        res.status(500).json({
            errorsExistFlag: true,
            error: 'Error al eliminar grupo de dashboards'
        });
    } finally {
        client.release();
    }
});
//reordenar el grupo de tableros
router.put('/dashboardsGroup/order', authenticateToken, requirePermission('dashboards', 'edit'), async (req, res) => {
    const { items } = req.body;

    if (!Array.isArray(items)) {
        return res.status(400).json({
            errorsExistFlag: true,
            message: 'Estructura de datos inválida'
        });
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        for (const { dashboard_group_id, index } of items) {
            await client.query(
                `UPDATE mes_dashboards_group
                 SET index = $1
                 WHERE dashboard_group_id = $2`,
                [index, dashboard_group_id]
            );
        }

        await client.query('COMMIT');

        res.status(200).json({
            errorsExistFlag: false,
            message: 'OK',
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error al actualizar orden de grupos:', error);
        res.status(500).json({
            errorsExistFlag: true, error: 'Error al actualizar orden'
        });
    } finally {
        client.release();
    }
});
//actualizar dashboards
router.put('/dashboardsGroup/:id', authenticateToken, requirePermission('dashboards', 'edit'), requireDashboardScope('id'), async (req, res) => {
    const groupId = req.params.id;
    const { group_name, description } = req.body;

    try {
        const result = await pool.query(
            `UPDATE mes_dashboards_group 
             SET name = $1, description = $2 
             WHERE dashboard_group_id = $3 
             RETURNING *`,
            [group_name, description, groupId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                existError: true,
                message: 'Grupo no encontrado'
            });
        }

        res.json({
            errorsExistFlag: false,
            message: 'OK',
            items: result.rows[0]
        });
    } catch (error) {
        console.error('Error al actualizar grupo:', error);
        res.status(500).json({ error: 'Error al actualizar grupo de dashboards' });
    }
});

module.exports = router;