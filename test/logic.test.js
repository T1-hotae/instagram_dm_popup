// src/logic.js 판정 함수 테스트. 실행: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { threadIdOf, isInstagram, isMetaLogin, popupSkipReason, chatNavAction } = require('../src/logic');

test('threadIdOf: 대화 주소에서만 id를 꺼낸다', () => {
  assert.equal(threadIdOf('https://www.instagram.com/direct/t/1234567890/'), '1234567890');
  assert.equal(threadIdOf('https://www.instagram.com/direct/t/abc.def-1'), 'abc.def-1');
  assert.equal(threadIdOf('https://www.instagram.com/direct/inbox/'), '');
  assert.equal(threadIdOf('https://www.instagram.com/'), '');
  assert.equal(threadIdOf(''), '');
  assert.equal(threadIdOf(undefined), '');
});

test('isInstagram / isMetaLogin: 비슷한 가짜 도메인은 거른다', () => {
  assert.ok(isInstagram('https://www.instagram.com/x'));
  assert.ok(isInstagram('https://instagram.com/'));
  assert.ok(!isInstagram('https://instagram.com.evil.io/'));
  assert.ok(!isInstagram('https://notinstagram.com/'));
  assert.ok(!isInstagram('nonsense'));
  assert.ok(isMetaLogin('https://www.facebook.com/login'));
  assert.ok(isMetaLogin('https://accountscenter.instagram.com/'));
  assert.ok(isMetaLogin('https://auth.meta.com/'));
  assert.ok(!isMetaLogin('https://www.instagram.com/'));
});

const base = { notify: true, force: false, mainShown: false, chats: [], tag: 'thread:111', url: 'https://www.instagram.com/direct/t/111/' };

test('popupSkipReason: 메인 창이 떠 있으면 포커스와 상관없이 생략', () => {
  assert.equal(popupSkipReason(base), '');
  assert.equal(popupSkipReason({ ...base, notify: false }), 'off');
  assert.equal(popupSkipReason({ ...base, mainShown: true }), 'main-shown');
  assert.equal(popupSkipReason({ ...base, mainShown: true, force: true }), '', '알림 테스트는 예외');
  assert.equal(popupSkipReason({ ...base, notify: false, force: true }), 'off', '알림을 끄면 테스트도 안 뜬다');
});

test('popupSkipReason: 그 대화의 채팅 창이 떠 있을 때만 생략', () => {
  assert.equal(popupSkipReason({ ...base, chats: [['111', true]] }), 'chat-shown');
  assert.equal(popupSkipReason({ ...base, chats: [['111', false]] }), '', '최소화·숨김이면 띄움');
  assert.equal(popupSkipReason({ ...base, chats: [['222', true]] }), '', '다른 사람 채팅 창');
  // 화면 읽기 알림은 주소가 없어 알아보지 못한다(알려진 한계)
  assert.equal(popupSkipReason({ ...base, tag: 'dm:someone', url: '', chats: [['111', true]] }), '');
  assert.equal(popupSkipReason({ ...base, chats: [['', true]] }), '', '빈 id가 모든 알림과 맞으면 안 된다');
});

test('chatNavAction: 막 열린 창이 홈·받은편지함으로 가면 한 번 다시 불러온다', () => {
  assert.equal(chatNavAction('/', true, false), 'retry');
  assert.equal(chatNavAction('/direct/inbox/', true, false), 'retry');
  assert.equal(chatNavAction('/direct/inbox/', true, true), 'stay', '두 번째는 그대로');
  assert.equal(chatNavAction('/', true, true), 'main');
});

test('chatNavAction: 시간이 지난 뒤는 받은편지함 = 닫기, 그 밖 = 메인 창', () => {
  assert.equal(chatNavAction('/direct/inbox/', false, false), 'close');
  assert.equal(chatNavAction('/', false, false), 'main');
  assert.equal(chatNavAction('/someone/', false, false), 'main');
  assert.equal(chatNavAction('/accounts/login/', false, false), 'stay');
  assert.equal(chatNavAction('/challenge/x', true, false), 'stay');
});
