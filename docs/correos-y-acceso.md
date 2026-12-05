# Correos, avisos y acceso por enlace

Cómo salen los correos y las notificaciones, quién los recibe, y qué hay que configurar. (2026-12-05)

## Lo que tienes que proporcionar

Variables de entorno del backend (en Render → *Environment*, y en tu `.env` local). Sin secretos en el repo.

| Variable | Para qué | Valor |
|---|---|---|
| `SMTP_HOST` | Servidor de salida | `smtp.gmail.com` |
| `SMTP_PORT` | Puerto | **`465`** (con `SMTP_SECURE=true`) o `587` (con `SMTP_SECURE=false`). **Hoy está en `87`: por eso no sale ningún correo.** |
| `SMTP_SECURE` | TLS directo | `true` con 465, `false` con 587 |
| `SMTP_USER` | Cuenta que envía | el correo de Google |
| `SMTP_PASS` | Contraseña | una **contraseña de aplicación** de Google (16 letras), no la de la cuenta |
| `APP_URL` | Dirección pública de la app | p. ej. `https://tu-app.com` (sin `/` final). La usan los enlaces de los correos. Si falta, se usa el origen de la petición (no sirve para los correos de paros, que nacen del equipo). |
| `MAIL_BRAND` | Nombre que firma | opcional; por omisión `MES` |
| `MAIL_FROM` | Remitente visible | opcional; por omisión `SMTP_USER` |
| `MAIL_TZ` | Zona horaria de las fechas | opcional; por omisión `America/Mexico_City` |

Contraseña de aplicación de Google: cuenta de Google → Seguridad → activar **Verificación en dos pasos** → *Contraseñas de aplicaciones* → crear una («Correo») → copiar las 16 letras en `SMTP_PASS`. Con Google Workspace el administrador debe permitirlas. Límite aproximado: 500 correos al día (2 000 con Workspace); para más volumen conviene un servicio de envío (SES, SendGrid, Resend), que usa las mismas variables SMTP.

Para las notificaciones del móvil ya están las variables `FIREBASE_*`. No hace falta nada nuevo.

En cada compañía, los avisos de paros se encienden con los ajustes `PUSH_FLAG` y `EMAIL_FLAG` (`mes_settings`, valor `true`).

## Quién recibe qué

| Aviso | Lo reciben | Canal |
|---|---|---|
| Paro nuevo / resuelto (andón) | Usuarios **activos** de la organización cuyo rol tiene el área **Eventos** (ver o más): Andón, Administrador, Super Administrador y los roles propios que la incluyan. Visualizador no. | Notificación al móvil (`PUSH_FLAG`) y correo (`EMAIL_FLAG`) |
| Evento IoT (regla de sensor) | Los destinatarios escritos en la regla (aunque no tengan el rol). | Correo (lo envía `rule_engine.js`) |
| Restablecer contraseña / invitación | Solo el usuario | Correo |

Antes los paros llegaban a **toda** la organización. La lista sale de `alertRecipients(organizationId)` en `services/email/mailer.js` (la usan el correo y la notificación).

### Agrupar eventos IoT y andón

Hoy son dos caminos: andón (`mes_alerts`, botón o equipo) y eventos IoT (`mes_event_*`, reglas sobre sensores). Para no duplicar:

1. **Mismo envío**: que `rule_engine.js` use `sendTemplate({ key: 'event_fired' | 'event_recovered', companyId, to, vars })`. Las dos plantillas ya existen y se editan igual que las de paros.
2. **Mismos destinatarios por rol**: en la regla, una casilla «Avisar también a quienes atienden andón» que sume `alertRecipients(org)` a la lista escrita.
3. **Un solo historial** (más adelante): que una regla pueda **abrir una alerta de andón** (falla y máquina elegidas en la regla). Así el paro detectado por sensor entra a KPIs, se atiende y se cierra igual que uno manual, y solo avisa una vez.

No se tocó el motor de eventos (está en trabajo aparte); quedan listas las piezas 1 y 2.

## Plantillas de correo (redacción editable)

Una sola maqueta HTML (se adapta al móvil, estilos en línea) en `lib/mail_templates.js`, con seis redacciones:

`alert_new` · `alert_repaired` · `event_fired` · `event_recovered` · `password_reset` · `user_invite`

Cada una tiene asunto, título, cuerpo, texto del botón y color. Se cambian **por compañía** en la tabla `mes_email_templates` (campo vacío = el texto de omisión). Variables entre llaves dobles, p. ej. `Paro en {{machine}}`.

- `GET /email-templates` — lista con la redacción vigente y las variables de cada una.
- `PUT /email-templates/:key` — guarda `{ subject, title, body, button, accent }`.
- `DELETE /email-templates/:key` — vuelve a la de omisión.
- `POST /email-templates/:key/preview` — devuelve el HTML con datos de ejemplo; con `{ "send": true }` manda la versión guardada a tu correo.

Todas piden sesión y permiso de administrar usuarios. En la app se editan en **Usuarios → Correos** (texto, datos insertables, vista previa y «Enviarme prueba»).

## Contraseñas por enlace

- **Olvidé mi contraseña** (login): `POST /auth/forgot-password { email }`. Siempre responde lo mismo, exista o no el correo. Manda un enlace `APP_URL/reset-password/<token>` que vale **60 minutos** y un solo uso.
- **Usuario nuevo sin contraseña**: en Usuarios, dejar la contraseña vacía. Se crea con una contraseña aleatoria que nadie conoce y se le manda una **invitación** (enlace de 72 horas) para que cree la suya. Si el correo no está configurado, el servidor pide contraseña como antes.
- **Reenviar enlace**: al editar un usuario, «Enviarle un enlace para cambiarla» (`POST /users/:id/invite`).
- `GET /auth/reset-password/:token` revisa el enlace; `POST /auth/reset-password { token, password }` guarda (mínimo 8 caracteres; la contraseña viaja en base64 como en el login y se guarda su hash).

Seguridad: en `mes_password_resets` solo se guarda el **hash** del token; pedir uno nuevo anula los anteriores; 5 solicitudes por correo o IP cada 15 minutos.

## Notificaciones en el móvil

Las envía Firebase (`services/iot/notifications.js`) con `notification` + `data.route = /alerts` y el canal `alerts_channel`, así que el sistema las muestra con la app cerrada o en segundo plano. Cada alerta usa la misma etiqueta (`alert_<id>`): «resuelta» reemplaza a «nueva» en lugar de apilarse. Los tokens inválidos se borran solos.

No se pudo probar en un teléfono desde aquí. Para revisarlo: entrar a la app en el móvil (registra el token), cerrar la app, provocar un paro y confirmar que llega y que al tocarla abre Alertas.

## A futuro: entrar con Google (u otra red)

1. Crear un cliente OAuth en Google Cloud (tipo Web; orígenes = `APP_URL`). Proporcionar `GOOGLE_CLIENT_ID`.
2. Front: botón «Continuar con Google» (Google Identity Services en web; en el móvil un plugin de Capacitor para inicio con Google). Devuelve un *ID token*.
3. Back: `POST /auth/google { credential }` → verificar el token con la librería oficial (`google-auth-library`, comprobando `aud` = `GOOGLE_CLIENT_ID` y `email_verified`) → buscar el usuario por correo → si existe y está activo, emitir el mismo JWT del login.
4. **No crear cuentas solas**: solo entra quien ya fue dado de alta (o invitado) por un administrador; así los permisos siguen en la app.
5. Opcional: columna `mes_users.google_sub` para atar la cuenta al identificador de Google y no solo al correo.

Microsoft (Entra ID) sigue el mismo esquema con su propio cliente. Con esto la invitación podría ofrecer «Entrar con Google» y no pedir contraseña.
