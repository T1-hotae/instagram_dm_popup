// 3층: 창 흐름 테스트. 앱 전체(src/main.js)를 그대로 띄우되 persist:instagram 세션의 https를 가짜 Instagram(fixtures/)으로 돌린다.
// 메인 창·감시 창·채팅 창·팝업이 함께 맞물려 도는지 본다. main.js는 고치지 않는다.
// 실행: npm run test:app (= electron test-electron/app.js). 임시 데이터 폴더를 쓰므로 실행 중인 InstaDM과 겹치지 않는다.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, session } = require('electron');
const { IG, installFakeIg, sleep, waitFor, loaded, runner, exitAfter } = require('./harness');

const DATA = path.join(os.tmpdir(), 'insta-dm-test-app');
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'settings.json'), JSON.stringify({ sound: false }));
app.setPath('userData', DATA);
process.argv.push('--hidden'); // 메인 창은 숨긴 채 시작. 필요한 테스트에서 직접 띄운다
exitAfter(150000);

// 만들어지는 순서: 메인 창 → 감시 창 → (채팅 창·팝업). main.js의 whenReady보다 먼저 가짜 서버를 건다
const created = [];
app.on('browser-window-created', (_e, w) => created.push(w));
app.whenReady().then(() => installFakeIg(session.fromPartition('persist:instagram')));
require('../src/main.js');

const alive = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
const mainWin = () => created[0];
const igWc = () => mainWin().contentView.children[0].webContents;
const watcherWc = () => created[1].webContents;
const popups = () => alive().filter((w) => w.webContents.getURL().endsWith('popup.html'));
const chatFor = (id) => alive().find((w) => w !== created[1] && w.webContents.getURL().includes(`/direct/t/${id}/`));
const chats = () => alive().filter((w) => w !== created[1] && w.webContents.getURL().includes('/direct/t/'));
const logText = () => { try { return fs.readFileSync(path.join(DATA, 'insta-dm.log'), 'utf8'); } catch { return ''; } };
const logHas = (s) => logText().includes(s);
const atInbox = (wc) => new URL(wc.getURL() || 'about:blank').pathname === '/direct/inbox/' && !wc.isLoading();
const setRow = (name, preview) => watcherWc().executeJavaScript(`__setRow(${JSON.stringify(name)}, ${JSON.stringify(preview)}, true)`);
// 메인 창에서 그 대화로 이동 (받은편지함에서 사람을 누른 것과 같은 SPA 이동)
const openFromMain = async (id) => {
  await waitFor(() => atInbox(igWc()), '메인 창 받은편지함');
  await igWc().executeJavaScript(`history.pushState({}, '', '/direct/t/${id}/'); 1`);
};

const t = runner('3층: 창 흐름 (앱 전체 + 가짜 Instagram)');

t.test('시작: 메인 창과 감시 창이 받은편지함을 띄운다', async () => {
  await waitFor(() => created.length >= 2 && atInbox(watcherWc()) && atInbox(igWc()), '두 창 받은편지함');
  await sleep(2500); // 감시 창이 첫 화면을 기준으로 잡을 시간
});

// 포커스는 CI에서 실제로 주고받기 어려워 isFocused를 바꿔 끼운다
t.test('메인 창을 보고 있으면(포커스) 새 DM 팝업을 띄우지 않는다', async () => {
  const w = mainWin();
  w.showInactive();
  w.isFocused = () => true;
  try {
    await setRow('friend_a', '메인 보고 있을 때 · 방금');
    await waitFor(() => logHas('팝업 생략 {"reason":"focus"}'), '로그 focus');
    assert.equal(popups().length, 0);
  } finally {
    delete w.isFocused;
  }
});

t.test('메인 창이 떠 있어도 다른 창으로 옮겨 가면 새 DM 팝업이 뜬다', async () => {
  const w = mainWin();
  w.isFocused = () => false;
  try {
    assert.equal(w.isVisible(), true);
    await setRow('friend_b', '다른 창 볼 때 · 방금');
    await waitFor(() => popups().length === 1, '팝업 1개');
  } finally {
    delete w.isFocused;
    w.hide(); // 뒤 테스트는 메인 창이 숨은 상태에서 본다
  }
});

t.test('팝업을 누르면 그 사람 채팅 창이 열리고 감시 창은 받은편지함으로 돌아간다', async () => {
  const p = popups()[0];
  await loaded(p.webContents);
  await p.webContents.executeJavaScript('window.popup.click(); 1');
  await waitFor(() => chatFor('1002'), 'friend_b(1002) 채팅 창');
  await waitFor(() => logHas('감시 창 대화 이동 {"pending":true}'), '로그 감시 창 대화 이동');
  await waitFor(() => atInbox(watcherWc()), '감시 창 받은편지함');
  assert.equal(mainWin().isVisible(), false, '메인 창은 뜨지 않는다');
});

t.test('채팅 창: 포커스가 없으면 숨김, 포커스가 오면 보임으로 보인다(읽음 막기)', async () => {
  const w = chatFor('1002');
  await loaded(w.webContents);
  w.isFocused = () => false;
  w.emit('blur');
  await waitFor(async () => (await w.webContents.executeJavaScript('__arrive()')).vis === 'hidden', '숨김');
  w.isFocused = () => true;
  w.emit('focus');
  await waitFor(async () => (await w.webContents.executeJavaScript('__arrive()')).hidden === false, '보임');
  delete w.isFocused;
});

t.test('채팅 창: 포커스 없이 막 뜬 창은 불러오기가 끝나기 전에도 숨김이다(11-30 수정)', async () => {
  const proto = Object.getPrototypeOf(mainWin());
  const real = proto.isFocused;
  proto.isFocused = () => false; // Windows가 새 창에 포커스를 주지 않은 경우
  try {
    await openFromMain('1001');
    const w = await waitFor(() => chatFor('1001'), 'friend_a(1001) 채팅 창');
    const first = await waitFor(() => w.webContents.executeJavaScript('window.__firstRender'), '첫 그리기 기록');
    // guard가 undefined면 읽음 막기가 문서 시작 때 들어가지 않은 것(예전 dom-ready 방식은 불러오기가 끝난 뒤에야 들어갔다)
    assert.equal(first.guard, 'function', `읽음 막기가 첫 그리기 전에 있어야 함 ${JSON.stringify(first)}`);
    assert.equal(first.vis, 'hidden', `불러오기 완료 전 그리기 때 이미 숨김 ${JSON.stringify(first)}`);
  } finally {
    proto.isFocused = real;
  }
});

t.test('채팅 창이 열리자마자 홈(/)으로 튕기면 대화를 다시 불러오고 메인 창에 홈이 뜨지 않는다', async () => {
  await openFromMain('bounce');
  await waitFor(() => logHas('채팅 창 이동 /'), '로그 채팅 창 이동 /');
  const w = await waitFor(() => chatFor('bounce') && !chatFor('bounce').webContents.isLoading() && chatFor('bounce'), '대화로 돌아옴');
  await sleep(1000);
  assert.ok(w.webContents.getURL().includes('/direct/t/bounce/'));
  assert.equal(mainWin().isVisible(), false, '메인 창이 홈으로 뜨지 않는다');
  assert.notEqual(new URL(igWc().getURL()).pathname, '/');
});

t.test('같은 대화를 다시 열면 새 창 없이 그 창을 앞으로 가져온다', async () => {
  const before = chats().length;
  const marker = logText().length;
  await openFromMain('1001');
  await waitFor(() => logText().slice(marker).includes('채팅 창 앞으로'), '로그 채팅 창 앞으로');
  assert.equal(chats().length, before);
});

t.test('메인 창이 홈(/)으로 가면 DM만 보기에서는 받은편지함으로 돌아온다', async () => {
  await waitFor(() => atInbox(igWc()), '메인 창 받은편지함');
  igWc().loadURL(`${IG}/`);
  await waitFor(() => logHas('메인 이동 /\n') || logHas('메인 이동 / '), '로그 메인 이동 /');
  await waitFor(() => atInbox(igWc()), '받은편지함으로 돌아옴');
});

t.test('감시 창은 대화 화면에 머물지 않는다(늘 보임이라 머물면 읽음이 됨)', async () => {
  await watcherWc().executeJavaScript(`history.pushState({}, '', '/direct/t/1003/'); 1`);
  await waitFor(() => logHas('감시 창 대화 이동 {"pending":false}'), '로그 감시 창 대화 이동');
  await waitFor(() => atInbox(watcherWc()), '감시 창 받은편지함');
  assert.equal(chatFor('1003'), undefined, '팝업 클릭이 아니면 채팅 창을 열지 않는다');
  // 페이지 안 이동이 아니라 주소를 통째로 불러온 경우도 (1.3.0 로그에 이 경로로 대화 id가 남았다)
  const marker = logText().length;
  watcherWc().loadURL(`${IG}/direct/t/1003/`);
  await waitFor(() => logText().slice(marker).includes('감시 창 대화 이동'), '완전 이동도 감지');
  await waitFor(() => atInbox(watcherWc()), '감시 창 받은편지함');
});

t.test('로그 파일에 대화 id가 남지 않는다(모두 /t/ID로 가림)', async () => {
  const text = logText();
  assert.ok(text.includes('/t/ID'), '대화 이동 로그가 있어야 확인이 된다');
  assert.equal(/\/t\/(?!ID\b)[\w.-]+/.test(text), false, '가리지 않은 대화 id');
});

app.whenReady().then(() => t.run());
