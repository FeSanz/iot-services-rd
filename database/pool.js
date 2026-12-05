const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || '';

// Render exige SSL; un Postgres local no lo soporta y rechaza la conexion con
// "The server does not support SSL connections". Se decide por la cadena en vez
// de comentar y descomentar la linea a mano.
const esLocal = /@(localhost|127\.0\.0\.1|\[::1\]|db)(:|\/)/.test(connectionString);

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: esLocal ? false : { rejectUnauthorized: false },
    // El proxy de Render corta las conexiones ociosas: se sueltan antes (10 s) y con keep-alive,
    // para no reusar una conexión que el servidor ya cerró ("Connection terminated unexpectedly").
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
    max: 10,
});

// Una conexión ociosa que se cae no debe tumbar el proceso (pg emite 'error' en el pool)
pool.on('error', (err) => {
    console.warn('[DB] Conexión ociosa cerrada:', err.code || err.message);
});

// Errores de conexión (no de SQL): la consulta no llegó a ejecutarse o se cortó el canal
const CONN_ERRORS = /Connection terminated|ECONNRESET|ETIMEDOUT|EPIPE|timeout exceeded when trying to connect|Client has encountered a connection error/i;
const isRead = (q) => /^\s*(select|with)\b/i.test(typeof q === 'string' ? q : (q && q.text) || '');

/**
 * pool.query con un reintento para LECTURAS cuando la conexión se cortó.
 * Las escrituras no se reintentan (podrían aplicarse dos veces).
 */
const rawQuery = pool.query.bind(pool);
pool.query = function (text, params, cb) {
    if (typeof params === 'function' || typeof cb === 'function') return rawQuery(text, params, cb); // estilo callback: sin cambios
    return rawQuery(text, params).catch((err) => {
        if (isRead(text) && CONN_ERRORS.test(String(err && err.message))) return rawQuery(text, params);
        throw err;
    });
};

module.exports = pool;
