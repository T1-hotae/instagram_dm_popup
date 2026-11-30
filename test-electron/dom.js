// 2층: 화면 판정 테스트. 진짜 preload(watcher·chat·instagram)를 숨은 창에 붙이고, 가짜 Instagram 화면(fixtures/)을 띄워
// 실제 화면 크기·글자 굵기로 판정이 맞는지 본다. 실행: npm run test:dom (= electron test-electron/dom.js)
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { IG, installFakeIg, sleep, waitFor, loaded, runner, exitAfter } = require('./harness');

const SRC = path.join(__dirname, '..', 'src');
const DATA = path.join(os.tmpdir(), 'insta-dm-test-dom');
fs.rmSync(DATA, { recursive: true, force: true });
app.setPath('userData', DATA);
exitAfter(120000);

// preload가 메인으로 보내는 것을 모두 모은다
const got = [];
['dm:notify', 'dm:unread', 'dm:unread-api', 'dm:avatar-click', 'watcher:status', 'watcher:open-result',
  'watcher:selftest-result', 'chat:close'].forEach((ch) => ipcMain.on(ch, (e, d) => got.push({ ch, d, from: e.sender.id })));
// 읽음 막기 코드는 main.js가 주는데 여기는 main.js가 없다. 답이 없으면 preload의 동기 IPC가 한참 멈추므로 빈 코드로 답한다(읽음 막기는 3층에서 본다)
ipcMain.on('read-guard:init', (e) => { e.returnValue = ''; });
const from = (wc, ch) => got.filter((g) => g.ch === ch && g.from === wc.id).map((g) => g.d);

function open(preload, url, size = { width: 1280, height: 900 }) {
  const win = new BrowserWindow({
    ...size,
    show: false,
    webPreferences: {
      partition: 'fake-ig',
      preload: path.join(SRC, preload, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.loadURL(url);
  return win;
}

const t = runner('2층: 화면 판정 (진짜 preload + 가짜 화면)');

/* ---------- 감시 창 (watcher/preload.js) ---------- */
let wc;
const notes = () => from(wc, 'dm:notify');
const setRow = (name, preview, unread) => wc.executeJavaScript(`__setRow(${JSON.stringify(name)}, ${JSON.stringify(preview)}, ${unread})`);
// 바꾼 뒤 화면 읽기(변화 감지 0.3초, 주기 1.5초)가 돌 시간을 준다
const settle = () => sleep(2000);

t.test('감시 창: 목록 줄과 굵은 글씨(읽지 않음)를 화면 크기로 찾는다', async () => {
  wc = open('watcher', `${IG}/direct/inbox/`).webContents;
  await loaded(wc);
  const s = await waitFor(() => from(wc, 'watcher:status').find((d) => d.source === 'dom' && d.rows), '첫 화면 읽기');
  assert.equal(s.rows, 4);
  assert.equal(s.unreadRows, 1);
});

t.test('감시 창: 처음부터 있던 읽지 않음은 알리지 않는다', async () => {
  await settle();
  assert.equal(notes().length, 0);
});

t.test('감시 창: 시간 글자만 바뀌면 알리지 않는다', async () => {
  await setRow('friend_d', '처음부터 안 읽은 것 · 6분', true);
  await settle();
  await setRow('friend_d', '처음부터 안 읽은 것 · 7분', true);
  await settle();
  assert.equal(notes().length, 0);
});

t.test('감시 창: 새 메시지는 한 번 알리고, 그 뒤 시간이 흘러도 다시 알리지 않는다', async () => {
  await setRow('friend_a', '새 메시지 왔어 · 방금', true);
  const n = await waitFor(() => notes()[0], '새 메시지 알림');
  assert.equal(n.title, 'friend_a');
  assert.equal(n.kind, 'msg');
  assert.equal(n.source, 'dom');
  assert.equal(n.tag, 'dm:friend_a');
  await setRow('friend_a', '새 메시지 왔어 · 1분', true);
  await settle();
  assert.equal(notes().length, 1);
});

t.test('감시 창: 입력 중 → 메시지', async () => {
  const before = notes().length;
  await setRow('friend_b', '입력 중...', false);
  await waitFor(() => notes().length === before + 1, '입력 중 알림');
  assert.equal(notes()[before].kind, 'typing');
  await setRow('friend_b', '지금 출발 · 방금', true);
  await waitFor(() => notes().length === before + 2, '메시지 알림');
  assert.equal(notes()[before + 1].kind, 'msg');
});

t.test('감시 창: 내가 보낸 메시지는 알리지 않는다', async () => {
  const before = notes().length;
  await setRow('friend_c', '나: 보냈어 · 방금', true);
  await settle();
  assert.equal(notes().length, before);
});

t.test('감시 창: 알림 경로 점검은 데이터 실패(404)와 화면 줄 수를 알려 준다', async () => {
  wc.send('watcher:selftest');
  const r = await waitFor(() => from(wc, 'watcher:selftest-result')[0], '점검 결과');
  assert.equal(r.api.ok, false);
  assert.equal(r.api.httpStatus, 404);
  assert.equal(r.dom.rows, 4);
});

t.test('감시 창: 팝업 클릭(watcher:open)은 이름으로 줄을 찾아 그 대화로 간다', async () => {
  wc.send('watcher:open', 'nobody');
  await waitFor(() => from(wc, 'watcher:open-result').includes(''), '없는 이름은 빈 주소');
  wc.send('watcher:open', 'friend_b'); // 줄에 링크가 없으므로 이름을 눌러 페이지가 이동하게 한다
  await waitFor(() => wc.getURL().includes('/direct/t/1002/'), 'friend_b 대화로 이동');
});

/* ---------- 채팅 창 (chat/preload.js) ---------- */

t.test('채팅 창: 메뉴 막대와 대화 목록 열을 숨기고 입력창은 남긴다', async () => {
  const cw = open('chat', `${IG}/direct/t/1001/`, { width: 1000, height: 800 }).webContents;
  await loaded(cw);
  const shown = (id) => `getComputedStyle(document.getElementById('${id}')).display !== 'none'`;
  await waitFor(() => cw.executeJavaScript(`!(${shown('nav')}) && !(${shown('list')})`), '메뉴 막대·목록 숨김');
  assert.equal(await cw.executeJavaScript(`${shown('box')} && document.getElementById('box').offsetHeight > 0`), true);
  // Esc = 창 닫기 요청
  await cw.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`);
  await waitFor(() => from(cw, 'chat:close').length, 'Esc → chat:close');
});

/* ---------- 메인 창 Instagram 화면 (instagram/preload.js) ---------- */
let iw;

t.test('메인 화면: DM만 보기를 켜면 메뉴 막대를 숨기고 끄면 되돌린다', async () => {
  iw = open('instagram', `${IG}/direct/inbox/`).webContents;
  await loaded(iw);
  const navShown = () => iw.executeJavaScript(`getComputedStyle(document.querySelector('.nav')).display !== 'none'`);
  assert.equal(await navShown(), true);
  iw.send('ig:dm-only', true);
  await waitFor(async () => !(await navShown()), '메뉴 막대 숨김');
  iw.send('ig:dm-only', false);
  await waitFor(navShown, '메뉴 막대 되돌림');
});

t.test('메인 화면: 페이지 알림(Notification)을 가로채 메인으로 보낸다', async () => {
  await iw.executeJavaScript(`new Notification('friend_a', { body: '페이지 알림', tag: 'direct:1' }); 1`);
  const n = await waitFor(() => from(iw, 'dm:notify')[0], 'dm:notify');
  assert.equal(n.title, 'friend_a');
  assert.equal(n.body, '페이지 알림');
});

t.test('메인 화면: 탭 제목 (N)을 읽지 않음 숫자로 보낸다', async () => {
  await iw.executeJavaScript(`document.title = '(3) Instagram'; 1`);
  await waitFor(() => from(iw, 'dm:unread').includes(3), 'dm:unread 3');
});

t.test('메인 화면: 목록의 프로필 사진을 누르면 스토리 대신 그 대화를 연다', async () => {
  await iw.executeJavaScript(`document.querySelector('.row img').dispatchEvent(new MouseEvent('click', { bubbles: true })); 1`);
  await waitFor(() => from(iw, 'dm:avatar-click').length, 'dm:avatar-click');
  await waitFor(() => /\/direct\/t\/\d+\//.test(iw.getURL()), '대화로 이동');
});

app.whenReady().then(() => {
  installFakeIg(session.fromPartition('fake-ig'));
  return t.run();
});
