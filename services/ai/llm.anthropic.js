/**
 * Claude (Anthropic) como proveedor del asistente (2026-12-07).
 *
 * El resto de proveedores hablan el formato OpenAI por fetch (llm.client.js).
 * Claude va por su SDK oficial y la Messages API; este archivo solo traduce en
 * las dos direcciones para que el agente y el generador de tableros no cambien:
 *
 *   entrada   mensajes {role, content, tool_calls} + tools estilo OpenAI
 *   salida    { message: {role, content, tool_calls}, finishReason, usage }
 *
 * Cosas que NO se mandan a proposito: temperature (los modelos actuales la
 * rechazan con 400) y thinking (se deja el modo por defecto del modelo).
 */
const Anthropic = require('@anthropic-ai/sdk');

const TIEMPO_LIMITE_MS = Number(process.env.ANTHROPIC_TIMEOUT_MS || 110000);
// Los modelos actuales piensan antes de contestar y eso tambien cuenta en
// max_tokens: un tope chico se lo come el razonamiento y la respuesta sale
// cortada. 16000 es lo recomendado para peticiones sin streaming.
const MIN_TOKENS = 16000;
// Modelos donde un filtro de seguridad puede declinar la peticion: se les
// activa el respaldo del lado del servidor para que conteste otro modelo.
const CON_RESPALDO = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** Mensajes estilo OpenAI -> { system, messages } de la Messages API. */
function traducirMensajes(mensajes) {
    const system = [];
    const out = [];
    const empujar = (role, bloques) => {
        const ultimo = out[out.length - 1];
        if (ultimo && ultimo.role === role) ultimo.content.push(...bloques);
        else out.push({ role, content: [...bloques] });
    };
    for (const m of mensajes) {
        if (m.role === 'system') {
            if (m.content) system.push(String(m.content));
        } else if (m.role === 'tool') {
            empujar('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content ?? '') }]);
        } else if (m.role === 'assistant') {
            const llamadas = m.tool_calls || [];
            if (Array.isArray(m._anthropic)) {
                // El turno tal cual lo mando Claude (con sus bloques de
                // razonamiento), menos las tools que el agente recorto.
                const vivas = new Set(llamadas.map((l) => l.id));
                empujar('assistant', m._anthropic.filter((b) => b.type !== 'tool_use' || vivas.has(b.id)));
                continue;
            }
            const bloques = [];
            if (m.content) bloques.push({ type: 'text', text: String(m.content) });
            for (const l of llamadas) {
                let input = {};
                try { input = JSON.parse(l.function?.arguments || '{}'); } catch { input = {}; }
                bloques.push({ type: 'tool_use', id: l.id, name: l.function?.name, input });
            }
            if (bloques.length) empujar('assistant', bloques);
        } else if (m.content) {
            empujar('user', [{ type: 'text', text: String(m.content) }]);
        }
    }
    return { system: system.join('\n\n'), messages: out };
}

const traducirTools = (tools) => (tools || []).map((t) => ({
    name: t.function.name,
    description: t.function.description || '',
    input_schema: t.function.parameters || { type: 'object', properties: {} },
}));

/**
 * Una vuelta de conversacion con Claude, con la misma firma que llm.client.chat.
 * `url` llega YA validada (anti-SSRF) por quien llama.
 */
async function chat({ url, apiKey, model, messages, tools, maxTokens, signal }) {
    const client = new Anthropic({ apiKey, baseURL: String(url).replace(/\/$/, ''), maxRetries: 1, timeout: TIEMPO_LIMITE_MS });
    const t = traducirMensajes(messages);
    const cuerpo = {
        model,
        max_tokens: Math.max(Number(maxTokens) || 0, MIN_TOKENS),
        messages: t.messages,
    };
    if (t.system) cuerpo.system = t.system;
    if (tools && tools.length) cuerpo.tools = traducirTools(tools);

    const r = CON_RESPALDO.has(model)
        ? await client.beta.messages.create({ ...cuerpo, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : await client.messages.create(cuerpo, { signal });

    const texto = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const llamadas = r.content.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
    }));
    const message = { role: 'assistant', content: texto, _anthropic: r.content };
    if (llamadas.length) message.tool_calls = llamadas;
    return {
        message,
        finishReason: r.stop_reason,
        usage: { prompt_tokens: r.usage?.input_tokens || 0, completion_tokens: r.usage?.output_tokens || 0 },
    };
}

module.exports = { chat, traducirMensajes, traducirTools, Anthropic };
