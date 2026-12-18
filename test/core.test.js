import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createAppServer, getValidHeartCellIndices, isValidHeartCell } from '../server.js';

function memoryStore() {
  const rows = new Map();
  return {
    async health() {},
    async hasContributed(key) { return rows.has(key); },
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
    async add(key, color) {
      if (rows.has(key)) { const error = new Error('duplicate identity'); error.code = '23505'; throw error; }
      if (rows.size >= 100) { const error = new Error('full'); error.code = 'CAPACITY_REACHED'; throw error; }
      const occupied = new Set([...rows.values()].map(row => row.cellIndex));
      const cellIndex = Array.from({length:100},(_,i)=>i).find(i=>!occupied.has(i));
      rows.set(key, { cellIndex, color });
      return cellIndex;
    }
  };
}
async function withServer(fn) {
  const app = createAppServer({ store: memoryStore(), port: 0 });
  const address = await app.listen();
  try { await fn('http://127.0.0.1:' + address.port); }
  finally { await app.close(); }
}
const sessionCookies = new Map();
async function contribute(base, viewerId, color = '#ff3b70', cookieOverride = null) {
  let cookie = cookieOverride || sessionCookies.get(base + viewerId);
  if (!cookie) {
    const session = await fetch(base + '/api/session?viewerId=' + encodeURIComponent(viewerId));
    cookie = (session.headers.get('set-cookie') || '').split(';')[0];
    sessionCookies.set(base + viewerId, cookie);
  }
  return fetch(base + '/api/contribute', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ viewerId, color }) });
}

test('automatically assigns all 100 pixels and rejects the 101st participant', async () => withServer(async base => {
  const assigned = [];
  for (let i = 1; i <= 100; i++) {
    const response = await contribute(base, String(i).padStart(32, '0'));
    assert.equal(response.status, 201);
    assigned.push((await response.json()).cellIndex);
  }
  assert.equal(new Set(assigned).size, 100);
  assert.deepEqual([...assigned].sort((a,b)=>a-b), Array.from({length:100},(_,i)=>i));
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.participants, 100);
  assert.equal(data.capacity, 100);
  assert.equal(data.remaining, 0);
  const full = await contribute(base, '00000000000000000000000000000101');
  assert.equal(full.status, 409);
  assert.equal((await full.json()).full, true);
}));
test('an HttpOnly session cookie prevents a second contribution after the local referral id changes', async () => withServer(async base => {
  const originalId = '00000000000000000000000000000011';
  const first = await contribute(base, originalId);
  assert.equal(first.status, 201);
  const cookie = sessionCookies.get(base + originalId);
  const changedLocalId = '00000000000000000000000000000012';
  const second = await contribute(base, changedLocalId, '#00ff00', cookie);
  assert.equal(second.status, 409);
}));
test('a browser identity can contribute only once', async () => withServer(async base => {
  const id = '00000000000000000000000000000001';
  assert.equal((await contribute(base, id)).status, 201);
  assert.equal((await contribute(base, id)).status, 409);
}));
test('stores one color in each independently selected visual cell', async () => withServer(async base => {
  const validCells = getValidHeartCellIndices();
  await contribute(base, '00000000000000000000000000000001', '#ff0000');
  await contribute(base, '00000000000000000000000000000002', '#00ff00');
  await contribute(base, '00000000000000000000000000000003', '#0000ff');
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.cells.length, 3);
  assert.deepEqual(data.cells.map(x => x.color).sort(), ['#0000ff', '#00ff00', '#ff0000']);
}));
test('concurrent participants receive different pixels automatically', async () => withServer(async base => {
  const requests = Array.from({length:25},(_,i)=>contribute(base,String(i+1).padStart(32,'0')));
  const responses = await Promise.all(requests);
  assert.ok(responses.every(response=>response.status===201));
  const indices = await Promise.all(responses.map(async response=>(await response.json()).cellIndex));
  assert.equal(new Set(indices).size,25);
}));

test('the visible heart contains exactly 100 pixels and color selection lights one automatically', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const marker = 'const PIXEL_ROWS = ';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'pixel layout must be defined');
  const arrayStart = start + marker.length;
  const arrayEnd = source.indexOf(';', arrayStart);
  const rows = JSON.parse(source.slice(arrayStart, arrayEnd));
  assert.equal(rows.reduce((total, row) => total + row.length, 0), 100);
  assert.ok(source.includes("if(participationStarted&&!contributed){hintEl.textContent='Зажигаем твой пиксель…';contribute();}"));
});
