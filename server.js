import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
let s3Client;
async function getS3() {
  const { S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET } = process.env;
  if (!S3_ENDPOINT || !S3_REGION || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY || !S3_BUCKET) throw new Error('Photo storage is not configured.');
  if (!s3Client) {
    const { S3Client } = await import('@aws-sdk/client-s3');
    s3Client = new S3Client({ endpoint: S3_ENDPOINT, region: S3_REGION, credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY } });
  }
  return s3Client;
}
async function savePhoto(buffer, contentType) {
  if (!contentType || !/^image\/(jpeg|png|webp)$/.test(contentType) || !isValidImageBuffer(buffer, contentType)) {
    const error = new Error('Upload a valid JPEG, PNG or WebP image.');
    error.code = 'INVALID_PHOTO';
    throw error;
  }
  if (!buffer?.length || buffer.length > 10 * 1024 * 1024) {
    const error = new Error('Photo must be between 1 byte and 10 MB.');
    error.code = 'PHOTO_TOO_LARGE';
    throw error;
  }
  const ext = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1];
  const objectKey = 'story/' + new Date().toISOString().slice(0,10) + '/' + randomUUID() + '.' + ext;
  const client = await getS3();
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  await client.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: objectKey, Body: buffer, ContentType: contentType, CacheControl: 'public, max-age=3600' }));
  return objectKey;
}

async function readImageResponse(response) {
  const maxBytes = 10 * 1024 * 1024;
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) throw new Error('Photo must not exceed 10 MB.');
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('Photo must not exceed 10 MB.');
    return buffer;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Photo must not exceed 10 MB.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export function isValidImageBuffer(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return false;
  if (contentType === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (contentType === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (contentType === 'image/webp') return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

async function readImageRequest(req) {
  const maxBytes = 10 * 1024 * 1024;
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (declaredLength > maxBytes) {
    const error = new Error('Photo must not exceed 10 MB.');
    error.code = 'PHOTO_TOO_LARGE';
    throw error;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error('Photo must not exceed 10 MB.');
      error.code = 'PHOTO_TOO_LARGE';
      throw error;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

const HEART_CAPACITY = 100;
const HEART_MAX_CELL_INDEX = HEART_CAPACITY - 1;
function insideHeart(x, y) {
  const nx = (x - 320) / 161;
  const ny = (248 - y) / 166;
  return Math.pow(nx * nx + ny * ny - 1, 3) - nx * nx * ny * ny * ny <= 0;
}

export function isAllowedVkPhotoUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' &&
      (host === 'vk.com' || host.endsWith('.vk.com') || host === 'userapi.com' || host.endsWith('.userapi.com'));
  } catch {
    return false;
  }
}

export function isValidHeartCell(index) {
  return Number.isSafeInteger(index) && index >= 0 && index < HEART_CAPACITY;
}

export function getValidHeartCellIndices() {
  return Array.from({ length: HEART_CAPACITY }, (_, index) => index);
}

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
    CREATE UNIQUE INDEX IF NOT EXISTS idx_contributions_one_per_cell ON contributions(cell_index);
    CREATE INDEX IF NOT EXISTS idx_contributions_platform_user ON contributions(platform, external_user_id);
    CREATE TABLE IF NOT EXISTS referrals (
      id BIGSERIAL PRIMARY KEY,
      referrer_key TEXT NOT NULL,
      invited_key TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (referrer_key <> invited_key)
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_key);
    CREATE TABLE IF NOT EXISTS referral_tokens (
      token_hash TEXT PRIMARY KEY,
      referrer_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_referral_tokens_referrer ON referral_tokens(referrer_key);
    CREATE TABLE IF NOT EXISTS identity_aliases (alias_key TEXT PRIMARY KEY, identity_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS idx_identity_aliases_identity ON identity_aliases(identity_key);
    CREATE TABLE IF NOT EXISTS link_codes (code_hash TEXT PRIMARY KEY, identity_key TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS idx_link_codes_expires ON link_codes(expires_at);
    CREATE TABLE IF NOT EXISTS pending_referrals (identity_key TEXT PRIMARY KEY, token_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS photo_stories (id BIGSERIAL PRIMARY KEY, platform TEXT NOT NULL, external_user_id TEXT, object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS idx_photo_stories_created ON photo_stories(created_at DESC);
  `);
  await pool.query(`
    DO $migration$
    DECLARE
      current_count INTEGER;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contributions_cell_index_range_v5') THEN
        SELECT COUNT(*) INTO current_count FROM contributions;
        IF current_count > 100 THEN
          RAISE EXCEPTION 'Cannot fit % existing contributions into a 100-pixel heart without deleting records.', current_count;
        END IF;

        ALTER TABLE contributions DROP CONSTRAINT IF EXISTS contributions_cell_index_range_v3;
        ALTER TABLE contributions DROP CONSTRAINT IF EXISTS contributions_cell_index_range_v4;
        ALTER TABLE contributions DROP CONSTRAINT IF EXISTS contributions_cell_index_check;
        ALTER TABLE contributions DROP CONSTRAINT IF EXISTS contributions_cell_index_range_v2;

        -- Reassign indices in stable creation order. The temporary offset avoids
        -- collisions with the existing unique index while preserving every row.
        UPDATE contributions SET cell_index = cell_index + 10000;
        WITH ranked AS (
          SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) - 1 AS new_index
          FROM contributions
        )
        UPDATE contributions AS contribution
        SET cell_index = ranked.new_index
        FROM ranked
        WHERE contribution.id = ranked.id;

        ALTER TABLE contributions
          ADD CONSTRAINT contributions_cell_index_range_v5
          CHECK (cell_index >= 0 AND cell_index < 100);
      END IF;
    END; $migration$;
  `);
  return {
    async health() { await pool.query('SELECT 1'); },
    async count() { const r = await pool.query('SELECT COUNT(*)::bigint AS n FROM contributions'); return Number(r.rows[0].n); },
    async resolveIdentity(identityKey) {
      const r = await pool.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
      return r.rows[0]?.identity_key || identityKey;
    },
    async hasContributed(identityKey) {
      const canonical = await this.resolveIdentity(identityKey);
      const r = await pool.query('SELECT 1 FROM contributions WHERE identity_key = $1 LIMIT 1', [canonical]);
      return r.rowCount > 0;
    },
    async createLinkCode(identityKey) {
      const code = randomBytes(12).toString('hex').toUpperCase();
      const codeHash = createHash('sha256').update(code).digest('hex');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const alias = await client.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
        const canonical = alias.rows[0]?.identity_key || identityKey;
        await client.query('DELETE FROM link_codes WHERE expires_at < NOW() OR used_at < NOW() - INTERVAL \'1 day\'');
        await client.query("INSERT INTO link_codes(code_hash, identity_key, expires_at) VALUES ($1,$2,NOW() + INTERVAL '10 minutes')", [codeHash, canonical]);
        await client.query('COMMIT');
        return code;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async hasLinkedPlatform(identityKey) {
      const canonical = await this.resolveIdentity(identityKey);
      const r = await pool.query("SELECT 1 FROM identity_aliases WHERE identity_key = $1 AND alias_key ~ '^(telegram|vk):' LIMIT 1", [canonical]);
      return r.rowCount > 0;
    },
    async linkedPlatforms(identityKey) {
      const canonical = await this.resolveIdentity(identityKey);
      const r = await pool.query("SELECT DISTINCT split_part(alias_key, ':', 1) AS platform FROM identity_aliases WHERE identity_key = $1 AND alias_key ~ '^(telegram|vk):'", [canonical]);
      return r.rows.map(row => row.platform);
    },
    async linkExternalAccount(code, platform, externalUserId) {
      if (!['web','telegram','vk'].includes(platform) || !String(externalUserId || '').trim()) throw new Error('Invalid account link.');
      const codeHash = createHash('sha256').update(String(code || '').trim().toUpperCase()).digest('hex');
      const externalAlias = platform + ':' + String(externalUserId);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const codeRow = await client.query('SELECT identity_key FROM link_codes WHERE code_hash = $1 AND used_at IS NULL AND expires_at > NOW() FOR UPDATE', [codeHash]);
        if (!codeRow.rowCount) {
          const error = new Error('Код недействителен или срок его действия истёк.');
          error.code = 'INVALID_LINK_CODE';
          throw error;
        }
        const ownerRaw = codeRow.rows[0].identity_key;
        const aliases = await client.query('SELECT alias_key, identity_key FROM identity_aliases WHERE alias_key = ANY($1::text[])', [[ownerRaw, externalAlias]]);
        const mapped = new Map(aliases.rows.map(row => [row.alias_key, row.identity_key]));
        const owner = mapped.get(ownerRaw) || ownerRaw;
        const external = mapped.get(externalAlias) || externalAlias;
        if (owner !== external) {
          const existingContributions = await client.query(
            'SELECT id, identity_key FROM contributions WHERE identity_key = ANY($1::text[]) ORDER BY created_at, id FOR UPDATE',
            [[owner, external]]
          );
          const canonical = existingContributions.rows[0]?.identity_key || owner;
          const oldKeys = [...new Set([ownerRaw, owner, externalAlias, external])].filter(key => key !== canonical);
          if (existingContributions.rowCount > 1) {
            const duplicateIds = existingContributions.rows.slice(1).map(row => row.id);
            await client.query('DELETE FROM contributions WHERE id = ANY($1::bigint[])', [duplicateIds]);
          }
          await client.query('UPDATE contributions SET identity_key = $1 WHERE identity_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query('UPDATE referral_tokens SET referrer_key = $1 WHERE referrer_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query('UPDATE referrals SET referrer_key = $1 WHERE referrer_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query(`
            WITH ranked AS (
              SELECT id, ROW_NUMBER() OVER (
                PARTITION BY CASE WHEN invited_key = ANY($2::text[]) THEN $1 ELSE invited_key END
                ORDER BY created_at, id
              ) AS position
              FROM referrals
              WHERE invited_key = ANY($2::text[]) OR invited_key = $1
            )
            DELETE FROM referrals WHERE id IN (SELECT id FROM ranked WHERE position > 1)
          `, [canonical, oldKeys]);
          await client.query('UPDATE referrals SET invited_key = $1 WHERE invited_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query(`
            INSERT INTO pending_referrals(identity_key, token_hash)
            SELECT $1, token_hash FROM pending_referrals
            WHERE identity_key = ANY($2::text[]) ORDER BY created_at DESC LIMIT 1
            ON CONFLICT(identity_key) DO NOTHING
          `, [canonical, oldKeys]);
          await client.query('DELETE FROM pending_referrals WHERE identity_key = ANY($1::text[])', [oldKeys]);
          await client.query('UPDATE link_codes SET identity_key = $1 WHERE identity_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query('UPDATE identity_aliases SET identity_key = $1 WHERE identity_key = ANY($2::text[]) OR alias_key = ANY($2::text[])', [canonical, oldKeys]);
          await client.query('INSERT INTO identity_aliases(alias_key, identity_key) VALUES ($1,$2),($3,$2) ON CONFLICT(alias_key) DO UPDATE SET identity_key = EXCLUDED.identity_key', [ownerRaw, canonical, externalAlias]);
        }
        await client.query('UPDATE link_codes SET used_at = NOW() WHERE code_hash = $1', [codeHash]);
        await client.query('COMMIT');
        return { linked: true };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async setPendingReferral(identityKey, tokenHash) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const alias = await client.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
        const canonical = alias.rows[0]?.identity_key || identityKey;
        await client.query('INSERT INTO pending_referrals(identity_key, token_hash) VALUES ($1,$2) ON CONFLICT(identity_key) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = NOW()', [canonical, tokenHash]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async getPendingReferral(identityKey) {
      const canonical = await this.resolveIdentity(identityKey);
      const r = await pool.query('SELECT token_hash AS "tokenHash" FROM pending_referrals WHERE identity_key = $1', [canonical]);
      return r.rows[0]?.tokenHash || null;
    },
    async clearPendingReferral(identityKey) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const alias = await client.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
        const canonical = alias.rows[0]?.identity_key || identityKey;
        await client.query('DELETE FROM pending_referrals WHERE identity_key = $1', [canonical]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async createReferralToken(identityKey) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const alias = await client.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
        const canonical = alias.rows[0]?.identity_key || identityKey;
        await client.query('INSERT INTO referral_tokens(token_hash, referrer_key) VALUES ($1,$2)', [tokenHash, canonical]);
        await client.query('COMMIT');
        return token;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    async referralCount(referrerKey) {
      referrerKey = await this.resolveIdentity(referrerKey);
      const r = await pool.query(
        'SELECT COUNT(*)::int AS n FROM referrals referral JOIN contributions referrer ON referrer.identity_key = referral.referrer_key WHERE referral.referrer_key = $1',
        [referrerKey]
      );
      return Number(r.rows[0].n);
    },
    async addStory(platform, externalUserId, objectKey, contentType) {
      await pool.query('INSERT INTO photo_stories(platform, external_user_id, object_key, content_type) VALUES ($1,$2,$3,$4)', [platform, externalUserId, objectKey, contentType]);
    },
    async getStories(limit = 30) {
      const r = await pool.query('SELECT id, object_key AS "objectKey", content_type AS "contentType", created_at AS "createdAt" FROM photo_stories ORDER BY created_at DESC LIMIT $1', [limit]);
      return r.rows;
    },
    async add(identityKey, color, platform = 'web', externalUserId = null, referrerTokenHash = null) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [734921]);
        const alias = await client.query('SELECT identity_key FROM identity_aliases WHERE alias_key = $1', [identityKey]);
        identityKey = alias.rows[0]?.identity_key || identityKey;
        const existing = await client.query('SELECT 1 FROM contributions WHERE identity_key = $1 LIMIT 1', [identityKey]);
        if (existing.rowCount) {
          const error = new Error('Участие уже зарегистрировано.');
          error.code = '23505';
          throw error;
        }
        const available = await client.query(
          'SELECT candidates.candidate_index AS "cellIndex" FROM generate_series(0, $1 - 1) AS candidates(candidate_index) WHERE NOT EXISTS (SELECT 1 FROM contributions WHERE contributions.cell_index = candidates.candidate_index) ORDER BY candidates.candidate_index LIMIT 1',
          [HEART_CAPACITY]
        );
        if (!available.rowCount) {
          const error = new Error('Все пиксели уже зажжены. Свободных мест больше нет.');
          error.code = 'CAPACITY_REACHED';
          throw error;
        }
        const cellIndex = Number(available.rows[0].cellIndex);
        await client.query('INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ($1,$2,$3,$4,$5)', [identityKey, platform, externalUserId, cellIndex, color]);
        if (referrerTokenHash) {
          const token = await client.query('SELECT referrer_key FROM referral_tokens WHERE token_hash = $1 LIMIT 1', [referrerTokenHash]);
          const referrerKey = token.rows[0]?.referrer_key;
          if (referrerKey && referrerKey !== identityKey) {
            const referrer = await client.query(
              'SELECT 1 FROM contributions WHERE identity_key = $1 LIMIT 1',
              [referrerKey]
            );
            if (referrer.rowCount) {
              await client.query('INSERT INTO referrals(referrer_key, invited_key) VALUES ($1,$2) ON CONFLICT (invited_key) DO NOTHING', [referrerKey, identityKey]);
            }
          }
        }
        await client.query('COMMIT');
        return cellIndex;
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
function readCookie(req, name) {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      try { return decodeURIComponent(value.join('=')); }
      catch { return ''; }
    }
  }
  return '';
}
function setSessionCookie(res, sessionId) {
  const secure = process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT ? '; Secure' : '';
  res.setHeader('Set-Cookie', 'pixel-heart-session=' + encodeURIComponent(sessionId) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000' + secure);
}
async function ensureWebSession(req, res, store, legacyViewerId = '') {
  let sessionId = readCookie(req, 'pixel-heart-session');
  if (!/^[a-f0-9-]{16,80}$/i.test(sessionId)) {
    const validLegacyId = /^[a-f0-9-]{16,80}$/i.test(legacyViewerId);
    sessionId = validLegacyId && await store.hasContributed('web:' + legacyViewerId) ? legacyViewerId : randomUUID();
    setSessionCookie(res, sessionId);
  }
  return sessionId;
}

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'"
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 10000) throw new Error('Request too large'); }
  return JSON.parse(raw || '{}');
}


async function telegramCall(token, method, payload) {
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error('Telegram API request failed: ' + method);
  return result.result;
}
let telegramWebhookReady = false;
async function registerTelegramWebhook() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const host = process.env.RAILWAY_PUBLIC_DOMAIN;
  if (!token || !secret || !host) return false;
  const url = 'https://' + host + '/api/telegram/webhook';
  try {
    await telegramCall(token, 'setWebhook', { url, secret_token: secret, allowed_updates: ['message','callback_query'], drop_pending_updates: false });
    await telegramCall(token, 'setMyCommands', { commands: [
      { command: 'start', description: 'Открыть общее сердце' },
      { command: 'participate', description: 'Зажечь свой пиксель' },
      { command: 'link', description: 'Связать аккаунты сайта и Telegram' },
      { command: 'invite', description: 'Пригласить друга' }
    ] });
    telegramWebhookReady = true;
    console.log('Telegram webhook configured.');
    return true;
  } catch (error) {
    telegramWebhookReady = false;
    console.error('Telegram webhook configuration failed:', error.message);
    return false;
  }
}
function telegramColorKeyboard() {
  const colors = [
    ['Рубин','#ff3b70'],['Янтарь','#ff8a3d'],['Золото','#ffd447'],
    ['Изумруд','#53d6a5'],['Лазурь','#42bfff'],['Аметист','#8d73ff'],['Алмаз','#b9e8ff'],['Жемчуг','#f3f0e8']
  ];
  return { inline_keyboard: colors.map(([label,color]) => [{ text: label, callback_data: 'color:' + color }]) };
}
function vkStartKeyboard() {
  return JSON.stringify({ one_time: true, buttons: [[
    { action: { type: 'text', label: 'Участвовать', payload: JSON.stringify({ action: 'participate' }) }, color: 'positive' },
    { action: { type: 'text', label: 'Связать аккаунт', payload: JSON.stringify({ action: 'link' }) }, color: 'secondary' }
  ]] });
}
function vkColorKeyboard() {
  const colors = [
    ['Рубин','#ff3b70','negative'],['Янтарь','#ff8a3d','positive'],['Золото','#ffd447','secondary'],
    ['Изумруд','#53d6a5','positive'],['Лазурь','#42bfff','primary'],['Аметист','#8d73ff','secondary'],['Алмаз','#b9e8ff','primary'],['Жемчуг','#f3f0e8','secondary']
  ];
  return JSON.stringify({ one_time: true, buttons: colors.map(([label,color,tone]) => [{ action: { type: 'text', label, payload: JSON.stringify({ color }) }, color: tone }]) });
}
async function vkSendMessage(peerId, message, keyboard) {
  const token = process.env.VK_GROUP_TOKEN;
  if (!token) throw new Error('VK bot is not configured.');
  const params = new URLSearchParams({
    access_token: token, v: '5.199', peer_id: String(peerId),
    random_id: String(randomBytes(4).readUInt32BE(0)), message
  });
  if (keyboard) params.set('keyboard', keyboard);
  const response = await fetch('https://api.vk.com/method/messages.send', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: params
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error('VK messages.send failed.');
  return result.response;
}
function referralHashFromToken(token) {
  return /^[A-Za-z0-9_-]{40,100}$/.test(String(token || ''))
    ? createHash('sha256').update(String(token)).digest('hex') : null;
}
async function botContribute(store, platform, externalId, color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return { ok: false, message: 'Выбери цвет из палитры.' };
  const identity = platform + ':' + externalId;
  if (await store.hasContributed(identity)) return { ok: false, message: 'Ты уже зажёг свой пиксель. Повторное участие невозможно ❤️' };
  try {
    const cellIndex = await store.add(identity, color.toLowerCase(), platform, String(externalId), await store.getPendingReferral?.(identity));
    await store.clearPendingReferral?.(identity);
    return { ok: true, cellIndex, participants: await store.count() };
  } catch (error) {
    if (error?.code === '23505') return { ok: false, message: 'Ты уже участвуешь в общем сердце ❤️' };
    if (error?.code === 'CAPACITY_REACHED') return { ok: false, message: 'Все 100 пикселей уже зажжены. Спасибо каждому участнику!' };
    throw error;
  }
}

export function createAppServer({ store, port = Number(process.env.PORT || 3000), photoStorage = savePhoto } = {}) {
  if (!store) throw new Error('PostgreSQL store is required.');
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && url.pathname === '/api/integrations') {
        return send(res, 200, {
          telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_WEBHOOK_SECRET && telegramWebhookReady),
          vk: Boolean(process.env.VK_GROUP_TOKEN && process.env.VK_CALLBACK_SECRET && process.env.VK_CONFIRMATION_CODE)
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/link-status') {
        const sessionId = await ensureWebSession(req, res, store);
        const platforms = store.linkedPlatforms ? await store.linkedPlatforms('web:' + sessionId) : [];
        return send(res, 200, { linked: platforms.length > 0, platforms });
      }
      if (req.method === 'POST' && url.pathname === '/api/link-code') {
        const sessionId = await ensureWebSession(req, res, store);
        if (!store.createLinkCode) return send(res, 503, { error: 'Связывание аккаунтов пока недоступно.' });
        return send(res, 201, { code: await store.createLinkCode('web:' + sessionId), expiresIn: 600 });
      }
      if (req.method === 'POST' && url.pathname === '/api/link-account') {
        const sessionId = await ensureWebSession(req, res, store);
        const input = await body(req);
        if (!store.linkExternalAccount) return send(res, 503, { error: 'Связывание аккаунтов пока недоступно.' });
        try {
          await store.linkExternalAccount(input.code, 'web', sessionId);
          return send(res, 200, { ok: true });
        } catch (error) {
          if (error?.code === 'INVALID_LINK_CODE' || error?.code === 'BOTH_ACCOUNTS_CONTRIBUTED') return send(res, 409, { error: error.message });
          throw error;
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/session') {
        await ensureWebSession(req, res, store);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/referral-link') {
        const sessionId = await ensureWebSession(req, res, store);
        const referralToken = await store.createReferralToken('web:' + sessionId);
        return send(res, 200, { referralToken });
      }
      if (req.method === 'GET' && url.pathname === '/api/healthz') {
        await store.health();
        return send(res, 200, { ok: true, database: 'connected' });
      }
      if (req.method === 'POST' && url.pathname === '/api/story/upload') {
        const sessionId = await ensureWebSession(req, res, store);
        if (!await store.hasContributed('web:' + sessionId)) {
          return send(res, 403, { error: 'Сначала зажги свой пиксель, затем добавь фотографию.' });
        }
        const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        let photo;
        try {
          photo = await readImageRequest(req);
          if (!isValidImageBuffer(photo, contentType)) {
            const error = new Error('Загрузи корректное фото в формате JPEG, PNG или WebP.');
            error.code = 'INVALID_PHOTO';
            throw error;
          }
        } catch (error) {
          if (error?.code === 'PHOTO_TOO_LARGE') return send(res, 413, { error: error.message });
          if (error?.code === 'INVALID_PHOTO') return send(res, 400, { error: error.message });
          throw error;
        }
        const objectKey = await photoStorage(photo, contentType);
        await store.addStory('web', sessionId, objectKey, contentType);
        return send(res, 201, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/story') {
        const stories = await store.getStories(30);
        if (!stories.length) return send(res, 200, { stories: [] });
        const client = await getS3();
        const { GetObjectCommand } = await import('@aws-sdk/client-s3');
        const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
        const items = await Promise.all(stories.map(async item => ({
          id: item.id, contentType: item.contentType, createdAt: item.createdAt,
          url: await getSignedUrl(client, new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: item.objectKey }), { expiresIn: 3600 })
        })));
        return send(res, 200, { stories: items });
      }

      if (req.method === 'POST' && url.pathname === '/api/telegram/webhook') {
        const token = process.env.TELEGRAM_BOT_TOKEN, secret = process.env.TELEGRAM_WEBHOOK_SECRET;
        if (!token || !secret) return send(res, 503, { error: 'Telegram integration is not configured.' });
        if (req.headers['x-telegram-bot-api-secret-token'] !== secret) return send(res, 403, { error: 'Forbidden' });
        const update = await body(req);
        if (update.callback_query) {
          const query = update.callback_query, externalId = String(query.from?.id || ''), chatId = query.message?.chat?.id;
          if (!externalId || !chatId) return send(res, 200, { ok: true });
          const identity = 'telegram:' + externalId;
          const data = String(query.data || '');
          if (data === 'participate') {
            if (await store.hasContributed(identity)) await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Твой пиксель уже горит. Второй раз участвовать нельзя ❤️' });
            else await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Выбери цвет. Он сразу зажжёт один свободный пиксель:', reply_markup: telegramColorKeyboard() });
          } else if (data === 'link') {
            const code = await store.createLinkCode(identity);
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Код для связи с сайтом: ' + code + '\nОткрой сайт «Зажги свой пиксель», введи этот код в разделе «Связать аккаунты». Код действует десять минут.' });
          } else if (data.startsWith('color:')) {
            const result = await botContribute(store, 'telegram', externalId, data.slice(6));
            await telegramCall(token, 'answerCallbackQuery', { callback_query_id: query.id, text: result.ok ? 'Пиксель зажжён!' : result.message, show_alert: !result.ok });
            if (result.ok) await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Твой цвет теперь в общем сердце ❤️\nУже зажгли: ' + result.participants + ' из 100.\nПосле встречи отправь фото гуашевого сердечка в этот чат.' });
          }
          if (!data.startsWith('color:')) await telegramCall(token, 'answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
          return send(res, 200, { ok: true });
        }
        const message = update.message || update.channel_post;
        if (!message) return send(res, 200, { ok: true });
        const externalId = String(message.from?.id || ''), chatId = message.chat?.id;
        if (!externalId || !chatId) return send(res, 200, { ok: true });
        const identity = 'telegram:' + externalId;
        if (message.photo?.length) {
          if (!await store.hasContributed(identity)) {
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Сначала зажги свой пиксель через кнопку «Участвовать». После этого сможешь добавить фотографию в общую историю.' });
            return send(res, 200, { ok: true });
          }
          const photo = message.photo[message.photo.length - 1];
          const fileResponse = await fetch('https://api.telegram.org/bot' + token + '/getFile?file_id=' + encodeURIComponent(photo.file_id));
          if (!fileResponse.ok) throw new Error('Telegram file lookup failed.');
          const fileData = await fileResponse.json();
          if (!fileData.ok || !fileData.result?.file_path) throw new Error('Telegram file lookup failed.');
          const download = await fetch('https://api.telegram.org/file/bot' + token + '/' + fileData.result.file_path);
          if (!download.ok) throw new Error('Telegram photo download failed.');
          const contentType = (download.headers.get('content-type') || 'image/jpeg').split(';')[0].toLowerCase();
          const objectKey = await savePhoto(await readImageResponse(download), contentType);
          await store.addStory('telegram', externalId, objectKey, contentType);
          await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Фото добавлено в общую цифровую историю ❤️' });
          return send(res, 200, { ok: true });
        }
        const textValue = String(message.text || '').trim();
        const [command, argument] = textValue.split(/\s+/, 2);
        if (command === '/link' && argument) {
          try {
            await store.linkExternalAccount(argument, 'telegram', externalId);
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Аккаунты связаны. Теперь сайт и Telegram используют один вклад ❤️' });
          } catch (error) {
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: error.message || 'Не удалось связать аккаунты.' });
          }
        } else if (command === '/link') {
          const code = await store.createLinkCode(identity);
          await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Код для связи с сайтом: ' + code + '\nВведи его на сайте в разделе «Связать аккаунты». Код действует десять минут.' });
        } else if (command === '/invite') {
          const referralToken = await store.createReferralToken(identity);
          await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Пригласи друга зажечь свой цвет: https://pixel-heart-web-production.up.railway.app/?ref=' + referralToken });
        } else if (command === '/participate' || command === '/start' || /^участвовать$/i.test(textValue)) {
          if (argument && command === '/start') {
            const hash = referralHashFromToken(argument);
            if (hash) await store.setPendingReferral(identity, hash);
          }
          if (await store.hasContributed(identity)) {
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Твой пиксель уже горит. Второй раз участвовать нельзя ❤️' });
          } else if (command === '/participate' || /^участвовать$/i.test(textValue)) {
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Выбери цвет — он сразу зажжёт один свободный пиксель:', reply_markup: telegramColorKeyboard() });
          } else {
            await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Одно сердце — много людей. Нажми «Участвовать», затем выбери цвет.\n/link — связать аккаунты\n/invite — пригласить друга', reply_markup: { inline_keyboard: [[{ text: 'Участвовать', callback_data: 'participate' }, { text: 'Связать аккаунт', callback_data: 'link' }]] } });
          }
        } else {
          await telegramCall(token, 'sendMessage', { chat_id: chatId, text: 'Команды: /participate — зажечь пиксель, /link — связать аккаунты, /invite — пригласить друга. После участия отправь фото сердца в этот чат.' });
        }
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/vk/callback') {
        const input = await body(req);
        if (input.type === 'confirmation') {
          if (!process.env.VK_CONFIRMATION_CODE) return send(res, 503, 'VK integration is not configured.', 'text/plain; charset=utf-8');
          return send(res, 200, process.env.VK_CONFIRMATION_CODE, 'text/plain; charset=utf-8');
        }
        if (!process.env.VK_GROUP_TOKEN || !process.env.VK_CALLBACK_SECRET) return send(res, 503, 'VK integration is not configured.', 'text/plain; charset=utf-8');
        if (input.secret !== process.env.VK_CALLBACK_SECRET) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
        if (input.type === 'message_new') {
          const message = input.object?.message || input.object;
          const externalId = String(message?.from_id || '');
          const peerId = message?.peer_id || message?.from_id;
          if (!externalId || !peerId) return send(res, 200, 'ok', 'text/plain; charset=utf-8');
          const identity = 'vk:' + externalId;
          const attachment = message?.attachments?.find(item => item.type === 'photo');
          if (attachment) {
            if (!await store.hasContributed(identity)) {
              await vkSendMessage(peerId, 'Сначала зажги свой пиксель. После участия сможешь отправить фото в общую цифровую историю.');
              return send(res, 200, 'ok', 'text/plain; charset=utf-8');
            }
            const sizes = attachment.photo?.sizes || [];
            const best = sizes.sort((a,b) => (b.width*b.height)-(a.width*a.height))[0];
            if (best?.url) {
              if (!isAllowedVkPhotoUrl(best.url)) return send(res, 400, 'Invalid VK photo URL.', 'text/plain; charset=utf-8');
              const download = await fetch(best.url, { redirect: 'error' });
              if (!download.ok) throw new Error('VK photo download failed.');
              const contentType = (download.headers.get('content-type') || 'image/jpeg').split(';')[0].toLowerCase();
              const objectKey = await savePhoto(await readImageResponse(download), contentType);
              await store.addStory('vk', externalId, objectKey, contentType);
              await vkSendMessage(peerId, 'Фото добавлено в общую цифровую историю ❤️');
            }
          } else {
            const textValue = String(message?.text || '').trim();
            let payload = message?.payload || null;
            if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch { payload = null; } }
            const [command, argument] = textValue.split(/\s+/, 2);
            if (payload?.color) {
              const result = await botContribute(store, 'vk', externalId, payload.color);
              await vkSendMessage(peerId, result.ok ? 'Твой цвет теперь в общем сердце ❤️ Уже зажгли: ' + result.participants + ' из 100. После встречи отправь фото гуашевого сердечка в этот чат.' : result.message);
            } else if (payload?.action === 'participate') {
              if (await store.hasContributed(identity)) await vkSendMessage(peerId, 'Твой пиксель уже горит. Второй раз участвовать нельзя ❤️');
              else await vkSendMessage(peerId, 'Выбери цвет — он сразу зажжёт один свободный пиксель:', vkColorKeyboard());
            } else if (payload?.action === 'link') {
              const code = await store.createLinkCode(identity);
              await vkSendMessage(peerId, 'Код для связи с сайтом: ' + code + '\nВведи его на сайте в разделе «Связать аккаунты». Код действует десять минут.');
            } else if (command === '/link' && argument) {
              try {
                await store.linkExternalAccount(argument, 'vk', externalId);
                await vkSendMessage(peerId, 'Аккаунты связаны. Теперь сайт и VK используют один вклад ❤️');
              } catch (error) { await vkSendMessage(peerId, error.message || 'Не удалось связать аккаунты.'); }
            } else if (command === '/link') {
              const code = await store.createLinkCode(identity);
              await vkSendMessage(peerId, 'Код для связи с сайтом: ' + code + '\nВведи его на сайте в разделе «Связать аккаунты». Код действует десять минут.');
            } else if (command === '/invite') {
              const referralToken = await store.createReferralToken(identity);
              await vkSendMessage(peerId, 'Пригласи друга зажечь свой цвет: https://pixel-heart-web-production.up.railway.app/?ref=' + referralToken);
            } else if (command === '/start' || command === '/participate' || /^участвовать$/i.test(textValue)) {
              if (argument && command === '/start') {
                const hash = referralHashFromToken(argument);
                if (hash) await store.setPendingReferral(identity, hash);
              }
              if (await store.hasContributed(identity)) {
                await vkSendMessage(peerId, 'Твой пиксель уже горит. Второй раз участвовать нельзя ❤️');
              } else if (command === '/participate' || /^участвовать$/i.test(textValue)) {
                await vkSendMessage(peerId, 'Выбери цвет — он сразу зажжёт один свободный пиксель:', vkColorKeyboard());
              } else {
                await vkSendMessage(peerId, 'Одно сердце — много людей. Нажми «Участвовать», затем выбери цвет. Команды: /link — связать аккаунты, /invite — пригласить друга.', vkStartKeyboard());
              }
            } else {
              await vkSendMessage(peerId, 'Команды: /participate — зажечь пиксель, /link — связать аккаунты, /invite — пригласить друга. После участия отправь фото сердца в этот чат.');
            }
          }
        } else if (input.type === 'message_event') {
          const event = input.object || {}, userId = String(event.user_id || '');
          const payload = event.payload || {};
          if (userId && payload.color) {
            const result = await botContribute(store, 'vk', userId, payload.color);
            await vkSendMessage(event.peer_id || userId, result.ok ? 'Твой цвет теперь в общем сердце ❤️ Уже зажгли: ' + result.participants + ' из 100. После встречи отправь фото гуашевого сердечка в этот чат.' : result.message);
          }
          if (userId && payload.action === 'participate') await vkSendMessage(event.peer_id || userId, 'Выбери цвет:', vkColorKeyboard());
        }
        return send(res, 200, 'ok', 'text/plain; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/api/heart') {
        const [participants, cells] = await Promise.all([store.count(), store.aggregate()]);
        return send(res, 200, { participants, cells, capacity: HEART_CAPACITY, remaining: Math.max(0, HEART_CAPACITY - participants) });
      }
      if (req.method === 'GET' && url.pathname === '/api/contribution-status') {
        const sessionId = await ensureWebSession(req, res, store);
        return send(res, 200, { contributed: await store.hasContributed('web:' + sessionId) });
      }
      if (req.method === 'POST' && url.pathname === '/api/referral') {
        return send(res, 410, { error: 'Приглашение засчитывается только после успешного участия.' });
      }
      if (req.method === 'GET' && url.pathname === '/api/referral-count') {
        const sessionId = await ensureWebSession(req, res, store);
        return send(res, 200, { referrals: await store.referralCount('web:' + sessionId) });
      }
      if (req.method === 'GET' && url.pathname === '/api/recent') {
        const recent = typeof store.recent === 'function' ? await store.recent(8) : [];
        return send(res, 200, { recent });
      }
      if (req.method === 'POST' && url.pathname === '/api/contribute') {
        const input = await body(req);
        const color = String(input.color || '').toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(color)) return send(res, 400, { error: 'Выбери цвет.' });
        const sessionId = await ensureWebSession(req, res, store);
        if (store.hasLinkedPlatform && !await store.hasLinkedPlatform('web:' + sessionId)) {
          return send(res, 403, { error: 'Сначала свяжи сайт с аккаунтом Telegram или VK. Так один человек сможет зажечь только один пиксель.' });
        }
        const referrerToken = String(input.referrerToken || '');
        const validReferrerTokenHash = /^[A-Za-z0-9_-]{40,100}$/.test(referrerToken)
          ? createHash('sha256').update(referrerToken).digest('hex')
          : null;
        let cellIndex;
        try { cellIndex = await store.add('web:' + sessionId, color, 'web', sessionId, validReferrerTokenHash); }
        catch (error) {
          if (error?.code === 'CELL_TAKEN') return send(res, 409, { error: error.message, code: 'CELL_TAKEN' });
          if (error?.code === '23505') return send(res, 409, { error: 'Твой вклад уже сохранён. Второй раз участвовать нельзя.' });
          if (error?.code === 'CAPACITY_REACHED') return send(res, 409, { error: error.message, full: true });
          throw error;
        }
        return send(res, 201, { ok: true, cellIndex, participants: await store.count() });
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
  await registerTelegramWebhook();
  const shutdown = async () => { await app.close(); await store.close(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
