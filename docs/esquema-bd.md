# Esquema real de la BD (solo lectura)

> Generado el 2026-12-03 desde la BD del `.env` del backend (única BD, Render Postgres `mes_kj12`, datos de prueba) con consultas de solo lectura a `information_schema`/`pg_indexes`. Para regenerar o comparar con otra BD, ver la consulta al final. Filas = aproximado (`pg_stat_user_tables`).

## Diferencias contra `assets/db/tables.sql`

- `mes_dashboards.col_size` es **numeric** (en `tables.sql` dice INTEGER) — por eso guarda pasos de 0.5.
- Existen en la BD y no en `tables.sql`: `mes_campaigns`, `mes_user_push_tokens`, `mes_verification_codes`, `mes_work_centers`, `mes_event_*` (Eventos ya aplicado aquí).
- `mes_user_machines` la usa el código pero **no existe** en esta BD.
- `idx_sensor_data_sensor_time` **ya existe** en esta BD.
- `mes_organizations.dashboard_settings` aplicada el 2026-12-03 (después de generar este documento; ver abajo).
- `mes_assets` creada el 2026-12-03 (después de generar este documento; ver abajo).
- `mes_dashboard_sections`, `mes_dashboard_backups`, `mes_dashboards.section_id` y `mes_dashboards_group.version` aplicadas el 2026-12-03 (ver `indices.sql` y la bitácora).
- `mes_dashboards_group.settings` aplicada el 2026-12-03 (ver abajo).
- `mes_settings` es por **compañía** (clave/valor), no por organización.

## `mes_assets` · 0 filas (creada 2026-12-03)
Imágenes de widgets (Banner, Imagen). Ver `services/iot/assets.js`.

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| asset_id | int4 | no | nextval(...) | PK |
| public_key | text | no |  | UNIQUE (clave aleatoria de la URL) |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| name | text | sí |  |  |
| mime | text | no |  |  |
| size | int4 | no |  |  |
| bytes | bytea | no |  |  |
| created_by | int4 | sí |  |  |
| created_date | timestamptz | sí | CURRENT_TIMESTAMP |  |

Índices: `mes_assets_pkey`, `mes_assets_public_key_key`, `idx_assets_organization`

## `mes_alerts` · ~553 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| alert_id | int8 | no | nextval('mes_alerts_alert_id_seq'::re… | PK |
| machine_id | int4 | sí |  | → mes_machines.machine_id |
| failure_id | int4 | sí |  | → mes_failures.failure_id |
| status | text | sí |  |  |
| start_date | timestamptz | sí | now() |  |
| end_date | timestamptz | sí |  |  |
| response_time | timestamptz | sí |  |  |
| repair_time | timestamptz | sí |  |  |
| run_time | timestamptz | sí |  |  |

Índices: `idx_alerts_failure`, `idx_alerts_machine`

## `mes_campaigns` · ~2 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| campaign_id | int4 | no | nextval('mes_campaign_campaign_id_seq… | PK |
| code | text | sí |  |  |
| name | text | sí |  |  |
| description | text | sí |  |  |
| start_date | timestamptz | sí |  |  |
| started_date | timestamptz | sí |  |  |
| end_date | timestamptz | sí |  |  |
| last_update | timestamptz | sí | now() |  |
| status_telegram | text | sí |  |  |
| enabled_flag | bpchar | sí |  |  |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| work_center_id | int4 | sí |  | → mes_work_centers.work_center_id |

## `mes_companies` · ~1 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| company_id | int4 | no | nextval('mes_companies_company_id_seq… | PK |
| name | text | sí |  |  |
| description | text | sí |  |  |
| enabled_flag | bpchar | sí |  |  |

## `mes_dashboards` · ~134 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| dashboard_id | int4 | no | nextval('mes_dashboards_dashboard_id_… | PK |
| dashboard_group_id | int4 | sí |  | → mes_dashboards_group.dashboard_group_id |
| index | int4 | sí |  |  |
| col_size | numeric | sí |  |  |
| date_range | text | sí |  |  |
| name | text | sí |  |  |
| color | text | sí |  |  |
| parameters | jsonb | sí |  |  |
| created_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| created_by | text | sí |  |  |
| updated_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| updated_by | text | sí |  |  |
| border_flag | bpchar | sí | 'Y'::bpchar |  |

Índices: `idx_dashboards_group_id`

## `mes_dashboards_group` · ~9 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| dashboard_group_id | int4 | no | nextval('mes_dashboards_group_dashboa… | PK |
| organization_id | int4 | no |  | → mes_organizations.organization_id |
| name | text | no |  |  |
| description | text | sí |  |  |
| created_by | int4 | sí |  |  |
| created_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| index | int4 | sí |  |  |
| settings | jsonb | no | '{}'::jsonb | (2026-12-03) estilo del tablero `{ appearance, style }` |

Índices: `idx_dashboards_group_org`

## `mes_event_active_states` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| active_id | int4 | no | nextval('mes_event_active_states_acti… | PK |
| event_id | int4 | no |  | → mes_event_rules.event_id |
| first_detected_at | timestamptz | sí |  |  |
| last_detected_at | timestamptz | sí |  |  |
| is_triggered | bool | no | false |  |
| notified_at | timestamptz | sí |  |  |

Índices: `mes_event_active_states_event_id_key`

## `mes_event_conditions` · ~1 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| condition_id | int4 | no | nextval('mes_event_conditions_conditi… | PK |
| event_id | int4 | no |  | → mes_event_rules.event_id |
| group_index | int4 | no | 0 |  |
| group_operator | varchar | no | 'AND'::character varying |  |
| sensor_id | int4 | no |  | → mes_sensors.sensor_id |
| operator | varchar | no |  |  |
| threshold | numeric | no |  |  |
| threshold_max | numeric | sí |  |  |
| delay_minutes | int4 | no | 0 |  |

Índices: `idx_event_conditions_event`, `idx_event_conditions_sensor`

## `mes_event_logs` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| log_id | int8 | no | nextval('mes_event_logs_log_id_seq'::… | PK |
| event_id | int4 | no |  | → mes_event_rules.event_id |
| sensor_id | int4 | sí |  | → mes_sensors.sensor_id |
| activated_at | timestamptz | no | CURRENT_TIMESTAMP |  |
| resolved_at | timestamptz | sí |  |  |
| trigger_value | numeric | sí |  |  |
| emails_sent | bool | sí | false |  |
| recipients | text | sí |  |  |
| severity_snapshot | varchar | sí |  |  |

Índices: `idx_event_logs_event`, `idx_event_logs_sensor`

## `mes_event_rules` · ~1 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| event_id | int4 | no | nextval('mes_event_rules_event_id_seq… | PK |
| organization_id | int4 | no |  | → mes_organizations.organization_id |
| name | varchar | no |  |  |
| description | text | sí |  |  |
| severity | varchar | no | 'warning'::character varying |  |
| is_enabled | bool | no | true |  |
| actions | jsonb | no | '{}'::jsonb |  |
| created_by | int4 | sí |  | → mes_users.user_id |
| created_at | timestamptz | no | CURRENT_TIMESTAMP |  |
| updated_at | timestamptz | no | CURRENT_TIMESTAMP |  |
| logical_operator | varchar | no | 'AND'::character varying |  |

Índices: `idx_event_rules_organization`

## `mes_failures` · ~12 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| failure_id | int4 | no | nextval('mes_failures_failure_id_seq'… | PK |
| company_id | int4 | sí |  | → mes_companies.company_id |
| name | text | sí |  |  |
| type | text | sí |  |  |
| area | text | sí |  |  |

## `mes_items` · ~203 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| item_id | int8 | no | nextval('mes_items_item_id_seq'::regc… | PK |
| company_id | int4 | sí |  | → mes_companies.company_id |
| number | text | sí |  |  |
| description | text | sí |  |  |
| uom | text | sí |  |  |
| type | text | sí |  |  |
| lot_control | bpchar | sí |  |  |

Índices: `idx_items_company`

## `mes_kpis` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| kpi_id | int8 | no | nextval('mes_kpis_kpi_id_seq'::regclass) | PK |
| machine_id | int4 | sí |  | → mes_machines.machine_id |
| work_order_id | int8 | sí |  | → mes_work_orders.work_order_id |
| kpi_date | timestamptz | sí |  |  |
| availability | numeric | sí |  |  |
| peroformance | numeric | sí |  |  |
| quality | numeric | sí |  |  |
| me | numeric | sí |  |  |
| mtta | numeric | sí |  |  |
| mtbf | numeric | sí |  |  |
| mttr | numeric | sí |  |  |

Índices: `idx_kpis_machine`, `idx_kpis_work_order`

## `mes_mcp_tokens` · 0 filas (creada 2026-12-10)

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| token_id | int4 | no | nextval('mes_mcp_tokens_token_id_seq'… | PK |
| user_id | int4 | no |  | → mes_users.user_id |
| company_id | int4 | no |  | → mes_companies.company_id |
| name | varchar | no |  |  |
| token_hash | bpchar | no |  | UNIQUE |
| prefix | varchar | no |  |  |
| created_at | timestamptz | no | now() |  |
| expires_at | timestamptz | sí |  |  |
| last_used_at | timestamptz | sí |  |  |
| revoked_at | timestamptz | sí |  |  |
| calls_day | date | sí |  | (2026-12-11) día de `calls_count`, hora de México |
| calls_count | int4 | no | 0 | consultas de ese día |
| daily_limit | int4 | sí |  | límite propio; NULL = `MCP_DAILY_LIMIT` de la empresa o 200 |

Índices: `mes_mcp_tokens_token_hash_key`, `idx_mcp_tokens_user`, `idx_mcp_tokens_company`

## `mes_machines` · ~119 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| machine_id | int4 | no | nextval('mes_machines_machine_id_seq'… | PK |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| code | text | sí |  |  |
| name | text | sí |  |  |
| class | text | sí |  |  |
| token | text | sí |  |  |
| work_center_id | int4 | sí |  | → mes_work_centers.work_center_id |
| status | text | sí |  |  |
| is_active | text | sí | 'Y'::text |  |

Índices: `idx_machines_organization`

## `mes_organizations` · ~7 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| organization_id | int4 | no | nextval('mes_organizations_organizati… | PK |
| company_id | int4 | sí |  | → mes_companies.company_id |
| code | text | sí |  |  |
| name | text | sí |  |  |
| location | text | sí |  |  |
| work_method | text | sí |  |  |
| bu_id | int8 | sí |  |  |
| coordinates | text | sí |  |  |
| dashboard_settings | jsonb | no | '{}'::jsonb |  |

Índices: `idx_organizations_company`

## `mes_resources` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| resource_id | int4 | no | nextval('mes_resources_resource_id_se… | PK |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| code | text | sí |  |  |
| name | text | sí |  |  |
| type | text | sí |  |  |
| class | text | sí |  |  |

Índices: `idx_resources_organization`

## `mes_sensor_data` · ~2155140 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| sensor_data_id | int8 | no | nextval('mes_sensor_data_sensor_data_… | PK |
| sensor_id | int4 | sí |  | → mes_sensors.sensor_id |
| value | numeric | sí |  |  |
| comment | text | sí |  |  |
| date_time | timestamptz | sí | CURRENT_TIMESTAMP |  |

Índices: `idx_sensor_data_historical`, `idx_sensor_data_sensor`, `idx_sensor_data_sensor_datetime`, `idx_sensor_data_sensor_time`

## `mes_sensors` · ~165 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| sensor_id | int4 | no | nextval('mes_sensors_sensor_id_seq'::… | PK |
| name | text | sí |  |  |
| var | text | sí |  |  |
| icon | text | sí |  |  |
| machine_id | int4 | sí |  | → mes_machines.machine_id |
| created_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| created_by | text | sí |  |  |
| updated_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| updated_by | text | sí |  |  |
| formula | text | sí |  |  |

Índices: `idx_sensors_machine`

## `mes_settings` · ~14 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| setting_id | int4 | no | nextval('mes_settings_setting_id_seq'… | PK |
| company_id | int4 | sí |  | → mes_companies.company_id |
| name | text | sí |  |  |
| value | text | sí |  |  |
| description | text | sí |  |  |
| type | text | sí |  |  |
| status | text | sí |  |  |
| enabled_flag | bpchar | sí |  |  |
| created_by | text | sí |  |  |
| created_date | timestamptz | sí | CURRENT_TIMESTAMP |  |
| updated_by | text | sí |  |  |
| updated_date | timestamptz | sí | CURRENT_TIMESTAMP |  |

Índices: `idx_settings_company`

## `mes_shifts` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| shift_id | int4 | no | nextval('mes_shifts_shift_id_seq'::re… | PK |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| name | text | sí |  |  |
| start_time | time | sí |  |  |
| end_time | time | sí |  |  |
| duration | int2 | sí |  |  |
| enabled_flag | bpchar | sí |  |  |

Índices: `idx_shifts_org_enabled`

## `mes_user_push_tokens` · ~8 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| id | int4 | no | nextval('user_push_tokens_id_seq'::re… | PK |
| user_id | int4 | no | nextval('user_push_tokens_user_id_seq… |  |
| token | text | no |  |  |
| created_at | timestamp | sí | now() |  |
| updated_at | timestamp | sí |  |  |
| model | text | sí |  |  |

Índices: `user_push_tokens_token_key`

## `mes_users` · ~18 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| user_id | int4 | no | nextval('mes_users_user_id_seq'::regc… | PK |
| role | text | sí |  |  |
| name | text | sí |  |  |
| type | text | sí |  |  |
| password | text | sí |  |  |
| email | text | sí |  |  |
| level | int2 | sí |  |  |
| rfid | int4 | sí |  |  |
| enabled_flag | bpchar | sí |  |  |

## `mes_users_org` · ~57 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| user_org_id | int4 | no | nextval('mes_users_org_user_org_id_se… | PK |
| user_id | int4 | sí |  | → mes_users.user_id |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |

Índices: `idx_users_org_organization`, `idx_users_org_user`, `idx_users_org_user_org`

## `mes_verification_codes` · ~1 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| id | int4 | no | nextval('mes_verification_codes_id_se… | PK |
| code | text | no |  |  |
| company_id | int4 | sí |  |  |
| enabled_flag | text | no | 'Y'::text |  |
| used_date | timestamptz | sí |  |  |
| created_date | timestamptz | sí |  |  |

## `mes_work_centers` · ~0 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| work_center_id | int4 | no | nextval('mes_work_centers_work_center… | PK |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| work_center_code | text | sí |  |  |
| work_center_name | text | sí |  |  |
| work_area_code | text | sí |  |  |
| work_area_name | text | sí |  |  |
| fusion_id | text | sí |  |  |

## `mes_work_dispatch` · ~9 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| work_dispatch_id | int8 | no | nextval('mes_work_dispatch_work_dispa… | PK |
| work_order_id | int8 | no |  | → mes_work_orders.work_order_id |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| work_execution_ids | jsonb | no | '[]'::jsonb |  |
| status | text | no | 'SUCCESS'::text |  |
| errors_count | int2 | no | 0 |  |
| errors_by_payload | jsonb | sí |  |  |
| request_payload | jsonb | no |  |  |
| created_date | timestamptz | no | now() |  |
| created_by | int4 | sí |  | → mes_users.user_id |
| updated_date | timestamptz | no | now() |  |

Índices: `idx_dispatch_errors`, `idx_dispatch_executions`, `idx_dispatch_status`, `idx_dispatch_work_order`

## `mes_work_execution` · ~88 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| work_execution_id | int8 | no | nextval('mes_work_execution_work_exec… | PK |
| work_order_id | int8 | sí |  | → mes_work_orders.work_order_id |
| execution_date | timestamptz | sí |  |  |
| number | text | sí |  |  |
| ready | numeric | sí |  |  |
| scrap | numeric | sí |  |  |
| reject | numeric | sí |  |  |
| tare | numeric | sí |  |  |
| container | numeric | sí |  |  |
| status | int2 | sí |  |  |

Índices: `idx_execution_status_date`, `idx_execution_wo_status0_covering`, `idx_work_execution_work_order`

## `mes_work_orders` · ~119 filas

| Columna | Tipo | Null | Default | Clave |
|---|---|---|---|---|
| work_order_id | int8 | no | nextval('mes_work_orders_work_order_i… | PK |
| organization_id | int4 | sí |  | → mes_organizations.organization_id |
| machine_id | int4 | sí |  | → mes_machines.machine_id |
| item_id | int8 | sí |  | → mes_items.item_id |
| work_definition_id | int8 | sí |  |  |
| work_order_number | text | sí |  |  |
| planned_quantity | numeric | sí |  |  |
| dispatched_quantity | numeric | sí |  |  |
| completed_quantity | numeric | sí |  |  |
| status | text | sí |  |  |
| start_date | timestamptz | sí |  |  |
| end_date | timestamptz | sí |  |  |
| type | bpchar | sí |  |  |
| dispatch_pending | numeric | sí |  |  |
| scrap_quantity | numeric | sí |  |  |
| scrap_pending | numeric | sí |  |  |
| reject_quantity | numeric | sí |  |  |
| reject_pending | numeric | sí |  |  |
| campaign_id | int4 | sí |  | → mes_campaigns.campaign_id |
| sequence | int2 | sí |  |  |
| lot_number | text | sí |  |  |

Índices: `idx_work_orders_item`, `idx_work_orders_machine`, `idx_work_orders_org`, `idx_work_orders_org_dispatch_pending`, `idx_work_orders_organization`, `idx_work_orders_status`

## Consulta para ver la estructura (solo lectura)

Pega esto en la consola SQL de Render (o `psql`) para comparar otra BD con este documento:

```sql
SELECT c.table_name, c.column_name, c.udt_name, c.is_nullable, c.column_default
FROM information_schema.columns c
WHERE c.table_schema = 'public'
ORDER BY c.table_name, c.ordinal_position;
```
