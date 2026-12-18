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
      if (rows.has(key)) { const error = new Error('duplicate identity'); error.code = '23505'; throw error; }
      if ([...rows.values()].some(row => row.cellIndex === cellIndex)) { const error = new Error('occupied cell'); error.code = 'CELL_TAKEN'; throw error; }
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

test('accepts exactly 100 unique contributions and rejects the 101st pixel', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  assert.equal(validCells.length, 100);
  for (let i = 1; i <= 100; i++) assert.equal((await contribute(base, String(i).padStart(32, '0'), validCells[i - 1])).status, 201);
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.participants, 100);
  assert.equal(data.capacity, 100);
  assert.equal(data.remaining, 0);
  assert.equal((await contribute(base, '00000000000000000000000000000101', 100)).status, 400);
}));
test('a browser identity can contribute only once', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  const firstCell = validCells[0];
  const secondCell = validCells[1];
  const id = '00000000000000000000000000000001';
  assert.equal((await contribute(base, id, firstCell)).status, 201);
  assert.equal((await contribute(base, id, secondCell)).status, 409);
}));
test('stores one color in each independently selected visual cell', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  await contribute(base, '00000000000000000000000000000001', validCells[0], '#ff0000');
  await contribute(base, '00000000000000000000000000000002', validCells[1], '#00ff00');
  await contribute(base, '00000000000000000000000000000003', validCells[2], '#0000ff');
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.cells.length, 3);
  assert.deepEqual(data.cells.map(x => x.color).sort(), ['#0000ff', '#00ff00', '#ff0000']);
}));
test('a visual cell cannot be claimed by two different browser identities', async () => withServer(async base => {
  const cell = getValidHeartCellIndices()[0];
  assert.equal((await contribute(base, '00000000000000000000000000000001', cell)).status, 201);
  const response = await contribute(base, '00000000000000000000000000000002', cell);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'CELL_TAKEN');
}));

test('accepts all 100 heart pixels and rejects indices outside the heart', async () => withServer(async base => {
  assert.equal(isValidHeartCell(0), true);
  assert.equal(isValidHeartCell(99), true);
  assert.equal(isValidHeartCell(100), false);
  assert.equal((await contribute(base, '00000000000000000000000000000001', 0)).status, 201);
  assert.equal((await contribute(base, '00000000000000000000000000000002', 100)).status, 400);
}));
