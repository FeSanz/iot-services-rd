/**
 * Foto de la estructura de la BD — SOLO LECTURA (information_schema / pg_catalog).
 * Uso: node scripts/db/schema-snapshot.js [salida.json]
 * Registra cada ejecución en docs/bitacora-bd.md.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const pool = require('../../database/pool');

(async () => {
  const q = (sql) => pool.query(sql).then(r => r.rows);
  const [cols, pks, fks, idx, meta, rows] = await Promise.all([
    q(`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, ordinal_position
         FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`),
    q(`SELECT tc.table_name, kcu.column_name FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'`),
    q(`SELECT tc.table_name, kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_column
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
        WHERE tc.table_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'`),
    q(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname`),
    q(`SELECT current_database() AS db, (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables`),
    q(`SELECT relname AS table, n_live_tup AS approx_rows FROM pg_stat_user_tables ORDER BY relname`),
  ]);
  const out = process.argv[2] || 'schema-snapshot.json';
  fs.writeFileSync(out, JSON.stringify({ takenAt: new Date().toISOString(), meta, cols, pks, fks, idx, rows }, null, 1));
  console.log(`${meta[0].db}: ${meta[0].tables} tablas, ${cols.length} columnas, ${fks.length} FKs, ${idx.length} índices → ${out}`);
  process.exit(0);
})().catch(e => { console.error('ERROR', e.message); process.exit(1); });
