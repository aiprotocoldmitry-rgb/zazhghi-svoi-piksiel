import test from 'node:test';
import assert from 'node:assert/strict';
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
      "INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ($1,'web',$2,2000,'#ff3b70')",
      ['legacy:visitor', 'visitor']
    );

    const store = await createStore(pool);
    const migrated = await store.aggregate();
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].cellIndex, 0);

    const allocated = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        store.add('test:visitor:' + index, '#53d6a5')
      )
    );
    const allCells = [0, ...allocated];
    assert.equal(new Set(allCells).size, 26);
    assert.equal(await store.count(), 26);

    await assert.rejects(
      pool.query(
        "INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ('invalid:cell','web','invalid',1368,'#ff0000')"
      ),
      error => error.code === '23514'
    );
    await assert.rejects(
      store.add('legacy:visitor', '#00ff00'),
      error => error.code === '23505'
    );
  } finally {
    await pool.end();
  }
});
