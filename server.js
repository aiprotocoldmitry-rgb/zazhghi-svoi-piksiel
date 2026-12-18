import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

const HEART_COLS = 64;
const HEART_ROWS = 41;
const HEART_TOP_ROWS = 6;
const HEART_OLD_CELL_COUNT = HEART_COLS * HEART_ROWS;
const HEART_MAX_CELL_INDEX = HEART_OLD_CELL_COUNT + HEART_COLS * HEART_TOP_ROWS;
function insideHeart(x, y) {
  const nx = (x - 320) / 210;
  const ny = (205 - y) / 185;
  return Math.pow(nx * nx + ny * ny - 1, 3) - nx * nx * ny * ny * ny <= 0;
}

export function isValidHeartCell(index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= HEART_MAX_CELL_INDEX) return false;
  const isTopRow = index >= HEART_OLD_CELL_COUNT;
  const mappedIndex = isTopRow ? index - HEART_OLD_CELL_COUNT : index;
  const col = mappedIndex % HEART_COLS;
  const row = Math.floor(mappedIndex / HEART_COLS);
  const y = isTopRow ? -50 + row * 10 : 10 + row * 10;
  return insideHeart(10 + col * 10, y);
}

export function getValidHeartCellIndices() {
  const indices = [];
  for (let index = 0; index < HEART_MAX_CELL_INDEX; index++) {
    if (isValidHeartCell(index)) indices.push(index);
  }
  return indices;
}
const HEART_CAPACITY = getValidHeartCellIndices().length;


export async function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL не задан.');
  const { Pool } = await import('pg');
  return new Pool({ connectionString, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
}

// Safe, repeatable migration. Existing records are never deleted or reset.
export async function createStore(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS contributions (
      id BIGSERIAL PRIMARY KEY,
      identity_key TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL DEFAULT 'web',
      external_user_id TEXT,
      cell_index INTEGER NOT NULL CHECK (cell_index >= 0 AND cell_index < 2624),
      color TEXT NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_contributions_cell ON contributions(cell_index);
    CREATE INDEX IF NOT EXISTS idx_contributions_platform_user ON contributions(platform, external_user_id);
    CREATE TABLE IF NOT EXISTS referrals (
      id BIGSERIAL PRIMARY KEY,
      referrer_key TEXT NOT NULL,
      invited_key TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (referrer_key <> invited_key)
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_key);
  `);
  await pool.query(`
    DO $migration$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contributions_cell_index_check') THEN
        ALTER TABLE contributions DROP CONSTRAINT contributions_cell_index_check;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contributions_cell_index_range_v2') THEN
        ALTER TABLE contributions ADD CONSTRAINT contributions_cell_index_range_v2 CHECK (cell_index >= 0 AND cell_index < 3008);
      END IF;
    END; $migration$;
  `);
  return {
    async health() { await pool.query('SELECT 1'); },
    async count() { const r = await pool.query('SELECT COUNT(*)::bigint AS n FROM contributions'); return Number(r.rows[0].n); },
    async hasContributed(identityKey) { const r = await pool.query('SELECT 1 FROM contributions WHERE identity_key = $1 LIMIT 1', [identityKey]); return r.rowCount > 0; },
    async recordReferral(referrerKey, invitedKey) {
      if (!referrerKey || !invitedKey || referrerKey === invitedKey) return false;
      const r = await pool.query('INSERT INTO referrals(referrer_key, invited_key) VALUES ($1,$2) ON CONFLICT (invited_key) DO NOTHING', [referrerKey, invitedKey]);
      return r.rowCount > 0;
    },
    async referralCount(referrerKey) {
      const r = await pool.query('SELECT COUNT(*)::int AS n FROM referrals WHERE referrer_key = $1', [referrerKey]);
      return Number(r.rows[0].n);
    },
    async add(identityKey, cellIndex, color, platform = 'web', externalUserId = null, referrerKey = null) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const existing = await client.query('SELECT 1 FROM contributions WHERE identity_key = $1 LIMIT 1', [identityKey]);
        if (existing.rowCount) {
          const error = new Error('Участие уже зарегистрировано.');
          error.code = '23505';
          throw error;
        }
        const occupied = await client.query('SELECT 1 FROM contributions WHERE cell_index = $1 LIMIT 1', [cellIndex]);
        if (occupied.rowCount) {
          const error = new Error('Этот пиксель уже зажжён. Выбери другой.');
          error.code = 'CELL_TAKEN';
          throw error;
        }
        const total = await client.query('SELECT COUNT(*)::int AS n FROM contributions');
        if (Number(total.rows[0].n) >= HEART_CAPACITY) {
          const error = new Error('Все пиксели уже зажжены. Свободных мест больше нет.');
          error.code = 'CAPACITY_REACHED';
          throw error;
        }
        await client.query('INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ($1,$2,$3,$4,$5)', [identityKey, platform, externalUserId, cellIndex, color]);
        if (referrerKey && referrerKey !== identityKey) {
          await client.query('INSERT INTO referrals(referrer_key, invited_key) VALUES ($1,$2) ON CONFLICT (invited_key) DO NOTHING', [referrerKey, identityKey]);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async aggregate() {
      const r = await pool.query('SELECT cell_index AS "cellIndex", color, COUNT(*)::int AS count FROM contributions GROUP BY cell_index, color ORDER BY cell_index, count DESC');
      return r.rows;
    },
    async recent(limit = 8) {
      const r = await pool.query('SELECT color, created_at AS "createdAt" FROM contributions ORDER BY created_at DESC LIMIT $1', [limit]);
      return r.rows;
    },
    async close() { await pool.end(); }
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 10000) throw new Error('Request too large'); }
  return JSON.parse(raw || '{}');
}

export function createAppServer({ store, port = Number(process.env.PORT || 3000) } = {}) {
  if (!store) throw new Error('PostgreSQL store is required.');
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/api/healthz') {
        await store.health();
        return send(res, 200, { ok: true, database: 'connected' });
      }
      if (req.method === 'GET' && url.pathname === '/api/heart') {
        const [participants, cells] = await Promise.all([store.count(), store.aggregate()]);
        return send(res, 200, { participants, cells, capacity: HEART_CAPACITY, remaining: Math.max(0, HEART_CAPACITY - participants) });
      }
      if (req.method === 'GET' && url.pathname === '/api/contribution-status') {
        const viewerId = String(url.searchParams.get('viewerId') || '');
        if (!/^[a-f0-9-]{16,80}$/i.test(viewerId)) return send(res, 400, { error: 'Некорректный идентификатор участника.' });
        return send(res, 200, { contributed: await store.hasContributed('web:' + viewerId) });
      }
      if (req.method === 'POST' && url.pathname === '/api/referral') {
        const input = await body(req);
        const viewerId = String(input.viewerId || '');
        const referrerId = String(input.referrerId || '');
        if (!/^[a-f0-9-]{16,80}$/i.test(viewerId) || !/^[a-f0-9-]{16,80}$/i.test(referrerId)) return send(res, 400, { error: 'Некорректная ссылка приглашения.' });
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/referral-count') {
        const viewerId = String(url.searchParams.get('viewerId') || '');
        if (!/^[a-f0-9-]{16,80}$/i.test(viewerId)) return send(res, 400, { error: 'Некорректный идентификатор участника.' });
        return send(res, 200, { referrals: await store.referralCount('web:' + viewerId) });
      }
      if (req.method === 'GET' && url.pathname === '/api/recent') {
        const recent = typeof store.recent === 'function' ? await store.recent(8) : [];
        return send(res, 200, { recent });
      }
      if (req.method === 'POST' && url.pathname === '/api/contribute') {
        const input = await body(req);
        const viewerId = String(input.viewerId || '');
        const cellIndex = Number(input.cellIndex);
        const color = String(input.color || '').toLowerCase();
        if (!/^[a-f0-9-]{16,80}$/i.test(viewerId)) return send(res, 400, { error: 'Некорректный идентификатор участника.' });
        if (!isValidHeartCell(cellIndex)) return send(res, 400, { error: 'Выбери ячейку внутри сердца.' });
        if (!/^#[0-9a-f]{6}$/.test(color)) return send(res, 400, { error: 'Выбери цвет.' });
        const referrerId = String(input.referrerId || '');
        const validReferrer = /^[a-f0-9-]{16,80}$/i.test(referrerId) && referrerId !== viewerId ? 'web:' + referrerId : null;
        try { await store.add('web:' + viewerId, cellIndex, color, 'web', viewerId, validReferrer); }
        catch (error) {
          if (error?.code === 'CELL_TAKEN') return send(res, 409, { error: error.message, code: 'CELL_TAKEN' });
          if (error?.code === '23505') return send(res, 409, { error: 'Твой вклад уже сохранён. Второй раз участвовать нельзя.' });
          if (error?.code === 'CAPACITY_REACHED') return send(res, 409, { error: error.message, full: true });
          throw error;
        }
        return send(res, 201, { ok: true, participants: await store.count() });
      }
      if (req.method === 'GET') {
        const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
        const safe = normalize(requested).replace(/^([.][.][/\\])+/, '');
        const root = join(ROOT, 'public');
        const file = join(root, safe);
        if (!file.startsWith(root + '/') && file !== root) return send(res, 403, 'Forbidden', 'text/plain');
        try { return send(res, 200, await readFile(file), MIME[extname(file)] || 'application/octet-stream'); }
        catch { return send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
      }
      send(res, 404, { error: 'Not found' });
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : 500;
      if (status === 500) console.error('Request failed:', error);
      send(res, status, { error: status === 400 ? 'Некорректный JSON.' : 'Внутренняя ошибка сервера.' });
    }
  });
  return { server, listen: () => new Promise(resolve => server.listen(port, '0.0.0.0', () => resolve(server.address()))), close: () => new Promise(resolve => server.close(resolve)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pool = await createPool();
  const store = await createStore(pool);
  const app = createAppServer({ store });
  const address = await app.listen();
  console.log('Зажги свой пиксель запущен на порту ' + address.port);
  const shutdown = async () => { await app.close(); await store.close(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
