# Documentación — iot-services-rd (backend)

Backend Node/Express del MES. Frontend en el repo `mes` (docs en `../../mes/docs/`).

| Archivo | Contenido |
|---|---|
| [api.md](api.md) | Endpoints REST por módulo, WebSocket y MQTT |
| [base-de-datos.md](base-de-datos.md) | Tablas, relaciones, índices, pendientes de aplicar |
| [bitacora-bd.md](bitacora-bd.md) | **Bitácora**: cada consulta, cambio de esquema o de datos hecho en la BD |
| [esquema-bd.md](esquema-bd.md) | Esquema **real** leído de la BD (columnas, tipos, FKs, índices) + consulta para regenerarlo |
| [correos-y-acceso.md](correos-y-acceso.md) | Correos (plantillas, SMTP, quién recibe), notificaciones, contraseñas por enlace y **lo que hay que configurar** |
| [CHANGELOG.md](CHANGELOG.md) | Bitácora de cambios del backend |
| [pendientes.md](pendientes.md) | Pendientes anotados para resolver después |
| `../../mes/docs/arquitectura-general.md` | Visión completa del sistema |
| `../../mes/docs/plan-dashboards.md` | Plan de acción de dashboards (incluye cambios de back) |

`CLAUDE.md` (raíz) tiene las convenciones del repo: envelope de respuesta, auth/440, handlers compartidos HTTP/MQTT, typos que no se deben renombrar.

## Convención para documentar cambios

1. Cada cambio relevante → entrada en `CHANGELOG.md` (fecha, qué, por qué, archivos).
2. Si cambia un endpoint o tabla → actualizar `api.md` / `base-de-datos.md` en el mismo commit.
3. Toda operación hecha contra la BD (lecturas de diagnóstico, DDL, datos) → entrada en `bitacora-bd.md`.
3. Cambios de esquema → además dejar el SQL en `assets/db/` y anotar si ya se aplicó en Render.
4. Nada de secretos en docs.
