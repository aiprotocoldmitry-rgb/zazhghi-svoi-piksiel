import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPool, createStore } from '../server.js';

test('Postgres migrates old heart records to the 1,368-pixel capacity', { skip: !process.env.DATABASE_URL }, async () => {
  const pool = await createPool();
  try {
    await pool.query(`
      CREATE TABLE contributions (
        id BIGSERIAL PRIMARY KEY,
        identity_key TEXT NOT NULL UNIQUE,
        platform TEXT NOT NULL DEFAULT 'web',
        external_user_id TEXT,
        cell_index INTEGER NOT NULL CHECK (cell_index >= 0 AND cell_index < 2624),
        color TEXT NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(
      `INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color)
       SELECT 'legacy:visitor:' || n, 'web', 'visitor-' || n, 1000 + n, '#ff3b70'
       FROM generate_series(0, 119) AS n`
    );

    const store = await createStore(pool);
    const migrated = await store.aggregate();
    assert.equal(migrated.length, 120);
    assert.equal(migrated[0].cellIndex, 0);
    assert.equal(migrated.at(-1).cellIndex, 119);
    assert.equal(await store.count(), 120);

    const allocated = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        store.add('test:visitor:' + index, '#53d6a5')
      )
    );
    const allCells = [...Array.from({ length: 120 }, (_, index) => index), ...allocated];
    assert.equal(new Set(allCells).size, 220);
    assert.equal(await store.count(), 220);

    await store.add('web:inviter', '#ff3b70', 'web', 'inviter');
    const referralToken = await store.createReferralToken('web:inviter');
    const referralTokenHash = createHash('sha256').update(referralToken).digest('hex');
    await store.add('web:invited', '#42bfff', 'web', 'invited', referralTokenHash);
    assert.equal(await store.referralCount('web:inviter'), 1);

    const lateToken = await store.createReferralToken('web:late-inviter');
    const lateTokenHash = createHash('sha256').update(lateToken).digest('hex');
    await store.add('web:late-invited', '#42bfff', 'web', 'late-invited', lateTokenHash);
    assert.equal(await store.referralCount('web:late-inviter'), 0);
    await store.add('web:late-inviter', '#ff3b70', 'web', 'late-inviter');
    assert.equal(await store.referralCount('web:late-inviter'), 0);

    await assert.rejects(
      pool.query(
        "INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ('invalid:cell','web','invalid',1368,'#ff0000')"
      ),
      error => error.code === '23514'
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color)
        SELECT identity_key, 'web', 'duplicate', 222, '#00ff00'
        FROM contributions ORDER BY identity_key LIMIT 1
      `),
      error => error.code === '23505'
    );
  } finally {
    await pool.end();
  }
});
