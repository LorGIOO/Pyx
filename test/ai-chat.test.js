// @vitest-environment jsdom
// The chat against servers that behave as the real ones do, faults included.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runTurn, fit } from '../js/ai/chat.js';
import { toOllama, answerReader, explainError } from '../js/ai/transport.js';
import { registerTool } from '../js/mcp/tools.js';

const stream = (type, lines, cut) => new Response(new ReadableStream({
  start(c) {
    const bytes = new TextEncoder().encode(lines.join('\n'));
    for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5)); // characters and lines cut anywhere
    if (!cut) c.close();
  },
}), { status: 200, headers: { 'content-type': type } });
const sse = (...deltas) => stream('text/event-stream', [...deltas.map((d) => `data: ${JSON.stringify(d.error ? d : { choices: [{ delta: d, finish_reason: d.finish }] })}\n`), 'data: [DONE]']);
const fail = (status, message) => new Response(JSON.stringify({ error: { message } }), { status, headers: { 'content-type': 'application/json' } });
const callOf = (name, args, extra) => ({ tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(args) }, ...extra }] });

let bodies, seen, log;
/** Each answer in turn; the last one for whatever comes after. */
const serve = (...answers) => {
  global.fetch = vi.fn(async (url, opt) => {
    bodies.push({ url, ...JSON.parse(opt.body) });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    return typeof a === 'function' ? a(opt) : a;
  });
};
const cb = {
  onText: (x) => log.push(x), onTool: (e) => log.push(`${e.name}:${e.state}`),
  onNoTools: () => log.push('sin herramientas'), onNote: (x) => log.push(x),
};
const turn = (messages, more) => runTurn({ base: 'https://x.test/v1/', model: 'm', messages, name: 'IA', cb, ...more });
const user = () => [{ role: 'user', content: 'hola' }];
const roles = (ms) => ms.map((m) => m.role).join(' ');

beforeEach(() => {
  bodies = []; seen = []; log = [];
  registerTool({ name: 'eco', description: 'x', inputSchema: { type: 'object', properties: { v: { type: 'integer' } }, required: ['v'] }, run: async (a, who) => { seen.push([a, who.name]); return [{ type: 'text', text: `eco ${a.v}` }]; } });
  registerTool({ name: 'eterna', description: 'x', inputSchema: { type: 'object' }, run: () => new Promise(() => {}) });
});

describe('a turn', () => {
  it('streams text, runs the tools it calls and answers again', async () => {
    serve(
      sse({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'eco', arguments: '{"v":' } }] }, { tool_calls: [{ index: 0, function: { arguments: '"7"}' } }] }),
      sse({ content: 'Lis' }, { content: 'to, señor' }),
    );
    const ms = user();
    await turn(ms);
    expect(seen).toEqual([[{ v: 7 }, 'IA']]); // «"7"» is what small models write
    expect(log).toEqual(['eco:run', 'eco:ok', 'Lis', 'Listo, señor']);
    expect(roles(ms)).toBe('user assistant tool assistant');
    expect(ms[2].content).toBe('eco 7');
    expect(bodies[0].url).toBe('https://x.test/v1/chat/completions');
  });

  it('several calls that share an index, or have none, stay apart', async () => {
    const f = (v) => ({ name: 'eco', arguments: `{"v":${v}}` });
    serve(sse({ tool_calls: [{ index: 0, id: 'a', function: f(1) }, { index: 0, id: 'b', function: f(2) }] }, { tool_calls: [{ function: f(3) }] }), sse({ content: 'ya' }));
    const ms = user();
    await turn(ms);
    expect(seen.map(([a]) => a.v)).toEqual([1, 2, 3]);
    expect(new Set(ms[1].tool_calls.map((c) => c.id)).size).toBe(3);
  });

  it('gives Gemini its signature back, and a reasoning model what it thought, only during the turn', async () => {
    serve(sse({ reasoning_content: 'mmm' }, callOf('eco', { v: 1 }, { extra_content: { google: { thought_signature: 'F' } } })), sse({ content: 'ya' }));
    const ms = user();
    await turn(ms);
    expect(bodies[1].messages[1]).toMatchObject({ reasoning_content: 'mmm', tool_calls: [{ extra_content: { google: { thought_signature: 'F' } } }] });
    serve(sse({ content: 'otra' }));
    ms.push({ role: 'user', content: 'y' });
    await turn(ms);
    expect(JSON.stringify(bodies.at(-1).messages)).not.toContain('mmm');
  });

  it('a wrong call is explained to the model, which can correct it', async () => {
    serve(sse({ tool_calls: [{ index: 0, id: 'c', function: { name: 'eco', arguments: '{"v": 1' } }] }), sse(callOf('eco', {})), sse(callOf('nada', {})), sse({ content: 'me rindo' }));
    const ms = user();
    await turn(ms);
    expect(seen).toEqual([]);
    const said = ms.filter((m) => m.role === 'tool').map((m) => m.content);
    expect(said[0]).toMatch(/JSON válido/);
    expect(said[1]).toMatch(/falta «v»/);
    expect(said[2]).toMatch(/desconocida.*eco/);
    JSON.parse(ms[1].tool_calls[0].function.arguments); // sent back whole: a server would refuse the broken one
  });

  it('bars that JSON does not know are LaTeX, not an error', async () => {
    registerTool({ name: 'di', description: 'x', inputSchema: { type: 'object', properties: { s: { type: 'string' } } }, run: async (a) => { seen.push(a.s); return []; } });
    serve(sse({ tool_calls: [{ index: 0, id: 'c', function: { name: 'di', arguments: String.raw`{"s":"\py{q} \\section \"a\" \u00f1 \usepackage"}` } }] }), sse({ content: 'ok' }));
    const ms = user();
    await turn(ms);
    expect(seen).toEqual([String.raw`\py{q} \section "a" ñ \usepackage`]);
    expect(JSON.parse(ms[1].tool_calls[0].function.arguments).s).toBe(seen[0]);
  });

  it('what a model thinks is not its answer, and a call left in the text is a call', async () => {
    serve(sse({ content: '<think>a ver' }, { content: '…</think>\n<tool_call>{"name":"eco","arguments":{"v":4}}' }, { content: '</tool_call>' }), sse({ content: 'hecho' }));
    await turn(user());
    expect(seen[0][0]).toEqual({ v: 4 });
    expect(log.filter((x) => /think|tool_call/.test(x))).toEqual([]);
  });

  it('nor when it leaves out the tag that opens it', async () => {
    serve(sse({ content: 'Okay, let me see' }, { content: '…\n</think>\n\nHecho.' }));
    const ms = user();
    await turn(ms);
    expect(ms.at(-1).content).toBe('Hecho.');
  });
});

describe('when something fails', () => {
  it('a model without tools, or without images, goes on without them', async () => {
    registerTool({ name: 'foto', description: 'x', inputSchema: { type: 'object' }, run: async () => [{ type: 'image', data: 'QUJD', mimeType: 'image/png' }] });
    serve(sse(callOf('foto', {})), fail(400, 'image input is not supported'), fail(400, 'model does not support tools'), sse({ content: 'ok' }));
    const ms = user();
    await turn(ms);
    expect(JSON.stringify(bodies[1].messages)).toContain('base64,QUJD');
    expect(JSON.stringify(bodies[2].messages)).not.toContain('QUJD');
    expect(bodies[3].tools).toBeUndefined();
    expect(log).toContain('sin herramientas');
    expect(ms.at(-1).content).toBe('ok');
  });

  it('a conversation too long for the server is shortened and sent again', async () => {
    serve(fail(400, "This model's maximum context length is 4096 tokens"), sse({ content: 'ok' }));
    const ms = [{ role: 'system', content: 's' }, { role: 'user', content: 'a'.repeat(120000) }, { role: 'assistant', content: 'b' }, ...user()];
    await turn(ms, { ctx: 80000 });
    expect(bodies[0].messages).toHaveLength(4);
    expect(bodies[1].messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(ms).toHaveLength(5); // the conversation itself is not touched
  });

  it('errors reach the person: refused, in the middle of the answer, or no answer at all', async () => {
    serve(fail(401, 'bad key'));
    await expect(turn(user())).rejects.toMatchObject({ status: 401, message: 'bad key' });
    serve(sse({ content: 'medi' }, { error: { message: 'out of memory' } }));
    const ms = user();
    await expect(turn(ms)).rejects.toThrow('out of memory');
    expect(ms.at(-1)).toEqual({ role: 'assistant', content: 'medi' });
    serve(sse({}));
    await expect(turn(user())).rejects.toThrow(/no ha respondido nada/);
    expect(explainError(Object.assign(new Error('x'), { status: 401 }))).toMatch(/clave/);
  });

  it('a model going round in circles is stopped, and the conversation can go on', async () => {
    serve(() => sse(callOf('eco', { v: 1 })));
    const ms = user();
    await expect(turn(ms)).rejects.toThrow(/repite/);
    expect(seen).toHaveLength(3);
    expect(ms.at(-1).role).toBe('assistant');
    expect(ms.filter((m) => m.role === 'assistant' && m.tool_calls)).toHaveLength(ms.filter((m) => m.role === 'tool').length);
  });

  it('insisting on a call that fails is a circle too', async () => {
    let n = 0;
    serve(() => sse(n++ % 2 ? callOf('eco', { v: n }) : callOf('nada', {})));
    await expect(turn(user())).rejects.toThrow(/repite/);
    expect(bodies).toHaveLength(5);
  });

  it('Stop works at once: while a tool runs, and while it writes', async () => {
    let stop = new AbortController();
    serve(sse({ tool_calls: [{ index: 0, id: 'a', function: { name: 'eterna', arguments: '{}' } }, { index: 1, id: 'b', function: { name: 'eco', arguments: '{"v":1}' } }] }));
    let ms = user();
    let p = turn(ms, { signal: stop.signal });
    await vi.waitFor(() => expect(log).toContain('eterna:run'));
    stop.abort();
    await p;
    expect(roles(ms)).toBe('user assistant tool tool assistant'); // every call answered: the next request is valid
    expect(seen).toEqual([]);

    stop = new AbortController();
    serve((opt) => {
      const r = stream('text/event-stream', [`data: ${JSON.stringify({ choices: [{ delta: { content: 'a medias' } }] })}`, ''], true);
      const reader = r.body.getReader();
      return new Response(new ReadableStream({
        async pull(c) { const { value } = await Promise.race([reader.read(), new Promise((_, no) => opt.signal.addEventListener('abort', () => no(opt.signal.reason)))]); c.enqueue(value); },
      }), { headers: { 'content-type': 'text/event-stream' } });
    });
    ms = user();
    p = turn(ms, { signal: stop.signal });
    await vi.waitFor(() => expect(log).toContain('a medias'));
    stop.abort();
    await p;
    expect(ms.at(-1)).toEqual({ role: 'assistant', content: 'a medias' });
  });
});

describe('Ollama', () => {
  it('is asked through its own API, with a memory that fits', async () => {
    const show = new Response(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking'], model_info: { 'qwen3.context_length': 40960 } }), { status: 200 });
    serve(show,
      stream('application/x-ndjson', [JSON.stringify({ message: { thinking: 'mmm', content: '' } }), JSON.stringify({ message: { content: '', tool_calls: [{ function: { name: 'eco', arguments: { v: 5 } } }] } }), JSON.stringify({ done: true, done_reason: 'stop' })]),
      stream('application/x-ndjson', [JSON.stringify({ message: { content: 'cinco' } }), JSON.stringify({ done: true, done_reason: 'length' })]));
    const ms = user();
    await turn(ms, { base: 'http://127.0.0.1:11434/v1', model: 'q' });
    expect(bodies.map((b) => b.url.replace(/.*11434/, ''))).toEqual(['/api/show', '/api/chat', '/api/chat']);
    expect(bodies[1]).toMatchObject({ options: { num_ctx: 16384 }, think: false });
    expect(bodies[1].tools.map((x) => x.function.name)).not.toContain('pdf_page'); // it does not see
    expect(bodies[2].messages.slice(1)).toEqual([
      { role: 'assistant', content: '', thinking: 'mmm', tool_calls: [{ function: { name: 'eco', arguments: { v: 5 } } }] },
      { role: 'tool', content: 'eco 5', tool_name: 'eco' },
    ]);
    expect(log.at(-1)).toMatch(/cortado/);
  });
  it('takes images apart from the text', () => {
    expect(toOllama([{ role: 'user', content: [{ type: 'text', text: 'mira' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] }])).toEqual([{ role: 'user', content: 'mira', images: ['QUJD'] }]);
  });
});

describe('fit', () => {
  const tool = (n) => [{ role: 'assistant', content: '', tool_calls: [{ id: `${n}`, function: { name: 'x', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `${n}`, content: 'r'.repeat(5000) }];
  const long = [{ role: 'system', content: 'S' }, { role: 'user', content: 'uno' }, ...tool(1), ...tool(2), { role: 'user', content: 'dos' }, ...tool(3), ...tool(4), ...tool(5)];
  const size = (l) => JSON.stringify(l).length;
  it('leaves alone what fits', () => expect(fit(long, 1e6)).toEqual(long));
  it('drops the oldest first and never the instructions, the question or a call without its result', () => {
    for (const max of [20000, 12000, 8000, 3000, 500]) {
      const f = fit(long, max);
      expect(f[0].content).toBe('S');
      expect(f.some((m) => m.content === 'dos')).toBe(true);
      const calls = f.flatMap((m) => m.tool_calls || []).map((c) => c.id);
      expect(f.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(calls);
      expect(size(f)).toBeLessThan(Math.max(max * 1.2, 3500));
    }
  });
});

it('the reader survives any line', () => {
  const a = answerReader();
  for (const l of ['', ':keepalive', 'event: x', 'data:', 'data: null', 'data: 7', '{}', 'data: {"choices":[]}', 'data: {"choices":[{"delta":null}]}', 'data: {"choices":[{"delta":{"content":null,"tool_calls":null}}]}', '{"message":{"tool_calls":[{}]}}']) a.line(l);
  expect(a.end()).toMatchObject({ text: '', calls: [], error: '' });
});
