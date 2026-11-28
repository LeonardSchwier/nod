import { createServer } from 'node:http';
const port = Number(process.env.FAKE_MODEL_PORT || 11999);
const delay = Number(process.env.FAKE_MODEL_DELAY || 6000);
const log = (...a) => console.log(new Date().toISOString(), ...a);
createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  log(req.method, req.url, body.length);
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        object: 'list',
        data: [{ id: 'synthetic-model', object: 'model', owned_by: 'synthetic' }],
      }),
    );
  }
  if (req.url.endsWith('/chat/completions')) {
    const request = JSON.parse(body || '{}');
    await new Promise((r) => setTimeout(r, delay));
    const text = 'Here is a synthetic reply for the notification check.';
    if (!request.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: request.model,
          choices: [
            { index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const chunk = (delta, finish = null) =>
      res.write(
        `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    chunk({ role: 'assistant', content: '' });
    chunk({ content: text });
    chunk({}, 'stop');
    res.write(
      `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: request.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`,
    );
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
}).listen(port, '127.0.0.1', () => log('fake model on', port));
