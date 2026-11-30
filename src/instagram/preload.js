// Instagram 페이지(메인 창의 igView)에 붙는 preload.
// 1) 웹 Notification API를 가로채 메인 프로세스로 보내고 (→ 우측 하단 팝업)
// 2) 탭 제목의 "(N)" 읽지 않음 숫자를 감시하고
// 3) 받은편지함 목록의 프로필 사진 클릭을 스토리 대신 대화 열기로 바꾼다.
// 4) 설정 "DM 화면만 보기"가 켜져 있으면 Instagram 메뉴 막대(홈·검색·릴스 탭)를 숨긴다.
//
// preload는 페이지와 다른 JS 세계(isolated world)에서 돈다. 그래서 페이지의 window.Notification을
// 바꾸려면 webFrame.executeJavaScript로 페이지 세계에 코드를 넣고, 그 코드는 contextBridge로
// 열어 둔 window.__instaDM으로만 이쪽과 말한다.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

let clickHandler = null;

contextBridge.exposeInMainWorld('__instaDM', {
  notify: (n) => ipcRenderer.send('dm:notify', n),
  onClick: (cb) => { clickHandler = cb; },
  avatarClick: () => ipcRenderer.send('dm:avatar-click'),
});

ipcRenderer.on('dm:click', (_e, id) => {
  if (typeof clickHandler === 'function') clickHandler(id);
});

// 읽음 막기: 코드와 상태는 main.js(readGuardJs·setPageActive)가 정하고, 여기서는 문서 시작 때 넣기만 한다(chat/preload.js와 같음)
try { webFrame.executeJavaScript(ipcRenderer.sendSync('read-guard:init')); } catch { /* 못 막을 뿐 페이지는 된다 */ }
ipcRenderer.on('read-guard:active', (_e, on) => {
  webFrame.executeJavaScript(`window.__instaDMActive && window.__instaDMActive(${on ? 'true' : 'false'})`).catch(() => {});
});

// 페이지(main world)에서 실행되는 코드: Notification 교체
webFrame.executeJavaScript(`(() => {
  const bridge = window.__instaDM;
  if (!bridge || window.__instaDMInstalled) return;
  window.__instaDMInstalled = true;

  const registry = new Map();
  let seq = 0;
  const str = (v) => (v == null ? '' : String(v));

  class DMNotification extends EventTarget {
    constructor(title, opts = {}) {
      super();
      this.title = str(title);
      this.body = str(opts.body);
      this.icon = str(opts.icon);
      this.tag = str(opts.tag);
      this.data = opts.data;
      this.onclick = this.onshow = this.onclose = this.onerror = null;
      const id = ++seq;
      registry.set(id, this);
      setTimeout(() => registry.delete(id), 10 * 60 * 1000);
      bridge.notify({ id, title: this.title, body: this.body, icon: this.icon, tag: this.tag,
        url: opts.data && typeof opts.data.url === 'string' ? opts.data.url : '' });
      setTimeout(() => this._fire('show'), 0);
    }
    _fire(type) {
      const ev = new Event(type);
      this.dispatchEvent(ev);
      const h = this['on' + type];
      if (typeof h === 'function') h.call(this, ev);
    }
    close() { this._fire('close'); }
    static get permission() { return 'granted'; }
    static requestPermission(cb) {
      if (typeof cb === 'function') cb('granted');
      return Promise.resolve('granted');
    }
  }
  DMNotification.maxActions = 0;

  bridge.onClick((id) => {
    const n = registry.get(id);
    if (n) { window.focus(); n._fire('click'); }
  });

  window.Notification = DMNotification;

  if (window.ServiceWorkerRegistration) {
    ServiceWorkerRegistration.prototype.showNotification = function (title, opts = {}) {
      bridge.notify({ id: 0, title: str(title), body: str(opts.body), icon: str(opts.icon),
        tag: str(opts.tag), url: opts.data && typeof opts.data.url === 'string' ? opts.data.url : '' });
      return Promise.resolve();
    };
  }

  if (navigator.permissions && navigator.permissions.query) {
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (p) =>
      p && p.name === 'notifications'
        ? Promise.resolve({ state: 'granted', name: 'notifications', onchange: null,
            addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } })
        : query(p);
  }

  // 받은편지함 목록의 프로필 사진(스토리 링)을 누르면 스토리 대신 그 대화를 연다.
  // 목록 한 줄 판정은 감시 창(watcher/preload.js rowCandidates)과 같은 기준.
  const isRow = (n) => {
    if (n.matches('a[href*="/direct/t/"]')) return true;
    if (!n.matches('[role="button"], [role="listitem"], [role="link"]')) return false;
    const r = n.getBoundingClientRect();
    if (r.height < 44 || r.height > 120 || r.width < 150 || !n.querySelector('img')) return false;
    return (n.innerText || '').split('\\n').filter((s) => s.trim()).length >= 2;
  };
  const rowOf = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) if (isRow(n)) return n;
    return null;
  };
  // 같은 왼쪽 위치·폭의 줄이 여러 개 있어야 목록 (대화방 위쪽 헤더는 제외)
  const inList = (row) => {
    const a = row.getBoundingClientRect();
    return [...document.querySelectorAll('a[href*="/direct/t/"], [role="button"], [role="listitem"], [role="link"]')]
      .filter((n) => {
        if (n === row) return false;
        const b = n.getBoundingClientRect();
        return Math.abs(b.left - a.left) < 2 && Math.abs(b.width - a.width) < 2 && isRow(n);
      }).length >= 2;
  };
  const isAvatar = (t) => {
    if (t.closest('a[href*="/stories/"]')) return true;
    if (t.tagName === 'IMG' || t.tagName === 'CANVAS') return true;
    const box = t.closest('[role="button"], [role="link"], a');
    if (!box || !box.querySelector('img, canvas')) return false;
    const r = box.getBoundingClientRect();
    return r.width <= 80 && r.height <= 80;
  };
  const avatarRow = (e) => {
    if (!location.pathname.startsWith('/direct/') || !(e.target instanceof Element)) return null;
    if (!isAvatar(e.target)) return null;
    const row = rowOf(e.target);
    return row && inList(row) ? row : null;
  };
  const openRow = (row) => {
    const link = row.matches('a[href*="/direct/t/"]') ? row : row.querySelector('a[href*="/direct/t/"]');
    if (link) return link.click();
    // 링크가 없는 구조면 사진이 아닌 글자(이름)를 눌러 Instagram이 대화를 열게 한다
    const name = [...row.querySelectorAll('span')]
      .find((s) => s.childElementCount === 0 && s.textContent.trim() && !isAvatar(s));
    (name || row).click();
  };
  const guard = (e) => {
    const row = avatarRow(e);
    if (!row) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'click') {
      bridge.avatarClick();
      openRow(row);
    }
  };
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((type) =>
    window.addEventListener(type, guard, true));
})();`);

// 탭 제목 "(3) Instagram" → 읽지 않음 3
let lastCount = -1;
function reportUnread() {
  const m = /^\((\d+)\)/.exec(document.title || '');
  const count = m ? parseInt(m[1], 10) : 0;
  if (count !== lastCount) {
    lastCount = count;
    ipcRenderer.send('dm:unread', count);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  reportUnread();
  new MutationObserver(reportUnread).observe(document.head, {
    subtree: true, childList: true, characterData: true,
  });
});

// DM 화면만 보기: 메뉴 막대 숨기기. chat/preload.js의 hide·hideNav와 같은 판정(샌드박스 preload는 파일을 공유할 수 없어
// 그대로 옮겨 적음, 판정을 고치면 둘 다 고친다). 대화 목록 열·아래 여백 처리는 받은편지함을 망가뜨릴 수 있어 가져오지 않는다.
// 클래스 이름이 아니라 모양으로 판정하므로 빗나가면 안 숨겨질 뿐이다. DOM만 만지므로 isolated world에서 한다.
const HIDDEN = 'data-insta-dm-hidden';
let dmOnly = false;
let navTimer = null;

function hide(el) {
  if (el.hasAttribute(HIDDEN)) return;
  el.setAttribute(HIDDEN, '');
  el.style.setProperty('display', 'none', 'important');
}

// 메뉴 막대: 탐색·릴스 링크에서 위로 올라가며 "막대 모양"(세로로 좁고 길거나, 가로로 납작함)인 가장 바깥 칸
function hideNav() {
  document.querySelectorAll('a[href="/explore/"], a[href="/reels/"]').forEach((a) => {
    let bar = null;
    for (let n = a.parentElement; n && n !== document.body; n = n.parentElement) {
      const r = n.getBoundingClientRect();
      if ((r.width <= 260 && r.height > 300) || r.height <= 70) bar = n;
      else break;
    }
    if (bar) hide(bar);
  });
}

function scanNav() {
  navTimer = null;
  if (!dmOnly) return;
  try { hideNav(); } catch { /* 화면 구조가 바뀜. 숨기지 않은 채로 둔다 */ }
}
const scanNavSoon = () => { if (dmOnly && !navTimer) navTimer = setTimeout(scanNav, 200); };

ipcRenderer.on('ig:dm-only', (_e, on) => {
  dmOnly = !!on;
  if (dmOnly) return scanNav();
  document.querySelectorAll('[' + HIDDEN + ']').forEach((el) => {
    el.removeAttribute(HIDDEN);
    el.style.removeProperty('display');
  });
});

window.addEventListener('DOMContentLoaded', () => {
  new MutationObserver(scanNavSoon).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', scanNavSoon);
});
