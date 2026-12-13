// SOFT AI ROOM — small server-side proxy for an OpenAI-compatible API.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 3000);
const API_BASE_URL = (process.env.API_BASE_URL || '').replace(/\/+$/, '');
const API_KEY = process.env.API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || '';
const ROOT = __dirname;

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/api/chat') {
    if (!API_BASE_URL || !API_KEY || !AI_MODEL) {
      return send(res, 503, { error: 'Сервер создан, но API ещё не настроен. Нужны адрес API, ключ и название модели.' });
    }
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 100_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 40) {
          return send(res, 400, { error: 'Некорректная история сообщений.' });
        }
        const messages = body.messages
          .filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
          .map(m => ({ role: m.role, content: m.content.slice(0, 12000) }));
        if (!messages.length || messages[messages.length - 1].role !== 'user') {
          return send(res, 400, { error: 'Последнее сообщение должно быть от пользователя.' });
        }
        const upstream = await fetch(API_BASE_URL + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + API_KEY },
          body: JSON.stringify({ model: AI_MODEL, messages, temperature: 0.7 })
        });
        const result = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          return send(res, 502, { error: 'AI-провайдер вернул ошибку (' + upstream.status + '). Проверь настройки API на сервере.' });
        }
        const reply = result.choices?.[0]?.message?.content;
        if (typeof reply !== 'string' || !reply.trim()) {
          return send(res, 502, { error: 'AI-провайдер не вернул текстовый ответ.' });
        }
        return send(res, 200, { reply, model: AI_MODEL });
      } catch (error) {
        return send(res, 500, { error: 'Не удалось обработать запрос. Проверь доступность API.' });
      }
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(ROOT, requested);
  if (!file.startsWith(ROOT + path.sep) && file !== path.join(ROOT, 'index.html')) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, content) => {
    if (err) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const ext = path.extname(file);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    send(res, 200, content, types[ext] || 'application/octet-stream');
  });
});

server.listen(PORT, () => {
  console.log('SOFT AI ROOM server: http://localhost:' + PORT);
  if (!API_BASE_URL || !API_KEY || !AI_MODEL) console.log('AI API не настроен — добавьте переменные окружения из .env.example');
});
