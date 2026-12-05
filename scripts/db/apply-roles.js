// Roles y permisos — fase 1 (2026-12-04): crea mes_roles + columnas en mes_users (aditivo, idempotente)
// y crea las plantillas del sistema que falten. Uso: node scripts/db/apply-roles.js [--reset]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pool = require('../../database/pool');
const { TEMPLATES, normalizePermissions } = require('../../services/iot/permissions');
// Plantillas que ya existen no se tocan (un Master pudo editarlas). --reset las regresa a las del código.
const RESET = process.argv.includes('--reset');

(async () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../assets/db/indices.sql'), 'utf8');
    const block = sql.slice(sql.indexOf('/*** Roles y permisos por área'));
    const ddl = block.slice(block.indexOf('\n') + 1);
    await pool.query(ddl);
    for (const t of TEMPLATES) {
        const r = await pool.query(`
            INSERT INTO mes_roles (company_id, key, name, description, permissions, is_system)
            VALUES (NULL, $1, $2, $3, $4, TRUE)
            ON CONFLICT (key) WHERE company_id IS NULL
            DO ${RESET ? 'UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, permissions = EXCLUDED.permissions, updated_date = now()' : 'NOTHING'}
            RETURNING role_id, key`, [t.key, t.name, t.description, JSON.stringify(normalizePermissions(t.permissions))]);
        console.log('plantilla', r.rows[0]);
    }
    await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
