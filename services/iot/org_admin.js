// Administración de organizaciones de la compañía (solo SuperAdmin) — 2026-12-03.
// Sin cambios de esquema: usa MES_ORGANIZATIONS y MES_USERS_ORG.
//   GET  /admin/company                       → compañía del usuario (misma forma que en el login) para refrescar la sesión
//   GET  /admin/organizations                 → organizaciones de la compañía con sus miembros
//   POST /admin/organizations                 → crea una organización (coordenadas opcionales) y liga al creador + usuarios
//   PUT  /admin/organizations/:id             → nombre, ubicación, método, icono e imagen (2026-12-04)
//                                               y coordenadas { lat, lng } | null (2026-12-08, también en el POST)
//   PUT  /admin/organizations/:id/members     → reemplaza los usuarios ligados (el SuperAdmin que edita no se quita;
//                                               quien solo tiene esta organización tampoco, para no dejarlo sin acceso)
const express = require('express');
const router = express.Router();
const pool = require('../../database/pool');
const authenticateToken = require('../../middleware/authenticateToken');

const isSuperAdmin = (req) => req.user && req.user.role === 'SuperAdmin';

function requireSuperAdmin(req, res, next) {
    if (!isSuperAdmin(req)) {
        return res.status(403).json({ errorsExistFlag: true, message: 'Solo un Super Administrador puede hacer esto' });
    }
    next();
}

/** Compañía del usuario (la de menor id si tiene varias, igual que el login toma la primera). */
async function companyOf(userId) {
    const r = await pool.query(`
        SELECT MIN(o.company_id) AS company_id
        FROM mes_users_org uo JOIN mes_organizations o ON o.organization_id = uo.organization_id
        WHERE uo.user_id = $1`, [userId]);
    return r.rows[0] ? r.rows[0].company_id : null;
}

const cleanText = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
/** Icono: nombre de ionicon. Imagen: data URL pequeña (la app la reduce antes de enviarla). null = quitar. */
const cleanIcon = (v) => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v) ? v : null);
const IMAGE_MAX = 200000;
function cleanImage(v) {
    if (v == null || v === '') return { ok: true, value: null };
    if (typeof v !== 'string' || v.length > IMAGE_MAX || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) return { ok: false };
    return { ok: true, value: v };
}
/** Coordenadas { lat, lng } → texto «(lng,lat)» como las guarda Registros. null/'' = quitar; undefined = no válido. */
function cleanCoords(v) {
    if (v == null || v === '') return { ok: true, value: null };
    const lat = Number(v.lat), lng = Number(v.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { ok: false };
    return { ok: true, value: `(${+lng.toFixed(6)},${+lat.toFixed(6)})` };
}
const cleanIds = (arr) => Array.from(new Set((Array.isArray(arr) ? arr : [])
    .map(v => parseInt(v, 10)).filter(v => Number.isInteger(v) && v > 0)));

router.get('/admin/company', authenticateToken, async (req, res) => {
    try {
        const r = await pool.query(`
            SELECT C.company_id AS "CompanyId", C.name AS "Name",
                json_agg(DISTINCT jsonb_build_object(
                    'OrganizationId', O.organization_id, 'Code', O.code, 'Name', O.name, 'Location', O.location,
                    'WorkMethod', O.work_method, 'BUId', O.bu_id, 'Coordinates', O.coordinates)) AS "Organizations",
                CASE WHEN COUNT(S.company_id) > 0 THEN
                    json_agg(DISTINCT jsonb_build_object('Name', S.name, 'Value', S.value, 'Type', S.type,
                        'EnabledFlag', S.enabled_flag, 'UpdatedBy', S.updated_by, 'UpdatedDate', S.updated_date))
                ELSE NULL END AS "Settings"
            FROM MES_USERS_ORG UO
            JOIN MES_ORGANIZATIONS O ON UO.organization_id = O.organization_id
            JOIN MES_COMPANIES C ON O.company_id = C.company_id
            LEFT JOIN MES_SETTINGS S ON C.company_id = S.company_id
            WHERE UO.user_id = $1
            GROUP BY C.company_id, C.name
            ORDER BY C.company_id`, [req.user.user_id]);
        res.json({ errorsExistFlag: false, message: 'OK', items: r.rows[0] || null });
    } catch (error) {
        console.error('Error al obtener compañía:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al obtener la compañía' });
    }
});

router.get('/admin/organizations', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
        const companyId = await companyOf(req.user.user_id);
        if (!companyId) return res.json({ errorsExistFlag: false, message: 'OK', items: [] });
        const r = await pool.query(`
            SELECT o.organization_id AS "OrganizationId", o.code AS "Code", o.name AS "Name", o.location AS "Location",
                   o.work_method AS "WorkMethod", o.company_id AS "CompanyId",
                   o.icon AS "Icon", o.image AS "Image", o.coordinates::text AS "Coordinates",
                   COALESCE(array_agg(uo.user_id ORDER BY uo.user_id) FILTER (WHERE uo.user_id IS NOT NULL), '{}') AS "UserIds"
            FROM mes_organizations o
            LEFT JOIN mes_users_org uo ON uo.organization_id = o.organization_id
            WHERE o.company_id = $1
            GROUP BY o.organization_id
            ORDER BY o.code`, [companyId]);
        res.json({ errorsExistFlag: false, message: 'OK', companyId, items: r.rows });
    } catch (error) {
        console.error('Error al listar organizaciones:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al listar organizaciones' });
    }
});

/** Usuarios (de la lista) que ya pertenecen a la compañía: no se liga a nadie de otra compañía. */
async function usersInCompany(client, companyId, ids) {
    if (!ids.length) return [];
    const r = await client.query(`
        SELECT DISTINCT uo.user_id FROM mes_users_org uo
        JOIN mes_organizations o ON o.organization_id = uo.organization_id
        WHERE o.company_id = $1 AND uo.user_id = ANY($2)`, [companyId, ids]);
    return r.rows.map(x => x.user_id);
}

router.post('/admin/organizations', authenticateToken, requireSuperAdmin, async (req, res) => {
    const code = cleanText(req.body.code, 30).toUpperCase();
    const name = cleanText(req.body.name, 120);
    const location = cleanText(req.body.location, 200) || null;
    const workMethod = ['PROCESOS', 'DISCRETA'].includes(req.body.work_method) ? req.body.work_method : null;
    if (!code || !name) return res.status(400).json({ errorsExistFlag: true, message: 'Código y nombre son obligatorios' });
    const image = cleanImage(req.body.image);
    if (!image.ok) return res.status(400).json({ errorsExistFlag: true, message: 'Imagen no válida o muy grande' });
    const icon = image.value ? null : cleanIcon(req.body.icon);
    const coords = cleanCoords(req.body.coordinates);
    if (!coords.ok) return res.status(400).json({ errorsExistFlag: true, message: 'Coordenadas no válidas' });

    const client = await pool.connect();
    try {
        const companyId = await companyOf(req.user.user_id);
        if (!companyId) return res.status(400).json({ errorsExistFlag: true, message: 'Tu usuario no tiene compañía' });
        const dup = await client.query('SELECT 1 FROM mes_organizations WHERE company_id = $1 AND UPPER(code) = $2', [companyId, code]);
        if (dup.rowCount) return res.status(409).json({ errorsExistFlag: true, message: 'Ya existe una organización con ese código' });

        await client.query('BEGIN');
        const ins = await client.query(`
            INSERT INTO mes_organizations (company_id, code, name, location, work_method, icon, image, coordinates)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING organization_id`, [companyId, code, name, location, workMethod, icon, image.value, coords.value]);
        const orgId = ins.rows[0].organization_id;
        const members = await usersInCompany(client, companyId, cleanIds(req.body.user_ids));
        const all = Array.from(new Set([req.user.user_id, ...members]));
        for (const uid of all) {
            await client.query('INSERT INTO mes_users_org (user_id, organization_id) VALUES ($1, $2)', [uid, orgId]);
        }
        await client.query('COMMIT');
        res.status(201).json({ errorsExistFlag: false, message: 'Organización creada', organization_id: orgId, user_ids: all });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al crear organización:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al crear la organización' });
    } finally {
        client.release();
    }
});

// Datos y apariencia de una organización de la compañía. Solo cambia lo que llega en el cuerpo.
router.put('/admin/organizations/:id', authenticateToken, requireSuperAdmin, async (req, res) => {
    const orgId = parseInt(req.params.id, 10);
    if (!Number.isInteger(orgId)) return res.status(400).json({ errorsExistFlag: true, message: 'Organización inválida' });
    const b = req.body || {};
    const sets = [], vals = [];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.name !== undefined) {
        const name = cleanText(b.name, 120);
        if (!name) return res.status(400).json({ errorsExistFlag: true, message: 'El nombre es obligatorio' });
        set('name', name);
    }
    if (b.location !== undefined) set('location', cleanText(b.location, 200) || null);
    if (b.work_method !== undefined) set('work_method', ['PROCESOS', 'DISCRETA'].includes(b.work_method) ? b.work_method : null);
    if (b.image !== undefined) {
        const image = cleanImage(b.image);
        if (!image.ok) return res.status(400).json({ errorsExistFlag: true, message: 'Imagen no válida o muy grande' });
        set('image', image.value);
    }
    if (b.icon !== undefined) set('icon', cleanIcon(b.icon));
    if (b.coordinates !== undefined) {
        const coords = cleanCoords(b.coordinates);
        if (!coords.ok) return res.status(400).json({ errorsExistFlag: true, message: 'Coordenadas no válidas' });
        set('coordinates', coords.value);
    }
    if (!sets.length) return res.status(400).json({ errorsExistFlag: true, message: 'Nada que actualizar' });
    try {
        const companyId = await companyOf(req.user.user_id);
        vals.push(orgId, companyId);
        const r = await pool.query(
            `UPDATE mes_organizations SET ${sets.join(', ')} WHERE organization_id = $${vals.length - 1} AND company_id = $${vals.length}
             RETURNING organization_id`, vals);
        if (!r.rowCount) return res.status(404).json({ errorsExistFlag: true, message: 'Organización no encontrada' });
        res.json({ errorsExistFlag: false, message: 'Organización actualizada', organization_id: orgId });
    } catch (error) {
        console.error('Error al actualizar organización:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al actualizar la organización' });
    }
});

router.put('/admin/organizations/:id/members', authenticateToken, requireSuperAdmin, async (req, res) => {
    const orgId = parseInt(req.params.id, 10);
    if (!Number.isInteger(orgId)) return res.status(400).json({ errorsExistFlag: true, message: 'Organización inválida' });
    const client = await pool.connect();
    try {
        const companyId = await companyOf(req.user.user_id);
        const org = await client.query('SELECT 1 FROM mes_organizations WHERE organization_id = $1 AND company_id = $2', [orgId, companyId]);
        if (!org.rowCount) return res.status(404).json({ errorsExistFlag: true, message: 'Organización no encontrada' });

        const members = await usersInCompany(client, companyId, cleanIds(req.body.user_ids));
        const all = Array.from(new Set([req.user.user_id, ...members]));
        await client.query('BEGIN');
        // Quita a los que ya no van, salvo si esta es su única organización (quedarían sin acceso a la compañía)
        await client.query(`
            DELETE FROM mes_users_org WHERE organization_id = $1 AND NOT (user_id = ANY($2))
              AND user_id IN (SELECT user_id FROM mes_users_org GROUP BY user_id HAVING COUNT(*) > 1)`, [orgId, all]);
        await client.query(`
            INSERT INTO mes_users_org (user_id, organization_id)
            SELECT u, $1 FROM unnest($2::int[]) AS u
            WHERE NOT EXISTS (SELECT 1 FROM mes_users_org WHERE user_id = u AND organization_id = $1)`, [orgId, all]);
        const now = await client.query('SELECT user_id FROM mes_users_org WHERE organization_id = $1 ORDER BY user_id', [orgId]);
        await client.query('COMMIT');
        const ids = now.rows.map(x => x.user_id);
        const kept = ids.filter(id => !all.includes(id));
        res.json({ errorsExistFlag: false, message: 'Miembros actualizados', user_ids: ids, kept_only_org: kept });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al actualizar miembros:', error);
        res.status(500).json({ errorsExistFlag: true, message: 'Error al actualizar los miembros' });
    } finally {
        client.release();
    }
});

module.exports = router;
module.exports.cleanCoords = cleanCoords;
