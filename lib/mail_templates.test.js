// Pruebas de lib/mail_templates.js: `node lib/mail_templates.test.js`
const assert = require('assert');
const { DEFAULTS, KEYS, mergeTemplate, cleanOverride, renderEmail, sampleVars } = require('./mail_templates');

// todas las claves rinden con sus datos de ejemplo, sin llaves sueltas
for (const k of KEYS) {
    const r = renderEmail(mergeTemplate(k), sampleVars(k), 'Marca');
    assert.ok(r.subject && r.html.includes('<h1') && r.text, k);
    assert.ok(!/\{\{/.test(r.subject + r.html + r.text), k + ': quedaron llaves');
}

// lo guardado pisa solo campos conocidos y no vacíos
const t = mergeTemplate('alert_new', { subject: 'ALTO {{machine}}', body: '', accent: 'rojo', link: 'http://malo', otro: 1 });
assert.strictEqual(t.subject, 'ALTO {{machine}}');
assert.strictEqual(t.body, DEFAULTS.alert_new.body);
assert.strictEqual(t.accent, DEFAULTS.alert_new.accent);
assert.strictEqual(t.link, DEFAULTS.alert_new.link);
assert.strictEqual(mergeTemplate('nope'), null);

// el contenido se escapa; el asunto no lleva saltos
const x = renderEmail(mergeTemplate('alert_new'), { machine: '<b>M1</b>\nX', failure: '"a"&b', app_url: 'https://a.mx' });
assert.ok(x.html.includes('&lt;b&gt;M1&lt;/b&gt;'));
assert.ok(!x.html.includes('<b>M1</b>'));
assert.ok(!/[\r\n]/.test(x.subject));
assert.ok(x.html.includes('href="https://a.mx/alerts"'));

// enlace no http(s): sin botón
const y = renderEmail(mergeTemplate('password_reset'), { name: 'A', link: 'javascript:alert(1)', minutes: 60 });
assert.ok(!y.html.includes('<a '));

// validación al guardar
assert.deepStrictEqual(cleanOverride('alert_new', { subject: ' Hola ', accent: '#ff0000', x: 1 }), { subject: 'Hola', accent: '#ff0000' });
assert.deepStrictEqual(cleanOverride('alert_new', { body: '' }), { body: null });
assert.throws(() => cleanOverride('alert_new', { accent: 'red' }));
assert.throws(() => cleanOverride('zzz', {}));
assert.throws(() => cleanOverride('alert_new', { subject: 'a'.repeat(201) }));

console.log('mail_templates: TODO OK');
