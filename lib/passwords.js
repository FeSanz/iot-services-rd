// Contraseñas con hash (scrypt de Node, sin dependencias) — 2026-12-03.
// El cliente sigue mandando lo mismo que antes (la contraseña en base64); aquí se guarda solo su hash:
//   scrypt$<salt hex>$<hash hex>
// Las contraseñas anteriores (texto tal cual) siguen funcionando: verifyPassword devuelve { ok, legacy }.
const crypto = require('crypto');

const PREFIX = 'scrypt$';
const KEYLEN = 64;

const isHashed = (stored) => typeof stored === 'string' && stored.startsWith(PREFIX);

function hashPassword(secret) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(secret), salt, KEYLEN).toString('hex');
    return `${PREFIX}${salt}$${hash}`;
}

function verifyPassword(secret, stored) {
    if (secret == null || secret === '' || stored == null || stored === '') return { ok: false, legacy: false };
    if (isHashed(stored)) {
        const [, salt, hash] = stored.split('$');
        if (!salt || !hash) return { ok: false, legacy: false };
        const expected = Buffer.from(hash, 'hex');
        const actual = crypto.scryptSync(String(secret), salt, expected.length);
        return { ok: expected.length === actual.length && crypto.timingSafeEqual(expected, actual), legacy: false };
    }
    // Formato anterior (sin hash): comparación en tiempo constante
    const a = Buffer.from(String(secret));
    const b = Buffer.from(String(stored));
    return { ok: a.length === b.length && crypto.timingSafeEqual(a, b), legacy: true };
}

module.exports = { hashPassword, verifyPassword, isHashed };
