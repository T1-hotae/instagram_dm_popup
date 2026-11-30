// src/watcher/preload.js 테스트. preload는 샌드박스라 다른 파일을 require할 수 없어 함수를 빼지 않고,
// 파일을 vm으로 그대로 실행한 뒤 안의 함수를 꺼내 쓴다. electron·window·document는 최소한의 가짜를 준다.
// 화면 크기를 보는 rowCandidates·parseRow는 가짜 줄 목록으로 바꿔 끼운다(top-level function이라 전역에서 덮어쓸 수 있음).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'watcher', 'preload.js'), 'utf8');

function loadWatcher() {
  const sent = [];
  const electron = {
    ipcRenderer: { send: (ch, data) => sent.push([ch, data]), on() {} },
    webFrame: { executeJavaScript() {} },
  };
  const ctx = {
    require: (m) => { if (m === 'electron') return electron; throw new Error(`require ${m}`); },
    window: { addEventListener() {} },
    document: { title: '', cookie: '' },
    location: { pathname: '/direct/inbox/' },
    sessionStorage: { getItem: () => null },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(`${SRC}\n;globalThis.__t = { keyOf, processInbox, scanDom };`, ctx);
  let rows = [];
  ctx.rowCandidates = () => rows;
  ctx.parseRow = (r) => r;
  const notes = () => sent.filter(([ch]) => ch === 'dm:notify').map(([, d]) => d);
  return {
    ...ctx.__t,
    sent,
    notes,
    // 화면에 이 줄들이 보이는 상태로 한 번 검사하고, 이번에 새로 나간 알림만 돌려준다
    scan(next) {
      rows = next;
      const before = notes().length;
      ctx.__t.scanDom();
      return notes().slice(before);
    },
  };
}

const row = (preview, unread = true, name = 'friend') => ({ name, preview, unread, icon: '', url: '' });

test('keyOf: 시간 글자는 위치와 관계없이 지운다 (매분 반복 알림 세 번 겪음)', () => {
  const { keyOf } = loadWatcher();
  const k = keyOf('내일 봐');
  for (const p of ['내일 봐 · 1분', '내일 봐 · 2분', '내일 봐 1분 전', '내일 봐 방금', '1분 내일 봐',
    '내일 봐 · 5m', '내일 봐 · 2h', '내일 봐 지금', '내일 봐 · 어제']) {
    assert.equal(keyOf(p), k, p);
  }
  // 시간 뒤에 다른 글자가 붙어도 시간이 바뀔 때 키가 그대로면 된다(11-11 원인)
  assert.equal(keyOf('내일 봐 · 3시간 · 읽지 않음'), keyOf('내일 봐 · 4시간 · 읽지 않음'));
  assert.notEqual(keyOf('내일 봐'), keyOf('모레 봐'));
});

test('scanDom: 처음 본 읽지 않음은 알리지 않고, 시간만 바뀌어도 알리지 않는다', () => {
  const w = loadWatcher();
  assert.equal(w.scan([row('안녕 · 1분')]).length, 0, '시작 때 있던 것');
  assert.equal(w.scan([row('안녕 · 2분')]).length, 0);
  assert.equal(w.scan([row('안녕 · 3분 전')]).length, 0);
});

test('scanDom: 새 메시지는 한 번만, 내가 보낸 것은 알리지 않는다', () => {
  const w = loadWatcher();
  w.scan([row('안녕', false)]);
  const n = w.scan([row('밥 먹었어? · 방금')]);
  assert.equal(n.length, 1);
  assert.equal(n[0].kind, 'msg');
  assert.equal(n[0].tag, 'dm:friend');
  for (const t of ['1분', '2분', '3분']) assert.equal(w.scan([row(`밥 먹었어? · ${t}`)]).length, 0, t);
  assert.equal(w.scan([row('나: 응 먹었어')]).length, 0);
});

test('scanDom: 입력 중 → 메시지 → 입력 멈춤', () => {
  const w = loadWatcher();
  w.scan([row('안녕', false)]);
  assert.deepEqual(w.scan([row('입력 중...', false)]).map((x) => x.kind), ['typing']);
  assert.deepEqual(w.scan([row('지금 갈게')]).map((x) => x.kind), ['msg']);
  assert.deepEqual(w.scan([row('입력 중...')]).map((x) => x.kind), ['typing']);
  assert.deepEqual(w.scan([row('지금 갈게')]).map((x) => x.kind), ['typing-stop'], '같은 메시지로 돌아오면 다시 알리지 않음');
});

test('scanDom: 읽어서 굵은 글씨가 풀린 뒤 다시 오면 다시 알린다', () => {
  const w = loadWatcher();
  w.scan([row('a', false)]);
  assert.equal(w.scan([row('b')]).length, 1);
  assert.equal(w.scan([row('b', false)]).length, 0);
  assert.equal(w.scan([row('c')]).length, 1);
});

function inbox(items, lastSeen = 100) {
  return {
    viewer: { pk: '1' },
    inbox: {
      threads: [{
        thread_id: 'T1',
        users: [{ pk: '2', username: 'friend', profile_pic_url: '' }],
        last_seen_at: { 1: { timestamp: String(lastSeen) } },
        items,
      }],
    },
  };
}
const item = (id, user, ts, text) => ({ item_id: id, user_id: user, timestamp: String(ts), item_type: 'text', text });

test('processInbox: 첫 읽기는 기준만 잡고, 그 뒤 상대 메시지만 알린다', () => {
  const w = loadWatcher();
  w.processInbox(inbox([item('i1', '2', 200, 'old')]));
  assert.equal(w.notes().length, 0, '시작 때 있던 것');
  assert.deepEqual(w.sent.find(([ch]) => ch === 'dm:unread-api'), ['dm:unread-api', 1]);

  w.processInbox(inbox([item('i2', '2', 300, 'new'), item('i1', '2', 200, 'old')]));
  assert.equal(w.notes().length, 1);
  const n = w.notes()[0];
  assert.equal(n.title, 'friend');
  assert.equal(n.body, 'new');
  assert.equal(n.url, 'https://www.instagram.com/direct/t/T1/');
  assert.equal(n.source, 'api');

  w.processInbox(inbox([item('i2', '2', 300, 'new')]));
  assert.equal(w.notes().length, 1, '같은 메시지는 다시 알리지 않음');
});

test('processInbox: 내가 보낸 것, 이미 읽은 것은 알리지 않는다', () => {
  const w = loadWatcher();
  w.processInbox(inbox([item('i1', '2', 200, 'old')]));
  w.processInbox(inbox([item('i3', '1', 300, 'mine')]));
  w.processInbox(inbox([item('i4', '2', 400, 'seen')], 500));
  assert.equal(w.notes().length, 0);
});
