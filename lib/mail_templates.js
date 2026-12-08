// Plantillas de correo (2026-12-05). Puro: sin BD ni SMTP. Una sola maqueta HTML (tablas + estilos en línea,
// se adapta al móvil) y la redacción por clave. La redacción se puede cambiar por compañía en `mes_email_templates`.
// Variables: {{nombre}} en asunto, título, cuerpo y botón. Las desconocidas quedan vacías.

const DEFAULTS = {
    alert_new: {
        name: 'Paro nuevo (andón)', accent: '#dc2626',
        subject: 'Paro en {{machine}}',
        title: 'Paro en {{machine}}',
        body: 'Falla: {{failure}}\nOrganización: {{organization}}\nInicio: {{date}}\n\nAtiéndela lo antes posible.',
        button: 'Ver alertas', link: '{{app_url}}/alerts',
        vars: ['machine', 'failure', 'organization', 'date', 'alert_id', 'app_url'],
    },
    alert_repaired: {
        name: 'Paro resuelto (andón)', accent: '#16a34a',
        subject: 'Resuelto: {{machine}}',
        title: '{{machine}} volvió a operar',
        body: 'Falla: {{failure}}\nOrganización: {{organization}}\nFin: {{date}}',
        button: 'Ver alertas', link: '{{app_url}}/alerts',
        vars: ['machine', 'failure', 'organization', 'date', 'alert_id', 'app_url'],
    },
    event_fired: {
        name: 'Evento IoT activado', accent: '#d97706',
        subject: '{{rule}}: {{sensor}} = {{value}}',
        title: '{{rule}}',
        body: 'Dispositivo: {{device}}\nVariable: {{sensor}}\nValor: {{value}} {{unit}}\nCondición: {{condition}}\nHora: {{date}}',
        button: 'Ver eventos', link: '{{app_url}}/events',
        vars: ['rule', 'device', 'sensor', 'value', 'unit', 'condition', 'date', 'app_url'],
    },
    event_recovered: {
        name: 'Evento IoT normalizado', accent: '#16a34a',
        subject: 'Normal: {{rule}}',
        title: '{{rule}} volvió a la normalidad',
        body: 'Dispositivo: {{device}}\nVariable: {{sensor}}\nValor: {{value}} {{unit}}\nHora: {{date}}',
        button: 'Ver eventos', link: '{{app_url}}/events',
        vars: ['rule', 'device', 'sensor', 'value', 'unit', 'date', 'app_url'],
    },
    password_reset: {
        name: 'Restablecer contraseña', accent: '#2563eb',
        subject: 'Restablece tu contraseña',
        title: 'Restablece tu contraseña',
        body: 'Hola {{name}}:\n\nPediste cambiar tu contraseña. El enlace vale {{minutes}} minutos y solo se usa una vez.\n\nSi no fuiste tú, ignora este correo.',
        button: 'Cambiar contraseña', link: '{{link}}',
        vars: ['name', 'link', 'minutes'],
    },
    user_invite: {
        name: 'Invitación de usuario', accent: '#2563eb',
        subject: 'Tu acceso a {{company}}',
        title: 'Bienvenido, {{name}}',
        body: 'Te dieron acceso a {{company}}.\n\nCrea tu contraseña con el botón. El enlace vale {{hours}} horas.',
        button: 'Crear contraseña', link: '{{link}}',
        vars: ['name', 'company', 'link', 'hours'],
    },
    // Solicitudes de acceso (2026-12-08). `platform`: son de la plataforma, no se editan por compañía.
    access_request_confirm: {
        name: 'Solicitud de acceso: confirmar correo', accent: '#2563eb', platform: true,
        subject: 'Confirma tu solicitud de acceso',
        title: 'Confirma tu correo',
        body: 'Hola {{name}}:\n\nRecibimos tu solicitud de acceso para {{company}}. Confirma tu correo con el botón; el enlace vale {{hours}} horas.\n\nDespués la revisaremos y te avisaremos por correo.\n\nSi no fuiste tú, ignora este correo.',
        button: 'Confirmar correo', link: '{{link}}',
        vars: ['name', 'company', 'link', 'hours'],
    },
    access_request_new: {
        name: 'Solicitud de acceso nueva (plataforma)', accent: '#7c3aed', platform: true,
        subject: 'Solicitud de acceso: {{company}}',
        title: 'Nueva solicitud de acceso',
        body: 'Nombre: {{name}}\nCorreo: {{email}}\nTeléfono: {{phone}}\nEmpresa: {{company}}\nOrganización: {{organization}}\nComentario: {{notes}}\n\nApruébala o recházala en la app.',
        button: 'Revisar solicitud', link: '{{app_url}}/settings/access-requests',
        vars: ['name', 'email', 'phone', 'company', 'organization', 'notes', 'app_url'],
    },
    access_request_rejected: {
        name: 'Solicitud de acceso rechazada', accent: '#64748b', platform: true,
        subject: 'Tu solicitud de acceso',
        title: 'Solicitud no aprobada',
        body: 'Hola {{name}}:\n\nPor ahora no podemos darte acceso a la plataforma.\n\n{{reason}}',
        button: '', link: '',
        vars: ['name', 'reason'],
    },
};

const KEYS = Object.keys(DEFAULTS);
const FIELDS = ['subject', 'title', 'body', 'button', 'accent'];

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fill = (text, vars, map = (v) => v) => String(text ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => map(vars && vars[k] != null ? String(vars[k]) : ''));
const cleanAccent = (c, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? c : fallback);
const safeLink = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? u : '');

/** Redacción final de una clave: los valores por omisión + lo guardado (solo campos conocidos y no vacíos). */
function mergeTemplate(key, override) {
    const base = DEFAULTS[key];
    if (!base) return null;
    const t = { key, ...base };
    for (const f of FIELDS) {
        const v = override && override[f];
        if (typeof v === 'string' && v.trim()) t[f] = f === 'accent' ? cleanAccent(v.trim(), base.accent) : v.slice(0, f === 'body' ? 4000 : 200);
    }
    return t;
}

/** Valida lo que llega para guardar; devuelve solo campos válidos (o lanza Error con mensaje corto). */
function cleanOverride(key, raw) {
    if (!DEFAULTS[key] || DEFAULTS[key].platform) throw new Error('Plantilla desconocida');
    const out = {};
    for (const f of FIELDS) {
        if (raw == null || raw[f] == null) continue;
        const v = String(raw[f]).trim();
        if (f === 'accent') { if (v && !/^#[0-9a-fA-F]{6}$/.test(v)) throw new Error('Color no válido (usa #RRGGBB)'); out[f] = v || null; continue; }
        if (v.length > (f === 'body' ? 4000 : 200)) throw new Error('Texto demasiado largo');
        out[f] = v || null;
    }
    return out;
}

/** → { subject, html, text }. `brand`: nombre que firma el correo. */
function renderEmail(tpl, vars = {}, brand = 'MES') {
    const accent = cleanAccent(tpl.accent, '#2563eb');
    const subject = fill(tpl.subject, vars).replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const title = fill(tpl.title, vars).trim();
    const body = fill(tpl.body, vars).trim();
    const button = fill(tpl.button, vars).trim();
    const link = safeLink(fill(tpl.link, vars).trim());
    const paragraphs = body.split(/\n{2,}/).map(p =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#334155;">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
    const btn = link && button ? `
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 6px;"><tr>
          <td style="border-radius:10px;background:${accent};">
            <a href="${esc(link)}" style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${esc(button)}</a>
          </td></tr></table>
        <p style="margin:10px 0 0;font-size:12px;line-height:1.5;color:#94a3b8;word-break:break-all;">Si el botón no abre: ${esc(link)}</p>` : '';
    const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;"><tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr><td style="height:6px;background:${accent};font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td style="padding:26px 28px 6px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${accent};">${esc(brand)}</p>
      <h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;color:#0f172a;">${esc(title)}</h1>
      ${paragraphs}${btn}
    </td></tr>
    <tr><td style="padding:18px 28px 22px;border-top:1px solid #e2e8f0;">
      <p style="margin:0;font-size:12px;line-height:1.5;color:#94a3b8;">Mensaje automático de ${esc(brand)}. No respondas a este correo.</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
    const text = [title, '', body, link && button ? `\n${button}: ${link}` : ''].join('\n').trim();
    return { subject, html, text };
}

/** Valores de ejemplo para la vista previa. */
function sampleVars(key) {
    const s = {
        machine: 'Ensacadora 3', failure: 'Banda rota', organization: 'Planta Norte', date: '05/12/2026 10:42', alert_id: 123,
        rule: 'Temperatura alta', device: 'Horno 1', sensor: 'Temperatura', value: '87.5', unit: '°C', condition: '> 80',
        name: 'Ana', company: 'Mi empresa', minutes: 60, hours: 72, link: 'https://ejemplo.com/reset-password/abc', app_url: 'https://ejemplo.com',
        email: 'ana@ejemplo.com', phone: '722 000 0000', organization: 'Planta 1', notes: 'Queremos monitorear 3 líneas.', reason: 'Gracias por tu interés.',
    };
    const out = {};
    for (const v of (DEFAULTS[key]?.vars || [])) out[v] = s[v];
    return out;
}

module.exports = { DEFAULTS, KEYS, FIELDS, mergeTemplate, cleanOverride, renderEmail, sampleVars, esc };
