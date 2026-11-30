// 메인 프로세스의 판정 함수. Electron 없이 돌아가서 테스트(test/*.test.js)가 그대로 불러 쓴다.
// 창·IPC를 만지는 일은 main.js에 두고, 여기에는 "무엇을 할지"만 정하는 순수 함수만 둔다.

// 대화 주소면 대화 id, 아니면 ''
function threadIdOf(url) {
  try {
    const m = /^\/direct\/t\/([\w.-]+)/.exec(new URL(url).pathname);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

function isInstagram(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'instagram.com' || h.endsWith('.instagram.com');
  } catch {
    return false;
  }
}

// 페이스북·Meta 계정 로그인과 2단계 인증 흐름은 창 안에서 허용
function isMetaLogin(url) {
  try {
    const h = new URL(url).hostname;
    return h.endsWith('facebook.com') || h.endsWith('accountscenter.instagram.com')
      || h === 'meta.com' || h.endsWith('.meta.com') || h.endsWith('fbcdn.net');
  } catch {
    return false;
  }
}

// 팝업을 띄우지 않을 이유 ('' = 띄움). chats = [[대화 id, 포커스가 있는지], ...], force = 알림 테스트
// 지금 보고 있는 창(포커스)일 때만 생략한다. 창이 떠 있어도 다른 창으로 옮겨 갔으면 띄운다(11-30 1.4.0의 "떠 있으면 생략"은 되돌림).
// 그 대화의 채팅 창은 주소를 아는 알림만 알아본다.
function popupSkipReason({ notify, force, mainFocused, chats, tag, url }) {
  if (!notify) return 'off';
  if (!force && mainFocused) return 'focus';
  const where = `${tag || ''} ${url || ''}`;
  if (chats.some(([id, focused]) => focused && id && where.includes(id))) return 'chat-focus';
  return '';
}

// 채팅 창이 대화가 아닌 경로로 갔을 때 할 일.
// early = 창이 뜨기 전이거나 뜬 지 3초 안, retried = 대화를 이미 한 번 다시 불러왔는지
//  'stay'  : 그대로 둠 (로그인·인증 화면, 막 열린 창의 받은편지함)
//  'retry' : 대화를 다시 불러옴 (막 열린 창이 받은편지함이나 홈을 거쳐 감. 홈을 메인 창으로 넘기면 메인에 홈이 떴다)
//  'close' : 창 닫기 (받은편지함 = 모바일 화면의 ← 버튼)
//  'main'  : 메인 창에서 열고 채팅 창은 대화로 되돌림 (프로필 등)
function chatNavAction(path, early, retried) {
  if (path.startsWith('/accounts/') || path.startsWith('/challenge')) return 'stay';
  const inbox = path.startsWith('/direct/inbox');
  if (early && !retried && (path === '/' || inbox)) return 'retry';
  if (inbox) return early ? 'stay' : 'close';
  return 'main';
}

module.exports = { threadIdOf, isInstagram, isMetaLogin, popupSkipReason, chatNavAction };
