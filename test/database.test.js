import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPool, createStore } from '../server.js';

test('Postgres migrates old heart records to the 100-pixel capacity', { skip: !process.env.DATABASE_URL }, async () => {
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
       FROM generate_series(0, 59) AS n`
    );

    const store = await createStore(pool);
    const migrated = await store.aggregate();
    assert.equal(migrated.length, 60);
    assert.equal(migrated[0].cellIndex, 0);
    assert.equal(migrated.at(-1).cellIndex, 59);
    assert.equal(await store.count(), 60);

    const referralCells = [];
    referralCells.push(await store.add('web:inviter', '#ff3b70', 'web', 'inviter'));
    const referralToken = await store.createReferralToken('web:inviter');
    const referralTokenHash = createHash('sha256').update(referralToken).digest('hex');
    referralCells.push(await store.add('web:invited', '#42bfff', 'web', 'invited', referralTokenHash));
    assert.equal(await store.referralCount('web:inviter'), 1);

    const lateToken = await store.createReferralToken('web:late-inviter');
    const lateTokenHash = createHash('sha256').update(lateToken).digest('hex');
    referralCells.push(await store.add('web:late-invited', '#42bfff', 'web', 'late-invited', lateTokenHash));
    assert.equal(await store.referralCount('web:late-inviter'), 0);
    referralCells.push(await store.add('web:late-inviter', '#ff3b70', 'web', 'late-inviter'));
    assert.equal(await store.referralCount('web:late-inviter'), 0);

    const linkCode = await store.createLinkCode('web:inviter');
    await store.linkExternalAccount(linkCode, 'telegram', 'telegram-user-1');
    assert.equal(await store.hasContributed('telegram:telegram-user-1'), true);
    assert.deepEqual(await store.linkedPlatforms('web:inviter'), ['telegram']);
    const secondLinkCode = await store.createLinkCode('web:inviter');
    await store.linkExternalAccount(secondLinkCode, 'vk', 'vk-user-1');
    assert.deepEqual((await store.linkedPlatforms('web:inviter')).sort(), ['telegram','vk']);

    const renewedBrowserCode = await store.createLinkCode('web:new-browser-session');
    await store.linkExternalAccount(renewedBrowserCode, 'telegram', 'telegram-user-1');
    assert.equal(await store.hasContributed('web:new-browser-session'), true);
    assert.deepEqual((await store.linkedPlatforms('web:new-browser-session')).sort(), ['telegram','vk']);

    const duplicateWebCell = await store.add('web:duplicate-a', '#ff3b70', 'web', 'duplicate-a');
    const duplicateTelegramCell = await store.add('telegram:duplicate-b', '#42bfff', 'telegram', 'duplicate-b');
    const beforeMerge = await store.count();
    const mergeCode = await store.createLinkCode('web:duplicate-a');
    await store.linkExternalAccount(mergeCode, 'telegram', 'duplicate-b');
    assert.equal(await store.count(), beforeMerge - 1);
    assert.equal(await store.hasContributed('web:duplicate-a'), true);
    assert.equal(await store.hasContributed('telegram:duplicate-b'), true);
    const mergedCells = await store.aggregate();
    assert.ok(mergedCells.some(cell => cell.cellIndex === duplicateWebCell));
    assert.ok(!mergedCells.some(cell => cell.cellIndex === duplicateTelegramCell));

    const raceCode = await store.createLinkCode('web:race-session');
    const beforeRace = await store.count();
    await Promise.allSettled([
      store.add('web:race-session', '#ff3b70', 'web', 'race-session'),
      store.add('telegram:race-user', '#42bfff', 'telegram', 'race-user'),
      store.linkExternalAccount(raceCode, 'telegram', 'race-user')
    ]);
    assert.equal(await store.count(), beforeRace + 1);
    assert.equal(await store.hasContributed('web:race-session'), true);
    assert.equal(await store.hasContributed('telegram:race-user'), true);

    const allocated = await Promise.all(
      Array.from({ length: 34 }, (_, index) =>
        store.add('test:visitor:' + index, '#53d6a5')
      )
    );
    const allCells = await store.aggregate();
    assert.equal(allCells.length, 100);
    assert.equal(new Set(allCells.map(cell => cell.cellIndex)).size, 100);
    assert.equal(await store.count(), 100);

    await assert.rejects(
      pool.query(
        "INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color) VALUES ('invalid:cell','web','invalid',100,'#ff0000')"
      ),
      error => error.code === '23514'
    );
    await assert.rejects(
      pool.query(`
        INSERT INTO contributions(identity_key, platform, external_user_id, cell_index, color)
        SELECT identity_key, 'web', 'duplicate', 22, '#00ff00'
        FROM contributions ORDER BY identity_key LIMIT 1
      `),
      error => error.code === '23505'
    );
  } finally {
    await pool.end();
  }
});
