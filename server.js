import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data', 'heart.sqlite');
const fs = await import('node:fs');
fs.mkdirSync(join(ROOT, 'data'), { recursive: true });

export function createStore(path = DB_PATH) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS contributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      viewer_id TEXT NOT NULL UNIQUE,
      cell_index INTEGER NOT NULL CHECK(cell_index >= 0),
      color TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_contributions_cell ON contributions(cell_index);`);
  return {
    count() { return db.prepare('SELECT COUNT(*) AS n FROM contributions').get().n; },
    has(viewerId) { return Boolean(db.prepare('SELECT 1 FROM contributions WHERE viewer_id = ?').get(viewerId)); },
    add(viewerId, cellIndex, color) {
      db.prepare('INSERT INTO contributions(viewer_id, cell_index, color) VALUES (?, ?, ?)').run(viewerId, cellIndex, color);
    },
    aggregate() {
      return db.prepare(`SELECT cell_index AS cellIndex, color, COUNT(*) AS count
        FROM contributions GROUP BY cell_index, color ORDER BY cell_index, count DESC`).all();
    },
    close() { db.close(); }
  };
}

const store = createStore();
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
async function body(req) {
  let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 10_000) throw new Error('Слишком большой запрос'); }
  return JSON.parse(raw || '{}');
}

export function createAppServer({ store: dataStore = store, port = Number(process.env.PORT || 3000) } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/api/healthz') return send(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/api/heart') {
        return send(res, 200, { participants: dataStore.count(), cells: dataStore.aggregate() });
      }
      if (req.method === 'POST' && url.pathname === '/api/contribute') {
        const input = await body(req);
        const viewerId = String(input.viewerId || '');
        const cellIndex = Number(input.cellIndex);
        const color = String(input.color || '').toLowerCase();
        if (!/^[a-f0-9-]{16,80}$/i.test(viewerId)) return send(res, 400, { error: 'Некорректный идентификатор участника.' });
        if (!Number.isSafeInteger(cellIndex) || cellIndex < 0 || cellIndex >= 2624) return send(res, 400, { error: 'Выбери ячейку внутри сердца.' });
        if (!/^#[0-9a-f]{6}$/.test(color)) return send(res, 400, { error: 'Выбери цвет.' });
        if (dataStore.has(viewerId)) return send(res, 409, { error: 'Твой вклад уже сохранён. Второй раз участвовать нельзя.' });
        try { dataStore.add(viewerId, cellIndex, color); }
        catch (error) { if (String(error).includes('UNIQUE')) return send(res, 409, { error: 'Твой вклад уже сохранён.' }); throw error; }
        return send(res, 201, { ok: true, participants: dataStore.count() });
      }
      if (req.method === 'GET') {
        const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const safe = normalize(requested).replace(/^([.][.][/\\])+/, '');
        const file = join(ROOT, 'public', safe);
        if (!file.startsWith(join(ROOT, 'public'))) return send(res, 403, 'Forbidden', 'text/plain');
        try { const content = await readFile(file); return send(res, 200, content, MIME[extname(file)] || 'application/octet-stream'); }
        catch { return send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
      }
      send(res, 404, { error: 'Not found' });
    } catch (error) { send(res, 400, { error: error instanceof SyntaxError ? 'Некорректный JSON.' : 'Не удалось обработать запрос.' }); }
  });
  return { server, listen: () => new Promise(resolve => server.listen(port, '0.0.0.0', () => resolve(server.address()))), close: () => new Promise(resolve => server.close(resolve)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = createAppServer();
  const address = await app.listen();
  console.log(`Зажги свой пиксель запущен: http://localhost:${address.port}`);
}
