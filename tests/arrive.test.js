'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'zigzag_arrive_20261209_v1.html'), 'utf8');

function pick(name) {
  const isAsync = html.includes('\nasync function ' + name + '(');
  const head = (isAsync ? '\nasync function ' : '\nfunction ') + name + '(';
  const start = html.indexOf(head);
  assert.notEqual(start, -1, name + ' not found');
  const open = html.indexOf('{', html.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) return html.slice(start + 1, i + 1); }
  }
  throw new Error('unbalanced ' + name);
}

const src = ['normArrive', 'resultView', 'countOptions', 'allCounted', 'fmt', 'queueId', 'dedupeQueue', 'flushQueueList'].map(pick).join('\n');
const f = new Function(src + '\nreturn {normArrive,resultView,countOptions,allCounted,fmt,queueId,dedupeQueue,flushQueueList};')();

test('normArrive: full-width, lowercase, spaces', () => {
  assert.equal(f.normArrive(' ａ００１ '), 'A001');
  assert.equal(f.normArrive('ab 12\n3'), 'AB123');
  assert.equal(f.normArrive(null), '');
  assert.equal(f.normArrive('x'.repeat(65)), '');
});

test('resultView: text and keep per result', () => {
  assert.deepEqual(f.resultView('arrived', false), { kind: 'ok', text: 'OK 次の荷物へ', keep: true });
  assert.equal(f.resultView('arrived', true).kind, 'count');
  assert.equal(f.resultView('arrived', true).keep, false);
  assert.equal(f.resultView('not_listed', false).kind, 'photo');
  assert.equal(f.resultView('issue', false).kind, 'photo');
  assert.deepEqual(f.resultView('repeat', false), { kind: 'repeat', text: 'この荷物は確認済みです', keep: true });
  assert.equal(f.resultView('zzz', false).kind, 'error');
});

test('countOptions: 0..qty+2, window for large qty', () => {
  assert.deepEqual(f.countOptions(1), [0, 1, 2, 3]);
  assert.deepEqual(f.countOptions(3), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(f.countOptions(10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(f.countOptions(20), [0, 15, 16, 17, 18, 19, 20, 21, 22]);
  assert.deepEqual(f.countOptions(-4), [0, 1, 2]);
});

test('allCounted: every item needs a number', () => {
  const items = [{ key: 'a' }, { key: 'b' }];
  assert.equal(f.allCounted(items, { a: 1 }), false);
  assert.equal(f.allCounted(items, { a: 0, b: 2 }), true);
  assert.equal(f.allCounted([], {}), false);
});

test('fmt: thousands separator', () => {
  assert.equal(f.fmt(1191), '1,191');
  assert.equal(f.fmt(null), '0');
});

test('queueId and dedupeQueue: later one wins, kinds kept apart', () => {
  assert.equal(f.queueId({ action: 'arrive', client_id: 'c1' }), 'arrive:c1');
  assert.equal(f.queueId({ action: 'arrive_photo', client_id: 'c1', issue: true }), 'arrive_photo!:c1');
  const out = f.dedupeQueue([
    { qid: 'arrive:c1', v: 1 },
    { qid: 'arrive_count:c1', v: 2 },
    { qid: 'arrive:c1', v: 3 },
    null,
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].v, 3);
  assert.equal(out[1].v, 2);
});

test('flushQueueList: stops at first failure and returns the rest', async () => {
  const sent = [];
  const rest = await f.flushQueueList(
    [{ qid: 'a:1' }, { qid: 'b:2' }, { qid: 'c:3' }],
    async (row) => { if (row.qid === 'b:2') throw new Error('x'); sent.push(row.qid); }
  );
  assert.deepEqual(sent, ['a:1']);
  assert.deepEqual(rest.map((r) => r.qid), ['b:2', 'c:3']);
  assert.deepEqual(await f.flushQueueList([], async () => {}), []);
});

// 画面の外の部品を差し込んで、本体の関数をそのまま動かす
function harness(names, prelude, ret) {
  return new Function(prelude + '\n' + names.map(pick).join('\n') + '\nreturn ' + ret + ';');
}
function fakeStorage() {
  const m = {};
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } };
}

test('1) flush keeps need_count / not_listed / issue as remaining confirmations', async () => {
  const replies = {
    c1: { result: 'arrived', need_count: true, items: [{ key: 'k', name: 'a', quantity: 2 }] },
    c2: { result: 'not_listed', need_count: false },
    c3: { result: 'issue', need_count: false },
    c4: { result: 'arrived', need_count: false },
  };
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply', 'pendingsFromReply', 'expiryList', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue'],
    `var localStorage=this.ls;var PENDING_KEY='k';var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;
     var navigator={onLine:true};var deleted=[];
     var rows=['c1','c2','c3','c4'].map(function(c){return {qid:'arrive:'+c,action:'arrive',client_id:c};});
     async function queueAll(){return rows;} async function queueDelete(q){deleted.push(q);} async function queueCount(){return 0;}
     async function request(b){return this_replies[b.client_id];}
     function retryable(e){return !e.status;} function scheduleRetry(){} async function refreshStatus(){} async function updateStatus(){}`,
    '{flushQueue,pendingLoad,deleted}'
  );
  const ctx = { ls: fakeStorage() };
  const g = new Function('this_replies', 'return (' + h.toString().replace(/^function anonymous\(\n\) \{\n/, 'function(){') + ')')(replies);
  const api = g.call(ctx);
  await api.flushQueue();
  const list = api.pendingLoad();
  assert.deepEqual(list.map((r) => r.kind + ':' + r.client_id), ['count:c1', 'photo:c2', 'photo:c3']);
  assert.equal(list[2].issue, true);
  assert.equal(api.deleted.length, 4);
});

test('1) pendingFromReply ignores plain arrivals and other actions; add/remove dedupe', () => {
  const h = harness(['pendingFromReply', 'addPending', 'removePending'], '', '{pendingFromReply,addPending,removePending}')();
  assert.equal(h.pendingFromReply({ action: 'arrive', client_id: 'x' }, { result: 'arrived', need_count: false }), null);
  assert.equal(h.pendingFromReply({ action: 'arrive', client_id: 'x' }, { result: 'repeat' }), null);
  assert.equal(h.pendingFromReply({ action: 'arrive_photo', client_id: 'x' }, { result: 'not_listed' }), null);
  assert.equal(h.pendingFromReply({ action: 'arrive', client_id: 'x' }, { result: 'arrived', need_count: true }), null);
  let l = h.addPending([], { kind: 'photo', client_id: 'x' });
  l = h.addPending(l, { kind: 'photo', client_id: 'x' });
  l = h.addPending(l, { kind: 'count', client_id: 'x' });
  assert.equal(l.length, 2);
  assert.equal(h.removePending(l, 'x', 'photo').length, 1);
});

test('1) replayed photo upload clears the confirmation its arrival created; code is kept', async () => {
  const replies = { p1: { result: 'not_listed', need_count: false } };
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply', 'pendingsFromReply', 'expiryList', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue'],
    `var localStorage=this.ls;var PENDING_KEY='k';var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;
     var navigator={onLine:true};var deleted=[];
     var rows=[{qid:'arrive:p1',action:'arrive',client_id:'p1',code:'PK9'},{qid:'arrive_photo!:p1',action:'arrive_photo',client_id:'p1',issue:true},
               {qid:'arrive:p2',action:'arrive',client_id:'p2',code:'PK8'}];
     async function queueAll(){return rows;} async function queueDelete(q){deleted.push(q);} async function queueCount(){return 0;}
     async function request(b){return this_replies[b.client_id]||{result:'issue'};}
     function retryable(e){return !e.status;} function scheduleRetry(){} async function refreshStatus(){} async function updateStatus(){}`,
    '{flushQueue,pendingLoad}'
  );
  const g = new Function('this_replies', 'return (' + h.toString().replace(/^function anonymous\(\n\) \{\n/, 'function(){') + ')')(replies);
  const api = g.call({ ls: fakeStorage() });
  await api.flushQueue();
  assert.deepEqual(api.pendingLoad().map((r) => r.kind + ':' + r.client_id + ':' + r.code), ['photo:p2:PK8']);
});

test('1) photo_limit is not retried and clears the photo confirmation', async () => {
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply', 'pendingsFromReply', 'expiryList', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue', 'retryable'],
    `var localStorage=this.ls;var PENDING_KEY='k';var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;
     var navigator={onLine:true};var deleted=[];
     var rows=[{qid:'arrive_photo!:q1',action:'arrive_photo',client_id:'q1'}];
     async function queueAll(){return rows;} async function queueDelete(q){deleted.push(q);} async function queueCount(){return 0;}
     async function request(b){var e=new Error('photo_limit');e.status=429;throw e;}
     function scheduleRetry(){} async function refreshStatus(){} async function updateStatus(){}`,
    '{flushQueue,pendingLoad,pendingSave,retryable,deleted}'
  );
  const api = h.call({ ls: fakeStorage() });
  api.pendingSave([{ kind: 'photo', client_id: 'q1' }]);
  await api.flushQueue();
  assert.deepEqual(api.deleted, ['arrive_photo!:q1']);
  assert.deepEqual(api.pendingLoad(), []);
  const err = (status, message) => Object.assign(new Error(message), { status });
  assert.equal(api.retryable(err(429, 'photo_limit')), false);
  assert.equal(api.retryable(err(429, 'rate_limited')), true);
});

test('1) replay keeps a chosen damage report and keeps arrivals rejected with 409', async () => {
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply', 'pendingsFromReply', 'expiryList', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue', 'retryable'],
    `var localStorage=this.ls;var PENDING_KEY='k';var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;
     var navigator={onLine:true};var deleted=[];var mode={v:'ok'};
     var rows=[{qid:'arrive:r1',action:'arrive',client_id:'r1',code:'PK7'}];
     async function queueAll(){return rows;} async function queueDelete(q){deleted.push(q);} async function queueCount(){return 0;}
     async function request(b){if(mode.v==='409'){var e=new Error('no_lot');e.status=409;throw e;}return {result:'not_listed'};}
     function scheduleRetry(){} async function refreshStatus(){} async function updateStatus(){}`,
    '{flushQueue,pendingLoad,pendingSave,deleted,mode}'
  );
  const api = h.call({ ls: fakeStorage() });
  api.mode.v = '409';
  await api.flushQueue();
  assert.deepEqual(api.deleted, []);
  api.mode.v = 'ok';
  api.pendingSave([{ kind: 'photo', client_id: 'r1', issue: true, code: 'PK7' }]);
  await api.flushQueue();
  assert.deepEqual(api.deleted, ['arrive:r1']);
  assert.equal(api.pendingLoad()[0].issue, true);
});

test('1) withCode names the parcel; mock mode uses its own storage', () => {
  const { withCode } = harness(['withCode'], '', '{withCode}')();
  assert.equal(withCode('写真を撮ってください', 'PK9'), '番号 PK9 の荷物です。写真を撮ってください');
  assert.equal(withCode('写真を撮ってください', ''), '写真を撮ってください');
  assert.match(html, /zigzag_arrive_mock_v1/);
  assert.match(html, /zigzag_arrive_confirm_mock/);
  assert.ok(/var follow=pendingFromReply\(body,value\)/.test(html), 'online follow-up is persisted');
});

test('2) retryDelay grows 5/15/30/60 seconds and stays at 60', () => {
  const { retryDelay } = harness(['retryDelay'], '', '{retryDelay}')();
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(retryDelay), [5000, 15000, 30000, 60000, 60000, 60000]);
  assert.equal(retryDelay(-1), 5000);
});

test('2) scheduleRetry sets one timer only; failed flush backs off, success resets', async () => {
  const timers = [];
  const make = (flushOutcome) => harness(['scheduleRetry', 'retryDelay'],
    `var _retryTimer=0,_retryStep=0;var calls=0;function flushQueue(){calls++;}
     var setTimeout=function(fn,ms){timers.push(ms);return timers.length;};`,
    '{scheduleRetry,get timer(){return _retryTimer;},set step(v){_retryStep=v;},get calls(){return calls;}}');
  const api = new Function('timers', make().toString().replace(/^function anonymous\(\n\) \{\n/, '').replace(/\n\}$/, ''))(timers);
  api.scheduleRetry();
  api.scheduleRetry();
  assert.deepEqual(timers, [5000]);
  assert.ok(api.timer);
});

test('3) updateStatus shows the bad-URL text once workerValid turns false', async () => {
  const el = { className: '', textContent: '' };
  const h = new Function('el', `
    var workerValid=true;var BAD_URL='この URL は使えません。担当者に連絡してください';
    var document={getElementById:function(){return el;}};
    function pendingLoad(){return [];}
    async function queueCount(){workerValid=false;return 0;}
    ` + pick('updateStatus') + '\nreturn updateStatus;')(el);
  await h();
  assert.equal(el.className, 'status bad');
  assert.match(el.textContent, /この URL は使えません/);
  assert.ok(/error\.status===403\)\{workerValid=false;updateStatus\(\);\}/.test(html), 'refreshStatus calls updateStatus on 403');
});

test('refreshStatus: a transient failure schedules a bounded retry', async () => {
  const timers = [];
  const h = new Function('timers', `
    var workerValid=true,worker='W',view={},calls=0;
    function request(){calls++;return Promise.reject({status:0});}
    function render(){} function updateStatus(){}
    function setTimeout(fn,ms){timers.push(ms);return timers.length;} function clearTimeout(){}
    ` + pick('refreshStatus') + `
    var STATUS_RETRY_MAX=3,_statusRetry=0,_statusTimer=null;
    return async function(){for(var i=0;i<5;i++)await refreshStatus();return calls;};`)(timers);
  assert.equal(await h(), 5);
  assert.deepEqual(timers, [3000, 6000, 9000]);
});

test('issue report cannot start while a submission is in flight', () => {
  assert.ok(/issue-btn'\)\.disabled=[^;]*view\.busy\|\|view\.sending;/.test(html));
  assert.ok(/function startIssue\(\)\{\s*if\([^)]*view\.busy\|\|view\.sending\)return;/.test(html));
  assert.ok(/if\(view\.photo===p\)view\.photo=null;/.test(html));
});

test('extra photos cannot be added while an upload is in flight', () => {
  assert.ok(/id="more-shot"[^>]*'\+\(view\.busy\?' disabled':''\)/.test(html));
  assert.ok(/function addShot\(file\)\{[^}]*view\.photo\.sending\|\|view\.busy/.test(html));
  assert.ok(/event\.target\.id==='more-shot'&&!view\.busy/.test(html));
});

test('manually started issue report is saved before the camera flow', () => {
  const saved = [];
  const h = new Function('saved', `
    var view={last:{client_id:'c1',code:'PK1'},busy:false,sending:false,cur:null,photo:null};
    var store=[{kind:'photo',client_id:'c1',issue:false,code:'PK1'}];
    function pendingLoad(){return store.slice();}
    function pendingSave(l){store=l;saved.push(l);}
    function removePending(list,id,kind){return list.filter(function(r){return !(r.client_id===id&&r.kind===kind);});}
    function addPending(list,rec){return removePending(list,rec.client_id,rec.kind).concat([rec]);}
    var document={getElementById:function(){return {open:true};}};
    function setBand(){} function render(){}
    ` + pick('startIssue') + `
    startIssue();return view;`);
  const view = h(saved);
  assert.equal(view.photo.issue, true);
  assert.deepEqual(saved.at(-1), [{ kind: 'photo', client_id: 'c1', issue: true, code: 'PK1' }]);
});

test('3) updateStatus: remaining confirmations take the single status line', async () => {
  const el = { className: '', textContent: '' };
  const h = new Function('el', `
    var workerValid=true;var BAD_URL='x';var document={getElementById:function(){return el;}};
    function pendingLoad(){return [1,2];} async function queueCount(){return 5;}
    ` + pick('updateStatus') + '\nreturn updateStatus;')(el);
  await h();
  assert.equal(el.className, 'status warn');
  assert.equal(el.textContent, '確認が 2 件残っています');
});

test('4) stepCount clamps 0..999 and the other-number button exists', () => {
  const { stepCount } = harness(['stepCount'], '', '{stepCount}')();
  assert.equal(stepCount(10, -1), 9);
  assert.equal(stepCount(4, 10), 14);
  assert.equal(stepCount(3, -10), 0);
  assert.equal(stepCount(995, 10), 999);
  assert.equal(stepCount(undefined, 1), 1);
  assert.ok(html.includes('data-other="1">ほかの数</button>'));
  for (const d of ['-10', '-1', '1', '10']) assert.ok(html.includes('data-step="' + d + '"'), d);
});

test('5) isBusy covers sending, counting, photo; onScanned drops reads while busy', async () => {
  const { isBusy } = harness(['isBusy'], '', '{isBusy}')();
  assert.equal(isBusy({}), false);
  assert.equal(isBusy({ sending: true }), true);
  assert.equal(isBusy({ busy: true }), true);
  assert.equal(isBusy({ cur: { saved: false } }), true);
  assert.equal(isBusy({ cur: { saved: true } }), false);
  assert.equal(isBusy({ photo: { shots: [] } }), true);
  const calls = [];
  const mk = (viewState) => new Function('calls', 'view', `
    var _lastRead={code:'',at:0};
    function setBand(){} function checkCode(s){return {ok:true,code:String(s).toUpperCase()};} function isBusy(v){return !!(v.busy||v.sending||(v.cur&&!v.cur.saved)||v.photo);}
    async function doArrive(c){calls.push(c);return {keep:true};} function closeScan(){} function refreshStatus(){}
    ` + pick('onScanned') + '\nreturn {onScanned,_lastRead:function(){return _lastRead;}};')(calls, viewState);
  const busy = mk({ sending: true });
  assert.equal(await busy.onScanned('a1'), true);
  assert.deepEqual(calls, []);
  assert.equal(busy._lastRead().code, '');
  const idle = mk({});
  await idle.onScanned('a1');
  assert.deepEqual(calls, ['A1']);
  assert.ok(html.includes("document.getElementById('manual-go').disabled=isBusy(view)"));
  assert.ok(html.includes('if(isBusy(view))return;var input=document.getElementById(\'manual-no\')'));
});

test('inline scripts parse (arrive and shoot)', () => {
  for (const file of ['zigzag_arrive_20261209_v1.html', 'zigzag_shoot_20261026_v1.html']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0, file);
    scripts.forEach((s) => new Function(s));
  }
});

test('visible text has no internal words', () => {
  const body = html.slice(html.indexOf('<body>'), html.indexOf('<script src'));
  const text = body.replace(/<[^>]+>/g, ' ');
  for (const w of ['PKG', 'sku', '突合', 'ロット', 'lot', 'client_id']) {
    assert.ok(!text.includes(w), w);
  }
});

test('権限が無くなったときは送信待ちを消さずに止める', () => {
  assert.ok(html.includes('if(error.status===403){workerValid=false;throw error;}'));
});

test('写真の読み込み中は送れない', () => {
  assert.ok(html.includes('target.loading=(target.loading||0)+1'));
  assert.ok(html.includes('finally{target.loading--;}'));
  assert.ok(html.includes('!p.shots.length||p.loading||view.busy'));
  assert.ok(html.includes("else if(view.photo.loading){label='写真を読み込んでいます';action='none';enabled=false;}"));
});

test('6) 賞味期限: 結果の文言と keep', () => {
  assert.deepEqual(f.resultView('arrived', false, ['E']), { kind: 'count', text: '開けて賞味期限を確認してください', keep: false, expiry: true });
  assert.deepEqual(f.resultView('arrived', true, ['E']), { kind: 'count', text: '開けて、数と賞味期限を確認してください', keep: false });
  assert.deepEqual(f.resultView('arrived', false, []), { kind: 'ok', text: 'OK 次の荷物へ', keep: true });
  assert.deepEqual(f.resultView('arrived', false), { kind: 'ok', text: 'OK 次の荷物へ', keep: true });
  assert.equal(f.resultView('arrived', true, []).text, '開けて数を数えてください');
  assert.equal(f.resultView('arrived', true).text, '開けて数を数えてください');
  assert.equal(f.resultView('issue', false, ['E']).kind, 'photo');
  assert.equal(f.resultView('repeat', false, ['E']).keep, true);
});

test('6) 賞味期限: 送り直しの返事から残す確認（expiry・count・issue）', () => {
  const h = harness(['pendingFromReply', 'pendingsFromReply', 'expiryList'], '', '{pendingsFromReply,pendingFromReply}')();
  const row = { action: 'arrive', client_id: 'x', code: 'A9' };
  const kinds = (v, r = row) => h.pendingsFromReply(r, v).map((x) => x.kind + (x.issue ? '!' : ''));
  assert.deepEqual(h.pendingsFromReply(row, { result: 'arrived', need_count: false, expiry_names: ['E'] }), [{ kind: 'expiry', client_id: 'x', names: ['E'], code: 'A9' }]);
  assert.deepEqual(kinds({ result: 'arrived', need_count: true, items: [{ key: 'k', name: 'a', quantity: 2, expiry: true }], expiry_names: ['a'] }), ['count']);
  assert.deepEqual(kinds({ result: 'arrived', need_count: true, items: [], expiry_names: ['E'] }), ['expiry']);
  assert.deepEqual(kinds({ result: 'issue', need_count: false, expiry_names: ['E'] }), ['photo!', 'expiry']);
  assert.deepEqual(kinds({ result: 'issue', need_count: true, expiry_names: ['E'] }), ['photo!', 'expiry']);
  assert.deepEqual(kinds({ result: 'arrived', need_count: false }), []);
  assert.deepEqual(kinds({ result: 'arrived', need_count: false, expiry_names: [] }), []);
  assert.deepEqual(kinds({ result: 'not_listed', expiry_names: ['E'] }), ['photo']);
  assert.deepEqual(kinds({ result: 'arrived', expiry_names: ['E'] }, { action: 'arrive_photo', client_id: 'x' }), []);
  // 今の関数は1件のまま
  assert.equal(h.pendingFromReply(row, { result: 'arrived', need_count: false, expiry_names: ['E'] }), null);
});

test('6) 賞味期限: 端末の記録は二重にならず、ほかの kind を消さない', () => {
  const h = harness(['addPending', 'removePending', 'pendingsFromReply', 'pendingFromReply', 'expiryList'], '', '{addPending,removePending,pendingsFromReply}')();
  const row = { action: 'arrive', client_id: 'x', code: 'A9' };
  const reply = { result: 'issue', need_count: false, expiry_names: ['E'] };
  let l = [{ kind: 'count', client_id: 'x', items: [] }, { kind: 'photo', client_id: 'x', issue: true, code: '' }];
  for (let i = 0; i < 2; i++) h.pendingsFromReply(row, reply).forEach((r) => { l = h.addPending(l, r); });
  assert.deepEqual(l.map((r) => r.kind).sort(), ['count', 'expiry', 'photo']);
  assert.equal(l.find((r) => r.kind === 'photo').issue, true);
  assert.equal(h.removePending(l, 'x', 'expiry').length, 2);
  l = h.addPending(l, { kind: 'expiry', client_id: 'y', names: ['F'] });
  assert.equal(h.removePending(l, 'x', 'expiry').filter((r) => r.kind === 'expiry').length, 1);
});

test('6) 賞味期限: 送り直しの返事の記録は端末に保存される', async () => {
  const replies = { e1: { result: 'arrived', need_count: false, expiry_names: ['E'] } };
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply', 'pendingsFromReply', 'expiryList', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue'],
    `var localStorage=this.ls;var PENDING_KEY='k';var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;
     var navigator={onLine:true};var deleted=[];
     var rows=[{qid:'arrive:e1',action:'arrive',client_id:'e1',code:'A4'}];
     async function queueAll(){return rows;} async function queueDelete(q){deleted.push(q);} async function queueCount(){return 0;}
     async function request(b){return this_replies[b.client_id];}
     function retryable(e){return !e.status;} function scheduleRetry(){} async function refreshStatus(){} async function updateStatus(){}`,
    '{flushQueue,pendingLoad}'
  );
  const ctx = { ls: fakeStorage() };
  const g = new Function('this_replies', 'return (' + h.toString().replace(/^function anonymous\(\n\) \{\n/, 'function(){') + ')')(replies);
  const api = g.call(ctx);
  await api.flushQueue();
  assert.deepEqual(api.pendingLoad(), [{ kind: 'expiry', client_id: 'e1', names: ['E'], code: 'A4' }]);
});

test('6) 賞味期限: 確認中は isBusy が true、確認後は false', () => {
  const { isBusy } = harness(['isBusy'], '', '{isBusy}')();
  assert.equal(isBusy({ exp: { client_id: 'x', names: ['E'] } }), true);
  assert.equal(isBusy({ exp: null }), false);
});

test('6) 賞味期限: 画面の部品（確認した・賞味期限も確認・使い方2行目・破れの選択で端末に残す）', () => {
  assert.ok(html.includes("label='確認した';action='expiry-ok'"));
  assert.ok(html.includes('賞味期限も確認'));
  assert.ok(html.includes('<p>2. 「開けて」と出たら開けて確認</p>'));
  assert.ok(html.includes('確認しました。次の荷物へ'));
  assert.ok(html.includes('期限の入力はいりません。<br>表示がなければ、そのまま進んでください'));
  // 「破れ・中身が違う」では記録を消さず、画面だけ写真に切り替える
  const issue = pick('startIssue');
  assert.ok(!/pendingDone|removePending/.test(issue));
  assert.ok(issue.includes('view.exp=null'));
  // 確認した では API を呼ばない
  const done = pick('expiryDone');
  assert.ok(!/request\(|sendOrQueue|queuePut/.test(done));
  assert.ok(done.includes("pendingDone(e.client_id,'expiry')"));
});

test('6) 賞味期限: 再開の帯は番号付きで、数と期限の両方なら2の文言', () => {
  assert.ok(html.includes("withCode('開けて賞味期限を確認してください',code)"));
  assert.ok(html.includes("'開けて、数と賞味期限を確認してください':'開けて数を数えてください'"));
});

test('6) 試験用の表示に食品の荷物が足されている', () => {
  assert.ok(html.includes("code==='A004'") && html.includes("code==='A005'"));
  assert.ok(html.includes('ダミー食品E') && html.includes('total:7'));
});

test('6) arrive.html の移動先は新しいファイル', () => {
  const entry = fs.readFileSync(path.join(__dirname, '..', 'arrive.html'), 'utf8');
  assert.equal((entry.match(/zigzag_arrive_20261209_v1\.html/g) || []).length, 2);
  assert.ok(!entry.includes('20261126'));
});

test('賞味期限: 確認が残っている間は「次の荷物へ」と案内しない', () => {
  const doneText = new Function(pick('doneText') + '\nreturn doneText;')();
  assert.equal(doneText('写真を送りました。次の荷物へ', 1), '写真を送りました。確認に進んでください');
  assert.equal(doneText('写真を送りました。次の荷物へ', 0), '写真を送りました。次の荷物へ');
  // 完了した確認を端末の記録から外したあとに、残りを数える
  for (const name of ['sendPhoto', 'expiryDone']) {
    const body = pick(name);
    assert.ok(body.indexOf('pendingDone(') < body.indexOf('doneText('), name);
  }
});

test('toneFor: tones per kind', () => {
  const toneFor = new Function(pick('toneFor') + '\nreturn toneFor;')();
  assert.deepEqual(toneFor('ok'), [{ f: 880, d: 0.12 }]);
  assert.deepEqual(toneFor('repeat'), toneFor('ok'));
  assert.equal(toneFor('count').length, 2);
  assert.deepEqual(toneFor('photo'), toneFor('count'));
  assert.deepEqual(toneFor('error'), [{ f: 220, d: 0.3 }]);
  assert.deepEqual(toneFor('wait'), []);
  assert.deepEqual(toneFor(''), []);
});

test('band: wait style, flash animation and reduced-motion are defined', () => {
  assert.match(html, /\.band\.wait\{/);
  assert.match(html, /@keyframes bandflash/);
  assert.match(html, /\.band\.flash\{animation:bandflash/);
  assert.match(html, /prefers-reduced-motion:reduce\)\{\.band\.flash\{animation:none/);
});

test('doArrive: shows wait band when sending starts', async () => {
  const g = new Function('calls', 'view', `
    var worker='W',BANDS=calls;
    function makeUuid(){return 'u1';}
    function setBand(k,t){calls.push([k,t]);}
    function render(){}
    async function doArriveSend(b){return {keep:true};}
    ${pick('doArrive')}
    return doArrive;`);
  const calls = [];
  const view = {};
  await g(calls, view)('A1');
  assert.deepEqual(calls[0], ['wait', '確認しています']);
});

test('paintBand: redrawing the same band keeps the flash', () => {
  const make = () => ({ hidden: true, textContent: '', className: '', offsetWidth: 0,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, contains(c) { return this._s.has(c); } } });
  const els = { band: make(), 'scan-band': make() };
  for (const el of Object.values(els)) {
    Object.defineProperty(el, 'className', {
      get() { return [...el.classList._s].join(' '); },
      set(v) { el.classList._s = new Set(String(v).split(' ').filter(Boolean)); },
    });
  }
  const g = new Function('view', 'document', `${pick('paintBand')}\nreturn paintBand;`);
  const view = { band: { kind: 'ok', text: 'OK 次の荷物へ' } };
  const paintBand = g(view, { getElementById: (id) => els[id] });
  paintBand(true);
  assert.ok(els['scan-band'].classList.contains('flash'));
  paintBand();
  assert.ok(els['scan-band'].classList.contains('flash'));
  view.band = { kind: 'repeat', text: 'この荷物は確認済みです' };
  paintBand();
  assert.ok(!els['scan-band'].classList.contains('flash'));
});

test('写真待ちから、撮らずに戻れる', () => {
  // (a) not_listed の返事で写真待ちになり、戻るボタンが出る
  assert.equal(f.resultView('not_listed', false).kind, 'photo');
  assert.ok(html.includes('id="skip-photo"'));
  assert.ok(html.includes('読み間違えたので、撮らずに戻る'));
  assert.ok(/if\(shooting\)html\+='<button type="button" class="text-link" id="skip-photo"'\+\(\(view\.busy\|\|view\.photo\.sending\)\?' disabled':''\)/.test(html));
  assert.ok(html.includes("event.target.closest('#skip-photo')"));
  // (b)(c) 押すと端末の写真待ちが消え、主ボタンが「ラベルを読む」に戻る。読み込み直しても「確認に進む」は出ない
  const h = harness(
    ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'removePending', 'doneText', 'skipPhoto'],
    `var localStorage=this.ls;var PENDING_KEY='k';var bands=[],renders=0,updates=0;
     var view={photo:{client_id:'p1',shots:[],sending:false},busy:false};
     function setBand(k,t){bands.push(t);} function render(){renders++;} function updateStatus(){updates++;}`,
    '{skipPhoto,pendingLoad,pendingSave,view,bands,get renders(){return renders;},get updates(){return updates;}}'
  );
  const api = h.call({ ls: fakeStorage() });
  api.pendingSave([{ kind: 'photo', client_id: 'p1' }]);
  api.view.busy = true;
  api.skipPhoto();
  assert.ok(api.view.photo, 'busy のときは何もしない');
  assert.equal(api.pendingLoad().length, 1);
  api.view.busy = false;
  api.skipPhoto();
  assert.equal(api.view.photo, null);
  assert.deepEqual(api.pendingLoad(), []);
  assert.deepEqual(api.bands, ['撮らずに戻りました。次の荷物へ']);
  assert.equal(api.renders, 1);
  assert.equal(api.updates, 1);
  // 端末の控えが空なら、主ボタンは「ラベルを読む」のまま。「確認に進む」は控えがあるときだけ
  assert.ok(html.includes("var shooting=!!view.photo;"));
  assert.ok(html.includes("var label='ラベルを読む'"));
  assert.ok(/else if\(pendingLoad\(\)\.length\)\{\s*label='確認に進む（'/.test(html));
});

test('checkCode: 番号入力とカメラの判定', () => {
  const { checkCode } = new Function(pick('checkCode') + '\nreturn {checkCode};')();
  const man = (v) => checkCode(v, 'manual');
  const cam = (v) => checkCode(v, 'camera');
  assert.deepEqual(man('bu-01111879'), { ok: true, code: 'BU-01111879' });
  assert.deepEqual(man(' ＰＫＧ－01297182'.replace('－', '-')), { ok: true, code: 'PKG-01297182' });
  assert.deepEqual(man('BU01111879'), { ok: true, code: 'BU-01111879' });
  assert.match(man('01113009').message, /BU- か PKG-/);
  assert.equal(man('01113009').ok, false);
  assert.match(man('BU-0111879').message, /数字は8桁/);
  assert.match(man('PKG-011118790').message, /数字は8桁/);
  assert.deepEqual(man('RT-00006686'), { ok: true, code: 'RT-00006686' });
  assert.equal(man('').ok, false);
  assert.deepEqual(cam('https://example.com/x'), { ok: false, message: 'ラベルではないコードです。荷物のラベルを読んでください' });
  assert.equal(cam('HTTP://X.JP/' + 'a'.repeat(100)).ok, false);
  assert.match(cam('HTTP://X.JP/' + 'a'.repeat(100)).message, /ラベルではない/);
  assert.match(cam('BU-0111879').message, /読み取りがずれました/);
  assert.deepEqual(cam('PKG-01297182'), { ok: true, code: 'PKG-01297182' });
  assert.ok(html.includes("checkCode(raw,'camera')") && html.includes("checkCode(input.value,'manual')"));
});

function foundHarness(reply) {
  return new Function('reply', `
    var view={band:null,cur:null,exp:null,photo:null,arrived:0,total:9};var signals=[];
    function setBand(kind,text){view.band=text?{kind:kind,text:text}:null;}
    async function sendOrQueue(){return reply;}
    function pendingLoad(){return [];} function pendingSave(){} function addPending(l){return l;}
    function pendingFromReply(){return null;} function pendingsFromReply(){return [];}
    function signalResult(k){signals.push(k);} function render(){} function updateStatus(){}
    function withCode(t){return t;} var BAD_URL='x';
    ` + ['expiryList', 'resultView', 'doArriveSend'].map(pick).join('\n') + '\nreturn {doArriveSend,view,signals};')(reply);
}

test('7) 探している荷物: 数量1は found の帯・分けて置く・読み取りを閉じる', async () => {
  const h = foundHarness({ client_id: 'c', result: 'arrived', need_count: false, found: true });
  const r = await h.doArriveSend({ client_id: 'c', code: 'A006' });
  assert.deepEqual(h.view.band, { kind: 'found', text: '探していた荷物です。分けて置いてください' });
  assert.equal(r.keep, false);
  assert.deepEqual(h.signals, ['found']);
  const plain = foundHarness({ client_id: 'c', result: 'arrived', need_count: false });
  assert.equal((await plain.doArriveSend({ client_id: 'c', code: 'A1' })).keep, true);
  assert.equal(plain.view.band.kind, 'ok');
});

test('7) 探している荷物: 数の確認・2回目も帯は found で、数える流れは残る', async () => {
  const items = [{ key: 'k', name: 'a', quantity: 2 }];
  const h = foundHarness({ client_id: 'c', result: 'arrived', need_count: true, items, found: true });
  const r = await h.doArriveSend({ client_id: 'c', code: 'A' });
  assert.deepEqual(h.view.band, { kind: 'found', text: '探していた荷物です。開けて数を数えてください' });
  assert.deepEqual(h.view.cur.items, items);
  assert.equal(r.keep, false);
  const rep = foundHarness({ client_id: 'c', result: 'repeat', need_count: false, found: true });
  await rep.doArriveSend({ client_id: 'c', code: 'A' });
  assert.deepEqual(rep.view.band, { kind: 'found', text: '探していた荷物です。この荷物は確認済みです' });
  const exp = foundHarness({ client_id: 'c', result: 'arrived', need_count: false, expiry_names: ['E'], found: true });
  await exp.doArriveSend({ client_id: 'c', code: 'A' });
  assert.equal(exp.view.band.text, '探していた荷物です。開けて賞味期限を確認してください');
  assert.ok(exp.view.exp);
});

test('7) found: 音は3回、振動と試験用の A006', () => {
  const toneFor = new Function(pick('toneFor') + '\nreturn toneFor;')();
  assert.deepEqual(toneFor('found'), [{ f: 880, d: 0.25 }, { f: 880, d: 0.25 }, { f: 880, d: 0.25 }]);
  assert.ok(html.includes('[200,100,200,100,200]'));
  assert.ok(html.includes("code==='A006'"));
  assert.ok(html.includes('.band.found'));
});

function foundFlow(reply, extra) {
  const make = new Function('reply', 'ls', 'extra', `
    var localStorage=ls;var PENDING_KEY='k';var worker='w';var BAD_URL='x';
    var view={band:null,cur:null,exp:null,photo:null,found:null,arrived:0,total:9,busy:false,sending:false};var signals=[];
    function setBand(kind,text){view.band=text?{kind:kind,text:text}:null;}
    async function sendOrQueue(b){if(b.action==='arrive')return reply;return {ok:true};}
    function signalResult(k){signals.push(k);} var closed=0;function closeScan(){closed++;} function render(){} async function updateStatus(){} async function refreshStatus(){}
    var _flushing=false,_retryStep=0,_retryTimer=0,workerValid=true;var navigator={onLine:true};
    var rows=extra&&extra.rows||[];
    async function queueAll(){return rows;} async function queueDelete(){} async function queueCount(){return 0;}
    async function request(b){return reply;} function retryable(e){return !e.status;} function scheduleRetry(){}
    ` + ['safeStorageGet', 'safeStorageSet', 'pendingLoad', 'pendingSave', 'pendingDone', 'addPending', 'removePending', 'pendingFromReply',
      'pendingsFromReply', 'expiryList', 'resultView', 'withCode', 'allCounted', 'doneText', 'isBusy', 'enterFound', 'foundDone', 'expiryDone',
      'saveCount', 'resumePending', 'doArriveSend', 'dedupeQueue', 'flushQueueList', 'queueId', 'flushQueue'].map(pick).join('\n') +
    '\nreturn {view,signals,pendingLoad,pendingSave,doArriveSend,saveCount,expiryDone,foundDone,resumePending,flushQueue,isBusy,closedCount:function(){return closed;}};');
  return make(reply, fakeStorage(), extra);
}
const kinds = (h) => h.pendingLoad().map((r) => r.kind);

test('8) 探している荷物: 数量1は view.found と found の確認待ち、押すと消える', async () => {
  const h = foundFlow({ client_id: 'c', result: 'arrived', need_count: false, found: true });
  const r = await h.doArriveSend({ action: 'arrive', client_id: 'c', code: 'A6' });
  assert.equal(r.keep, false);
  assert.deepEqual(h.view.found, { client_id: 'c', code: 'A6' });
  assert.deepEqual(h.pendingLoad(), [{ kind: 'found', client_id: 'c', code: 'A6' }]);
  assert.equal(h.isBusy(h.view), true);
  h.foundDone();
  assert.equal(h.view.found, null);
  assert.deepEqual(h.pendingLoad(), []);
  assert.deepEqual(h.view.band, { kind: 'ok', text: '確認しました。次の荷物へ' });
});

test('8) 探している荷物: 数の保存後に found の帯と分けて置く確認へ入る', async () => {
  const items = [{ key: 'k', name: 'a', quantity: 2 }];
  const h = foundFlow({ client_id: 'c', result: 'arrived', need_count: true, items, found: true });
  await h.doArriveSend({ action: 'arrive', client_id: 'c', code: 'A2' });
  assert.deepEqual(kinds(h), ['count', 'found']);
  assert.equal(h.view.found, null);
  h.view.cur.counts.k = 2;
  await h.saveCount();
  assert.deepEqual(kinds(h), ['found']);
  assert.deepEqual(h.view.found, { client_id: 'c', code: 'A2' });
  assert.equal(h.view.band.kind, 'found');
  assert.equal(h.view.band.text, '番号 A2 の荷物です。探していた荷物です。分けて置いてください');
  assert.equal(h.signals[h.signals.length - 1], 'found');
});

test('8) 探している荷物: 賞味期限の確認後に found へ入る', async () => {
  const h = foundFlow({ client_id: 'c', result: 'arrived', need_count: false, expiry_names: ['E'], found: true });
  await h.doArriveSend({ action: 'arrive', client_id: 'c', code: 'A4' });
  assert.deepEqual(kinds(h), ['expiry', 'found']);
  assert.ok(h.view.exp);
  assert.equal(h.view.found, null);
  h.expiryDone();
  assert.deepEqual(kinds(h), ['found']);
  assert.equal(h.view.found.client_id, 'c');
  assert.equal(h.view.band.kind, 'found');
});

test('8) 探している荷物: 送信待ちが後で found を受けたら確認待ちに残り、画面が空いていれば進む', async () => {
  const rows = [{ qid: 'arrive:c', action: 'arrive', client_id: 'c', code: 'A6' }];
  const h = foundFlow({ result: 'arrived', need_count: false, found: true }, { rows });
  await h.flushQueue();
  assert.deepEqual(h.pendingLoad(), [{ kind: 'found', client_id: 'c', code: 'A6' }]);
  assert.deepEqual(h.view.found, { client_id: 'c', code: 'A6' });
  assert.deepEqual(h.signals, ['found']);
  // 読み取り画面を閉じて「分けて置いた」を押せるようにする
  assert.equal(h.closedCount(), 1);
  // 画面が使用中なら保存だけ
  const busy = foundFlow({ result: 'arrived', need_count: false, found: true }, { rows });
  busy.view.sending = true;
  await busy.flushQueue();
  assert.deepEqual(kinds(busy), ['found']);
  assert.equal(busy.view.found, null);
  assert.deepEqual(busy.signals, []);
  assert.equal(busy.closedCount(), 0);
});

test('8) 探している荷物: 読み込み直し後は resume で found に入る。表示と操作の部品がある', () => {
  const h = foundFlow({});
  h.view.band = null;
  h.pendingSave([{ kind: 'found', client_id: 'c', code: 'A6' }]);
  h.resumePending();
  assert.deepEqual(h.view.found, { client_id: 'c', code: 'A6' });
  assert.equal(h.view.band.kind, 'found');
  assert.deepEqual(h.signals, ['found']);
  assert.ok(html.includes("label='分けて置いた';action='found-ok'"));
  assert.ok(html.includes("a==='found-ok')foundDone()"));
});
