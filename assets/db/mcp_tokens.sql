-- ============================================================================
-- Conector MCP de solo lectura (2026-12-10). YA APLICADO en Render.
-- Tokens personales con los que una IA externa consulta MES (services/ai/mcp.js).
-- Se guarda el SHA-256 del token, nunca el valor: se muestra una sola vez.
-- ============================================================================
CREATE TABLE IF NOT EXISTS mes_mcp_tokens (
    token_id     SERIAL PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES mes_users(user_id) ON DELETE CASCADE,
    company_id   INTEGER NOT NULL REFERENCES mes_companies(company_id) ON DELETE CASCADE,
    name         VARCHAR(80) NOT NULL,
    token_hash   CHAR(64) NOT NULL UNIQUE,
    prefix       VARCHAR(16) NOT NULL,             -- primeros caracteres, para reconocerlo en la lista
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ,                      -- NULL = sin vencimiento
    last_used_at TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mes_mcp_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_company ON mes_mcp_tokens(company_id);

-- Área de permiso nueva 'ai' (Acceso por IA): las plantillas Master y Administrador la traen en 'view'.
-- Los demás roles quedan en 'none' hasta que un administrador la dé.
UPDATE mes_roles SET permissions = permissions || '{"ai":"view"}'::jsonb
 WHERE company_id IS NULL AND key IN ('master', 'administrador');

-- Interruptor por empresa: fila de mes_settings name = 'MCP_FLAG' (la crea la pantalla «Conectar IA»).
