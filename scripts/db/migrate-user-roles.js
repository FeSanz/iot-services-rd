// Roles — fase 4 (2026-12-04): pasa a los usuarios sin role_id a la plantilla equivalente de su rol viejo.
//   node scripts/db/migrate-user-roles.js          → solo muestra qué haría (no escribe)
//   node scripts/db/migrate-user-roles.js --apply  → actualiza las plantillas del sistema y asigna role_id
// Solo toca usuarios con role_id NULL. Deshacer: UPDATE mes_users SET role_id = NULL WHERE role_id IN (…plantillas…).
// mes_users.role se conserva (rol base: SuperAdmin sigue siendo quien gestiona organizaciones y asigna SuperAdmin).
require('dotenv').config();
const pool = require('../../database/pool');
const { TEMPLATES, LEGACY, LEGACY_MATRIX, AREAS, normalizePermissions } = require('../../services/iot/permissions');

const APPLY = process.argv.includes('--apply');
const RESET = process.argv.includes('--reset'); // regresa las plantillas a las del código (pisa ediciones de un Master)
// AccessManager no tiene plantilla equivalente (ve usuarios): se queda con el rol viejo.
const SKIP = new Set(['AccessManager']);

function diff(a, b) {
    return AREAS.filter(x => a[x] !== b[x]).map(x => `${x}: ${a[x]} → ${b[x]}`);
}

(async () => {
    if (APPLY) {
        for (const t of TEMPLATES) {
            await pool.query(`
                INSERT INTO mes_roles (company_id, key, name, description, permissions, is_system)
                VALUES (NULL, $1, $2, $3, $4, TRUE)
                ON CONFLICT (key) WHERE company_id IS NULL
                DO ${RESET ? 'UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, permissions = EXCLUDED.permissions, updated_date = now()' : 'NOTHING'}`,
                [t.key, t.name, t.description, JSON.stringify(normalizePermissions(t.permissions))]);
        }
        console.log(RESET ? 'Plantillas al día' : 'Plantillas que faltaban creadas');
    }
    const roles = (await pool.query('SELECT role_id, key FROM mes_roles WHERE company_id IS NULL')).rows;
    const idOf = Object.fromEntries(roles.map(r => [r.key, r.role_id]));
    const users = (await pool.query('SELECT user_id, name, role FROM mes_users WHERE role_id IS NULL ORDER BY user_id')).rows;

    let n = 0;
    for (const u of users) {
        const key = LEGACY[u.role];
        if (!key || SKIP.has(u.role)) { console.log(`#${u.user_id} ${u.role}: se queda con el rol viejo`); continue; }
        const tpl = TEMPLATES.find(t => t.key === key);
        const changes = diff(normalizePermissions(LEGACY_MATRIX[u.role]), normalizePermissions(tpl.permissions));
        console.log(`#${u.user_id} ${u.role} → ${tpl.name} (role_id ${idOf[key]})${changes.length ? '  cambia: ' + changes.join(', ') : ''}`);
        if (APPLY) {
            await pool.query('UPDATE mes_users SET role_id = $1 WHERE user_id = $2 AND role_id IS NULL', [idOf[key], u.user_id]);
            n++;
        }
    }
    console.log(APPLY ? `Asignados: ${n}` : `Prueba en seco: ${users.length} usuario(s) sin role_id. Usa --apply para escribir.`);
    await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
