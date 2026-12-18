import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer, getValidHeartCellIndices, isValidHeartCell } from '../server.js';

function memoryStore() {
  const rows = new Map();
  return {
    async health() {},
    async count() { return rows.size; },
    async aggregate() {
      const groups = new Map();
      for (const row of rows.values()) {
        const key = row.cellIndex + ':' + row.color;
        const item = groups.get(key) || { cellIndex: row.cellIndex, color: row.color, count: 0 };
        item.count++;
        groups.set(key, item);
      }
      return [...groups.values()];
    },
    async add(key, cellIndex, color) {
      if (rows.has(key)) { const error = new Error('duplicate'); error.code = '23505'; throw error; }
      rows.set(key, { cellIndex, color });
    }
  };
}
async function withServer(fn) {
  const app = createAppServer({ store: memoryStore(), port: 0 });
  const address = await app.listen();
  try { await fn('http://127.0.0.1:' + address.port); }
  finally { await app.close(); }
}
async function contribute(base, viewerId, cellIndex, color = '#ff3b70') {
  return fetch(base + '/api/contribute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ viewerId, cellIndex, color }) });
}

test('accepts more than 100 unique contributions', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  assert.ok(validCells.length >= 150);
  for (let i = 1; i <= 150; i++) assert.equal((await contribute(base, String(i).padStart(32, '0'), validCells[i - 1])).status, 201);
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.participants, 150);
  assert.equal(data.cells.reduce((n, item) => n + item.count, 0), 150);
}));
test('a browser identity can contribute only once', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  const firstCell = validCells[0];
  const secondCell = validCells[1];
  const id = '00000000000000000000000000000001';
  assert.equal((await contribute(base, id, firstCell)).status, 201);
  assert.equal((await contribute(base, id, secondCell)).status, 409);
}));
test('aggregates colors independently per visual cell', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  const firstCell = validCells[0];
  const secondCell = validCells[1];
  await contribute(base, '00000000000000000000000000000001', firstCell, '#ff0000');
  await contribute(base, '00000000000000000000000000000002', firstCell, '#00ff00');
  await contribute(base, '00000000000000000000000000000003', secondCell, '#0000ff');
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.cells.length, 3);
  assert.equal(data.cells.filter(x => x.cellIndex === firstCell).reduce((n, x) => n + x.count, 0), 2);
}));

test('rejects grid positions outside the heart silhouette', async () => withServer(async base => {
  assert.equal(isValidHeartCell(0), false);
  const centerCell = 20 * 64 + 32;
  assert.equal(isValidHeartCell(centerCell), true);
  assert.equal((await contribute(base, '00000000000000000000000000000001', 0)).status, 400);
  assert.equal((await contribute(base, '00000000000000000000000000000002', centerCell)).status, 201);
}));
