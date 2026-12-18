import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server.js';

test('database stores more than one hundred contributions without a fixed cap', () => {
  const dir=mkdtempSync(join(tmpdir(),'heart-test-')); const store=createStore(join(dir,'test.sqlite'));
  try { for(let i=0;i<150;i++) store.add(`viewer-${String(i).padStart(16,'0')}`,i%2624,'#ff3b70'); assert.equal(store.count(),150); assert.equal(store.aggregate().reduce((n,x)=>n+x.count,0),150); }
  finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('each viewer can contribute only once', () => {
  const dir=mkdtempSync(join(tmpdir(),'heart-test-')); const store=createStore(join(dir,'test.sqlite'));
  try { store.add('viewer-000000000001',12,'#ff3b70'); assert.equal(store.has('viewer-000000000001'),true); assert.throws(()=>store.add('viewer-000000000001',13,'#42bfff')); assert.equal(store.count(),1); }
  finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('aggregates colors independently per visual cell', () => {
  const dir=mkdtempSync(join(tmpdir(),'heart-test-')); const store=createStore(join(dir,'test.sqlite'));
  try { store.add('viewer-000000000001',7,'#ff0000');store.add('viewer-000000000002',7,'#00ff00');store.add('viewer-000000000003',8,'#0000ff'); const rows=store.aggregate();assert.equal(rows.length,3);assert.equal(rows.filter(x=>x.cellIndex===7).reduce((n,x)=>n+x.count,0),2); }
  finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
});
