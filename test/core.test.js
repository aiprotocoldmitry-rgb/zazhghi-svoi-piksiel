import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createAppServer, getValidHeartCellIndices, isAllowedVkPhotoUrl, isValidHeartCell, isValidImageBuffer } from '../server.js';

const CAPACITY = 100;

function memoryStore() {
  const rows = new Map();
  const referrals = new Map();
  const referralTokens = new Map();
  const stories = [];
  return {
    async health() {},
    async hasContributed(key) { return rows.has(key); },
    async count() { return rows.size; },
    async getStories() { return stories; },
    async addStory(platform, externalUserId, objectKey, contentType) { stories.push({ platform, externalUserId, objectKey, contentType }); },
    async referralCount(key) { return rows.has(key) ? [...referrals.values()].filter(value => value === key).length : 0; },
    async createReferralToken(identityKey) {
      const token = randomBytes(32).toString('base64url');
      referralTokens.set(createHash('sha256').update(token).digest('hex'), identityKey);
      return token;
    },
    async aggregate() {
      return [...rows.values()].map(row => ({ cellIndex: row.cellIndex, color: row.color, count: 1 }));
    },
    async add(key, color, platform = 'web', externalUserId = null, referrerTokenHash = null) {
      if (rows.has(key)) { const error = new Error('duplicate identity'); error.code = '23505'; throw error; }
      if (rows.size >= CAPACITY) { const error = new Error('full'); error.code = 'CAPACITY_REACHED'; throw error; }
      const occupied = new Set([...rows.values()].map(row => row.cellIndex));
      const cellIndex = Array.from({ length: CAPACITY }, (_, i) => i).find(i => !occupied.has(i));
      rows.set(key, { cellIndex, color });
      const referrerKey = referralTokens.get(referrerTokenHash);
      if (referrerKey && referrerKey !== key && rows.has(referrerKey) && !referrals.has(key)) referrals.set(key, referrerKey);
      return cellIndex;
    }
  };
}
async function withServer(fn, store = memoryStore(), photoStorage = async () => 'story/test.jpg') {
  const app = createAppServer({ store, port: 0, photoStorage });
  const address = await app.listen();
  try { await fn('http://127.0.0.1:' + address.port, store); }
  finally { await app.close(); }
}
const sessionCookies = new Map();
async function contribute(base, viewerId, color = '#ff3b70', cookieOverride = null, referrerToken = '') {
  let cookie = cookieOverride || sessionCookies.get(base + viewerId);
  if (!cookie) {
    const session = await fetch(base + '/api/session');
    cookie = (session.headers.get('set-cookie') || '').split(';')[0];
    sessionCookies.set(base + viewerId, cookie);
  }
  return fetch(base + '/api/contribute', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ color, referrerToken }) });
}

async function referralCount(base, cookie) {
  const response = await fetch(base + '/api/referral-count', { headers: cookie ? { cookie } : {} });
  return response.json();
}

test('photo validation checks actual JPEG, PNG and WebP signatures', () => {
  assert.equal(isValidImageBuffer(Buffer.from([0xff,0xd8,0xff,0x00]), 'image/jpeg'), true);
  assert.equal(isValidImageBuffer(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), 'image/png'), true);
  assert.equal(isValidImageBuffer(Buffer.from('RIFF0000WEBP'), 'image/webp'), true);
  assert.equal(isValidImageBuffer(Buffer.from('not an image'), 'image/jpeg'), false);
  assert.equal(isValidImageBuffer(Buffer.from([0xff,0xd8,0xff]), 'image/png'), false);
});

test('website photo upload requires a contribution and stores only validated images', async () => {
  const store = memoryStore();
  await withServer(async base => {
    const unregistered = await fetch(base + '/api/session');
    const unregisteredCookie = (unregistered.headers.get('set-cookie') || '').split(';')[0];
    const denied = await fetch(base + '/api/story/upload', {
      method: 'POST', headers: { cookie: unregisteredCookie, 'content-type': 'image/jpeg' },
      body: Buffer.from([0xff,0xd8,0xff])
    });
    assert.equal(denied.status, 403);

    const contribution = await contribute(base, '00000000000000000000000000000091');
    assert.equal(contribution.status, 201);
    const cookie = sessionCookies.get(base + '00000000000000000000000000000091');
    const invalid = await fetch(base + '/api/story/upload', {
      method: 'POST', headers: { cookie, 'content-type': 'image/jpeg' },
      body: Buffer.from('not a photo')
    });
    assert.equal(invalid.status, 400);

    const uploaded = await fetch(base + '/api/story/upload', {
      method: 'POST', headers: { cookie, 'content-type': 'image/jpeg' },
      body: Buffer.from([0xff,0xd8,0xff,0x00])
    });
    assert.equal(uploaded.status, 201);
    assert.equal((await store.getStories()).length, 1);

    const oversizedPhoto = Buffer.alloc(10 * 1024 * 1024 + 1);
    oversizedPhoto.set([0xff,0xd8,0xff]);
    const oversized = await fetch(base + '/api/story/upload', {
      method: 'POST', headers: { cookie, 'content-type': 'image/jpeg' }, body: oversizedPhoto
    });
    assert.equal(oversized.status, 413);
    assert.equal((await store.getStories()).length, 1);
  }, store, async () => 'story/test.jpg');
});

test('VK photo downloads accept only HTTPS URLs on VK image hosts', () => {
  assert.equal(isAllowedVkPhotoUrl('https://sun9-12.userapi.com/photo.jpg'), true);
  assert.equal(isAllowedVkPhotoUrl('https://vk.com/photo.jpg'), true);
  assert.equal(isAllowedVkPhotoUrl('http://sun9-12.userapi.com/photo.jpg'), false);
  assert.equal(isAllowedVkPhotoUrl('https://evil.example/photo.jpg'), false);
  assert.equal(isAllowedVkPhotoUrl('https://userapi.com.evil.example/photo.jpg'), false);
  assert.equal(isAllowedVkPhotoUrl('not a url'), false);
});

test('Railway session cookies are HttpOnly, SameSite and Secure', async () => {
  const previous = process.env.RAILWAY_ENVIRONMENT;
  process.env.RAILWAY_ENVIRONMENT = 'production';
  try {
    await withServer(async base => {
      const response = await fetch(base + '/api/session');
      const cookie = response.headers.get('set-cookie') || '';
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Lax/);
      assert.match(cookie, /Secure/);
      assert.match(cookie, /Max-Age=31536000/);
    });
  } finally {
    if (previous === undefined) delete process.env.RAILWAY_ENVIRONMENT;
    else process.env.RAILWAY_ENVIRONMENT = previous;
  }
});

test('API responses include browser security headers and malformed cookies do not crash requests', async () => withServer(async base => {
  const response = await fetch(base + '/api/contribution-status', { headers: { cookie: 'pixel-heart-session=%E0%A4%A' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(response.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  assert.equal((await response.json()).contributed, false);
}));

test('the photo story endpoint returns an empty collection when no photos exist', async () => withServer(async base => {
  const response = await fetch(base + '/api/story');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { stories: [] });
}));

test('public referral tokens are opaque and do not expose the private session id', async () => withServer(async base => {
  const response = await fetch(base + '/api/session');
  const data = await response.json();
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  const sessionId = decodeURIComponent(cookie.split('=')[1]);
  assert.equal(response.status, 200);
  assert.deepEqual(data, { ok: true });

  const linkResponse = await fetch(base + '/api/referral-link', { headers: { cookie } });
  const linkData = await linkResponse.json();
  assert.equal(linkResponse.status, 200);
  assert.match(linkData.referralToken, /^[A-Za-z0-9_-]{40,100}$/);
  assert.notEqual(linkData.referralToken, sessionId);
}));

test('the heart exposes exactly 100 valid pixel indices', () => {
  const indices = getValidHeartCellIndices();
  assert.equal(indices.length, CAPACITY);
  assert.equal(new Set(indices).size, CAPACITY);
  assert.equal(indices[0], 0);
  assert.equal(indices.at(-1), CAPACITY - 1);
  assert.equal(isValidHeartCell(0), true);
  assert.equal(isValidHeartCell(CAPACITY - 1), true);
  assert.equal(isValidHeartCell(CAPACITY), false);
  assert.equal(isValidHeartCell(-1), false);
});

test('automatically assigns all 100 pixels and rejects the next participant', async () => withServer(async base => {
  const assigned = [];
  for (let i = 1; i <= CAPACITY; i++) {
    const response = await contribute(base, String(i).padStart(32, '0'));
    assert.equal(response.status, 201);
    assigned.push((await response.json()).cellIndex);
  }
  assert.equal(new Set(assigned).size, CAPACITY);
  assert.deepEqual([...assigned].sort((a,b)=>a-b), Array.from({length:CAPACITY},(_,i)=>i));
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.participants, CAPACITY);
  assert.equal(data.capacity, CAPACITY);
  assert.equal(data.remaining, 0);
  const full = await contribute(base, String(CAPACITY + 1).padStart(32, '0'));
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

test('a referral is counted only after both inviter and invited visitor have contributed', async () => withServer(async base => {
  const referrerLocalId = '00000000000000000000000000000021';
  const invitedId = '00000000000000000000000000000022';
  const referrerContribution = await contribute(base, referrerLocalId);
  assert.equal(referrerContribution.status, 201);
  const referrerCookie = sessionCookies.get(base + referrerLocalId);
  const tokenResponse = await fetch(base + '/api/referral-link', { headers: { cookie: referrerCookie } });
  const referrerToken = (await tokenResponse.json()).referralToken;
  assert.equal(tokenResponse.status, 200);
  assert.match(referrerToken, /^[A-Za-z0-9_-]{40,100}$/);

  const early = await fetch(base + '/api/referral', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ viewerId: invitedId, referrerToken })
  });
  assert.equal(early.status, 410);
  assert.equal((await referralCount(base, referrerCookie)).referrals, 0);

  const contribution = await contribute(base, invitedId, '#ff3b70', null, referrerToken);
  assert.equal(contribution.status, 201);
  assert.equal((await referralCount(base, referrerCookie)).referrals, 1);

  const duplicate = await contribute(base, invitedId, '#ff3b70', null, referrerToken);
  assert.equal(duplicate.status, 409);
  assert.equal((await referralCount(base, referrerCookie)).referrals, 1);
}));

test('a referral is not retroactively counted if the inviter participates after the invited visitor', async () => withServer(async base => {
  const referrerLocalId = '00000000000000000000000000000031';
  const invitedId = '00000000000000000000000000000032';
  const referrerSession = await fetch(base + '/api/session');
  const referrerCookie = (referrerSession.headers.get('set-cookie') || '').split(';')[0];
  const tokenResponse = await fetch(base + '/api/referral-link', { headers: { cookie: referrerCookie } });
  const referrerToken = (await tokenResponse.json()).referralToken;

  const invited = await contribute(base, invitedId, '#ff3b70', null, referrerToken);
  assert.equal(invited.status, 201);
  assert.equal((await referralCount(base, referrerCookie)).referrals, 0);

  const inviter = await contribute(base, referrerLocalId, '#ff3b70', referrerCookie);
  assert.equal(inviter.status, 201);
  assert.equal((await referralCount(base, referrerCookie)).referrals, 0);
}));

test('a browser identity can contribute only once', async () => withServer(async base => {
  const id = '00000000000000000000000000000001';
  assert.equal((await contribute(base, id)).status, 201);
  assert.equal((await contribute(base, id)).status, 409);
}));

test('stores different selected colors in different automatically assigned cells', async () => withServer(async base => {
  await contribute(base, '00000000000000000000000000000001', '#ff0000');
  await contribute(base, '00000000000000000000000000000002', '#00ff00');
  await contribute(base, '00000000000000000000000000000003', '#0000ff');
  const data = await (await fetch(base + '/api/heart')).json();
  assert.equal(data.cells.length, 3);
  assert.deepEqual(data.cells.map(x => x.color).sort(), ['#0000ff', '#00ff00', '#ff0000']);
  assert.equal(new Set(data.cells.map(x => x.cellIndex)).size, 3);
}));

test('concurrent participants receive different pixels automatically', async () => withServer(async base => {
  const requests = Array.from({length:25},(_,i)=>contribute(base,String(i+1).padStart(32,'0')));
  const responses = await Promise.all(requests);
  assert.ok(responses.every(response=>response.status===201));
  const indices = await Promise.all(responses.map(async response=>(await response.json()).cellIndex));
  assert.equal(new Set(indices).size,25);
}));

test('the visible pixel-art heart is symmetrical and contains exactly 100 empty cells', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(source, /COLS\s*=\s*12/);
  assert.match(source, /ROWS\s*=\s*12/);
  assert.match(source, /CELL\s*=\s*34/);
  assert.match(source, /HEART_CAPACITY\s*=\s*100/);
  const rows = [
    [1,2,9,10],
    [0,1,2,3,8,9,10,11],
    [0,1,2,3,4,7,8,9,10,11],
    [0,1,2,3,4,5,6,7,8,9,10,11],
    [0,1,2,3,4,5,6,7,8,9,10,11],
    [0,1,2,3,4,5,6,7,8,9,10,11],
    [0,1,2,3,4,5,6,7,8,9,10,11],
    [1,2,3,4,5,6,7,8,9,10],
    [2,3,4,5,6,7,8,9],
    [3,4,5,6,7,8],
    [4,5,6,7],
    [5,6]
  ];
  const geometryMatch = source.match(/const HEART_ROWS = (\[[\s\S]*?\n\]);/);
  assert.ok(geometryMatch, 'The rendered heart must declare its pixel rows.');
  assert.deepEqual(JSON.parse(geometryMatch[1]), rows, 'The rendered heart must use the exact approved 100-cell silhouette.');
  assert.equal(rows.flat().length, CAPACITY);
  assert.deepEqual(rows.map(row => row.length), [4,8,10,12,12,12,12,10,8,6,4,2]);
  for (const row of rows) {
    assert.deepEqual(row, [...row].reverse().map(col => 11-col).sort((a,b)=>a-b));
  }
  assert.equal(rows[2].length, 10);
  assert.equal(rows[3].length, 12);
  assert.match(source, /viewBox','0 0 480 420/);
  assert.match(html, /viewBox="0 0 480 420"/);
  assert.match(source, /class','cell'/);
  assert.doesNotMatch(source, /createElementNS\(NS,'polygon'\)/);
});

test('homepage matches the original visual, anonymity, referral and photo-story brief', async () => {
  const [html, css, app, server] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/style.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../server.js', import.meta.url), 'utf8')
  ]);
  assert.match(css, /body\{margin:0;background:#000000/);
  assert.doesNotMatch(css, /stroke-dasharray:\s*18\s+11/);
  assert.match(css, /stroke-dasharray:none/);
  assert.match(app, /attributeName','d'/);
  assert.match(app, /heart-pulse-duration/);
  assert.match(app, /heart-glow/);
  assert.match(app, /gem-stone/);
  assert.match(app, /ruby-like diamond glints/);
  assert.match(app, /Инкогнито\. Цвет:/);
  assert.equal((html.match(/class="swatch/g) || []).length, 8);
  for (const color of ['#ff3b70','#b9e8ff','#f3f0e8']) assert.ok(html.includes(color));
  assert.match(html, /Позвать друзей/);
  assert.match(html, /ОБЩАЯ ФОТОИСТОРИЯ/);
  assert.match(html, /class="ticker"/);
  assert.match(html, /ОДНО СЕРДЦЕ — МНОГО ЛЮДЕЙ/);
  assert.ok(html.includes('<h1>Зажги<br><em>свой пиксель</em></h1>'));
  assert.ok(html.indexOf('id="participate"') < html.indexOf('id="heart"'));
  assert.match(html, /viewBox="0 0 480 420"/);
  assert.match(html, /гуашевое сердечко/);
  assert.match(html, /link-code-create/);
  assert.match(server, /\/api\/telegram\/webhook/);
  assert.match(server, /\/api\/vk\/callback/);
  assert.match(server, /identity_aliases/);
});
