-- 2026-12-11 · Cupo diario del conector MCP (aditivo).
-- calls_day/calls_count: consultas del día (hora de México) de cada conexión.
-- daily_limit: límite propio de la conexión; NULL = el de la empresa (mes_settings MCP_DAILY_LIMIT, 200 si no hay).
ALTER TABLE mes_mcp_tokens ADD COLUMN IF NOT EXISTS calls_day date NULL;
ALTER TABLE mes_mcp_tokens ADD COLUMN IF NOT EXISTS calls_count integer NOT NULL DEFAULT 0;
ALTER TABLE mes_mcp_tokens ADD COLUMN IF NOT EXISTS daily_limit integer NULL;
