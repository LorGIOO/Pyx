// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { runTurn } from '../js/ai/chat.js';
import { registerTool } from '../js/mcp/tools.js';

// An OpenAI-compatible server answering with server-sent events.
function sse(chunks) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`)); c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('chat with a local model', () => {
  it('streams text, runs the tools it calls and answers again', async () => {
    const seen = [];
    registerTool({ name: 'echo_test', description: 'x', inputSchema: { type: 'object' }, run: async (a) => { seen.push(a); return [{ type: 'text', text: `eco ${a.v}` }]; } });
    const bodies = [];
    global.fetch = vi.fn(async (url, opt) => {
      bodies.push(JSON.parse(opt.body));
      if (bodies.length === 1) {
        return sse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'echo_test', arguments: '{"v":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '7}' } }] }, finish_reason: 'tool_calls' }] },
        ]);
      }
      return sse([{ choices: [{ delta: { content: 'Lis' } }] }, { choices: [{ delta: { content: 'to' }, finish_reason: 'stop' }] }]);
    });
    const messages = [{ role: 'user', content: 'hola' }];
    const texts = [], tools = [];
    await runTurn({ base: 'https://x.test/v1', model: 'm', messages, name: 'Ollama · qwen', cb: { onText: (t) => texts.push(t), onTool: (e) => tools.push(e.state) } });
    expect(seen).toEqual([{ v: 7 }]);
    expect(tools).toEqual(['run', 'ok']);
    expect(texts.at(-1)).toBe('Listo');
    expect(bodies[0].tools.some((t) => t.function.name === 'echo_test')).toBe(true);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(messages[2].content).toBe('eco 7');
  });

  it('a model without tools: goes on without them', async () => {
    let n = 0;
    global.fetch = vi.fn(async () => (++n === 1
      ? new Response('{"error":"model does not support tools"}', { status: 400, headers: { 'content-type': 'application/json' } })
      : sse([{ choices: [{ delta: { content: 'ok' } }] }])));
    const notes = [];
    const messages = [{ role: 'user', content: 'hola' }];
    await runTurn({ base: 'https://x.test/v1', model: 'm', messages, cb: { onNoTools: () => notes.push(1) } });
    expect(notes).toHaveLength(1);
    expect(messages.at(-1).content).toBe('ok');
  });
});
