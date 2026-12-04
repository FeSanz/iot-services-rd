// Pasa a hash (scrypt) las contraseñas guardadas sin hash. 2026-12-03.
// CORRER SOLO cuando TODOS los backends que usan esta BD (local y Render) tengan la versión con lib/passwords.js;
// un backend anterior ya no podría validar esas contraseñas.
//   node scripts/hash-passwords.js            → solo cuenta (no cambia nada)
//   node scripts/hash-passwords.js --apply    → aplica
require('dotenv').config();
const pool = require('../database/pool');
const { hashPassword, isHashed } = require('../lib/passwords');

(async () => {
    const apply = process.argv.includes('--apply');
    const r = await pool.query("SELECT user_id, password FROM mes_users WHERE password IS NOT NULL AND password <> ''");
    const legacy = r.rows.filter(u => !isHashed(u.password));
    console.log(`Usuarios: ${r.rowCount} · sin hash: ${legacy.length}`);
    if (apply) {
        for (const u of legacy) {
            await pool.query('UPDATE mes_users SET password = $1 WHERE user_id = $2 AND password = $3', [hashPassword(u.password), u.user_id, u.password]);
        }
        console.log(`Listo: ${legacy.length} contraseñas con hash.`);
    } else {
        console.log('Nada cambió. Usa --apply para aplicar.');
    }
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
