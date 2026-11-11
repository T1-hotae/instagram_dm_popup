// 숨겨진 감시 창(DM 받은편지함)에 붙는 preload.
// 1순위: Instagram 웹이 받은편지함을 그릴 때 쓰는 데이터(direct_v2/inbox)를 같은 로그인 상태로 읽는다.
// 2순위: 데이터 요청이 실패하면 화면의 대화 목록 글자를 읽는다.
const { ipcRenderer, webFrame } = require('electron');

// 숨겨진 창이어도 페이지가 "보이는 상태"로 동작하게 한다 (안 보이면 목록 갱신을 미루는 경우 대비)
webFrame.executeJavaScript(`(() => {
  try {
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' });
  } catch (e) {}
})();`);

const status = (s) => ipcRenderer.send('watcher:status', s);

/* ================= 1순위: 받은편지함 데이터 ================= */

const INBOX_API = '/api/v1/direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=3';
const API_INTERVAL_MS = 60 * 1000; // 평소 확인 주기
const API_MIN_GAP_MS = 5 * 1000; // 연속 요청 최소 간격

const seenItems = new Set();
let apiSeeded = false;
let apiOkAt = 0;
let apiPausedUntil = 0;
let lastApiAt = 0;
let checkTimer = null;

async function fetchInbox() {
  const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || '';
  const res = await fetch(INBOX_API, {
    credentials: 'include',
    headers: {
      'X-IG-App-ID': '936619743392459',
      'X-CSRFToken': csrf,
      'X-Requested-With': 'XMLHttpRequest',
      'X-IG-WWW-Claim': sessionStorage.getItem('www-claim-v2') || '0',
    },
  });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.httpStatus = res.status;
    throw err;
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error('응답이 JSON이 아님 (로그인 필요?)');
    err.httpStatus = res.status;
    throw err;
  }
}

function describe(item) {
  const t = item.item_type;
  if (t === 'text') return item.text || '';
  if (t === 'link') return (item.link && item.link.text) || '링크를 보냈습니다.';
  if (t === 'like') return '❤️';
  if (t === 'reel_share') {
    const txt = item.reel_share && item.reel_share.text;
    return txt ? `스토리에 답장: ${txt}` : '스토리에 반응했습니다.';
  }
  if (t === 'voice_media') return '음성 메시지를 보냈습니다.';
  if (t === 'animated_media') return 'GIF를 보냈습니다.';
  if (t === 'media' || t === 'raven_media' || t === 'visual_media') return '사진 또는 동영상을 보냈습니다.';
  if (/story/.test(t)) return '스토리를 공유했습니다.';
  if (/media_share|clip|xma/.test(t)) return '게시물을 공유했습니다.';
  return '새 메시지를 보냈습니다.';
}

// 시작할 때 읽은 메시지 중 가장 최근 시각 (서버 시각, 마이크로초).
// 이보다 오래된 메시지는 예전 대화가 목록 위로 올라온 것이라 알리지 않는다.
let seededAtUs = 0;

function viewerIdOf(json, threads) {
  const v = json.viewer || {};
  const id = v.pk || v.pk_id || v.strong_id__ || v.id || (threads.find((t) => t.viewer_id) || {}).viewer_id;
  return id ? String(id) : '';
}

const lastSeenOf = (t, viewerId) =>
  Number((t.last_seen_at && t.last_seen_at[viewerId] && t.last_seen_at[viewerId].timestamp) || 0);

// 마지막 메시지가 상대방 것이고 내가 아직 안 본 대화 수 (DM만 센 읽지 않음 숫자)
function countUnread(threads, viewerId) {
  return threads.filter((t) => {
    const it = (t.items || [])[0];
    if (!it || String(it.user_id) === viewerId) return false;
    const lastSeen = lastSeenOf(t, viewerId);
    return !!lastSeen && Number(it.timestamp) > lastSeen;
  }).length;
}

// 받은편지함 데이터에서 아직 알리지 않은 상대방 메시지를 찾는다 (대화방마다 가장 최근 것만)
function processInbox(json) {
  const threads = (json.inbox && json.inbox.threads) || [];
  const viewerId = viewerIdOf(json, threads);
  const newest = new Map();
  let maxTs = 0;

  for (const t of threads) {
    const lastSeen = lastSeenOf(t, viewerId);
    for (const it of t.items || []) {
      maxTs = Math.max(maxTs, Number(it.timestamp) || 0);
      if (!it.item_id || seenItems.has(it.item_id)) continue;
      seenItems.add(it.item_id);
      if (!apiSeeded) continue; // 처음 읽은 내용은 알리지 않음
      if (!viewerId) continue; // 누가 나인지 모르면 읽음 여부를 판단할 수 없어 알리지 않음
      if (String(it.user_id) === viewerId) continue; // 내가 보낸 것
      if (Number(it.timestamp) <= seededAtUs) continue; // 시작 전에 온 것 (예전 대화)
      if (lastSeen && Number(it.timestamp) <= lastSeen) continue; // 이미 읽은 것
      const prev = newest.get(t.thread_id);
      if (!prev || Number(it.timestamp) > Number(prev.it.timestamp)) newest.set(t.thread_id, { t, it });
    }
  }
  if (!apiSeeded) seededAtUs = maxTs;
  apiSeeded = true;
  if (viewerId) ipcRenderer.send('dm:unread-api', countUnread(threads, viewerId));

  [...newest.values()]
    .sort((a, b) => Number(a.it.timestamp) - Number(b.it.timestamp))
    .slice(-3)
    .forEach(({ t, it }) => {
      const sender = (t.users || []).find((u) => String(u.pk || u.pk_id) === String(it.user_id)) || {};
      const senderName = sender.full_name || sender.username || 'Instagram';
      const isGroup = t.is_group || (t.users || []).length > 1;
      ipcRenderer.send('dm:notify', {
        id: 0,
        title: isGroup ? (t.thread_title || senderName) : senderName,
        body: isGroup ? `${senderName}: ${describe(it)}` : describe(it),
        icon: sender.profile_pic_url || '',
        tag: 'thread:' + t.thread_id,
        url: `https://www.instagram.com/direct/t/${t.thread_id}/`,
        source: 'api',
      });
    });

  return { threads: threads.length, viewerFound: !!viewerId };
}

async function checkInbox(reason) {
  const now = Date.now();
  if (!location.pathname.startsWith('/direct')) return; // 로그인 화면 등에서는 요청하지 않음
  if (now < apiPausedUntil) return;
  if (now - lastApiAt < API_MIN_GAP_MS) return;
  lastApiAt = now;
  try {
    const json = await fetchInbox();
    const r = processInbox(json);
    apiOkAt = Date.now();
    status({ source: 'api', ok: true, reason, threads: r.threads, viewerFound: r.viewerFound });
  } catch (e) {
    // 401/403/429는 요청을 잠시 멈춘다 (계정 보호)
    if ([401, 403, 429].includes(e.httpStatus)) apiPausedUntil = Date.now() + 10 * 60 * 1000;
    status({ source: 'api', ok: false, reason, httpStatus: e.httpStatus || 0, error: e.message });
  }
}

function scheduleCheck(reason, delay = 800) {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(() => checkInbox(reason), delay);
}

const apiHealthy = () => Date.now() - apiOkAt < 3 * 60 * 1000;

ipcRenderer.on('watcher:check', () => scheduleCheck('unread', 500));

/* ================= 2순위: 화면 목록 읽기 ================= */

const notifiedRows = new Map(); // 대화 이름 → 마지막으로 알린 메시지 미리보기의 키(keyOf, 시간 글자 없음)
const typingNow = new Set(); // 지금 입력 중인 대화
const lastPreview = new Map(); // 대화 이름 → 입력 중이 아닐 때의 마지막 미리보기 키 (읽음 여부 무관)
let domSeeded = false;
let lastCount = 0;

const MINE = /^(나|회원님|You)\s*:/; // 내가 보낸 메시지
const TYPING = /입력\s*(하는\s*)?중|작성\s*(하는\s*)?중|typing/i; // 상대가 입력 중일 때 미리보기 자리에 뜨는 문구
const ACTIVE = /활동|Active/i; // 읽은 대화 미리보기 자리의 "활동 중", "5분 전 활동"
const TIME_SUFFIX =/\s*[·•]\s*[^·•]{1,8}$/; // " · 1분" 같은 시간 표시
// 시간이 따로 줄에 붙어 " 1분", " 방금"으로 끝나는 경우. 미리보기로 상태를 비교하므로 매분 바뀌는 글자는 꼭 지운다.
const TIME_TAIL = /\s+(방금|지금|\d+\s*(초|분|시간|일|주)(\s*전)?|now|\d+\s*[smhdw])$/i;
// 비교용: 위치와 관계없이 시간 글자를 지운다. 끝에서만 지우는 위 둘은 시간 뒤에 다른 글자가 붙으면 빗나가서
// 매분 같은 메시지를 다시 알렸다(10-30, 11-04, 11-11 세 번). 표시용 preview는 그대로 두고 이 키로만 "이미 알렸는지"를 본다.
const TIME_ANY = /\s*[·•]?\s*(방금(\s*전)?|지금|어제|\d+\s*(초|분|시간|일|주|개월)(\s*전)?|now|\d+\s*(s|m|h|d|w|min|mins|hr|hrs)\b)/gi;
const keyOf = (preview) => preview.replace(TIME_ANY, '').replace(/\s+/g, ' ').trim();

function rowCandidates() {
  const links = [...document.querySelectorAll('a[href*="/direct/t/"]')];
  const base = links.length
    ? links
    : [...document.querySelectorAll('[role="listitem"], div[role="button"], [role="link"]')];
  const rows = base.filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.height < 44 || r.height > 120 || r.width < 150) return false;
    if (!el.querySelector('img')) return false;
    return (el.innerText || '').split('\n').filter((s) => s.trim()).length >= 2;
  });
  return rows
    .filter((el) => !rows.some((o) => o !== el && o.contains(el)))
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
}

function parseRow(el) {
  const lines = (el.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const name = lines[0];
  const preview = lines.slice(1).join(' ').replace(TIME_SUFFIX, '').replace(TIME_TAIL, '').trim();
  const spans = [...el.querySelectorAll('span')].filter((s) => s.childElementCount === 0 && s.textContent.trim());
  const previewSpan = spans.find((s) => !name.includes(s.textContent.trim()));
  const unread = previewSpan ? parseInt(getComputedStyle(previewSpan).fontWeight, 10) >= 600 : false;
  const img = el.querySelector('img');
  const href = el.tagName === 'A' ? el.href : (el.querySelector('a[href*="/direct/t/"]') || {}).href;
  return { name, preview, unread, icon: img && /^https:/.test(img.src) ? img.src : '', url: href || '' };
}

// kind: 'typing' | 'typing-stop' | 'msg'. 같은 tag의 팝업은 main이 창을 그대로 두고 내용만 바꾼다.
function domNotify(row, kind) {
  ipcRenderer.send('dm:notify', {
    id: 0, title: row.name, body: row.preview, icon: row.icon,
    tag: 'dm:' + row.name, url: row.url, source: 'dom', kind,
  });
}

let lastDomStatusAt = 0;
let lastScanAt = 0;
function scanDom() {
  // 검사 간격이 크게 벌어졌으면(절전 등으로 타이머가 멈춤) 기록한다
  const gap = lastScanAt ? Date.now() - lastScanAt : 0;
  lastScanAt = Date.now();
  if (gap > 10000) status({ source: 'dom', stalledSec: Math.round(gap / 1000) });

  const m = /^\((\d+)\)/.exec(document.title || '');
  const count = m ? parseInt(m[1], 10) : 0;
  if (count > lastCount) {
    scheduleCheck('title'); // 숫자가 오르면 받은편지함 데이터를 바로 확인
  }
  lastCount = count;

  const rows = rowCandidates().slice(0, 15).map(parseRow).filter((r) => r.name && r.preview);

  if (Date.now() - lastDomStatusAt > 30000) {
    lastDomStatusAt = Date.now();
    status({ source: 'dom', path: location.pathname, titleCount: count, rows: rows.length,
      unreadRows: rows.filter((r) => r.unread).length, typingRows: rows.filter((r) => TYPING.test(r.preview)).length,
      hidden: document.hidden });
  }
  if (!rows.length) return;

  // 대화마다 입력 중 여부와 마지막 미리보기를 두고 바뀔 때만 알린다.
  //  - 입력 중 문구가 새로 보임 → typing
  //  - 굵고 내 것이 아니며 알린 미리보기와 다름 → msg (읽기 전에 연달아 와도 매번)
  //  - 입력 중이었고 미리보기가 입력 전과 다름 → msg (굵지 않아도: 메인 창에 열린 대화는 바로 읽음 처리됨, 11-04)
  //    입력을 멈춰 미리보기가 원래대로 돌아온 것은 입력 전과 같으므로 알리지 않는다.
  //  - 입력 중이었는데 둘 다 아님 → typing-stop (떠 있는 팝업의 표시만 지움)
  // 미리보기 끝의 시간("1분 → 2분")은 parseRow에서 지워서 매분 다시 알리지 않는다(10-30).
  const fresh = [];
  for (const r of rows) {
    if (TYPING.test(r.preview)) {
      if (!typingNow.has(r.name)) {
        typingNow.add(r.name);
        if (domSeeded) status({ source: 'dom', change: 'typing' }); // 내용 없이 종류만 기록
        fresh.push([r, 'typing']);
      }
      continue;
    }
    const wasTyping = typingNow.delete(r.name);
    const key = keyOf(r.preview);
    const before = lastPreview.get(r.name);
    lastPreview.set(r.name, key);
    const theirs = !MINE.test(r.preview);
    const notified = notifiedRows.get(r.name);
    let change = '';
    if (r.unread && theirs && notified !== key) change = 'msg';
    else if (wasTyping && theirs && before !== undefined && before !== key && !ACTIVE.test(r.preview)
      && notified !== key) change = 'msg-read';
    if (change) {
      notifiedRows.set(r.name, key);
      // renotify: 이미 알린 대화를 다시 알림. 1분 간격으로 반복되면 TIME_ANY가 못 지우는 시간 형식이 있는 것
      if (domSeeded) status({ source: 'dom', change, ...(notified !== undefined ? { renotify: true } : {}) });
      fresh.push([r, 'msg']);
    } else {
      if (!r.unread && notifiedRows.delete(r.name) && domSeeded) status({ source: 'dom', change: 'clear' });
      if (wasTyping) fresh.push([r, 'typing-stop']);
    }
  }
  if (lastPreview.size > 200) lastPreview.delete(lastPreview.keys().next().value);
  if (!domSeeded) { domSeeded = true; return; } // 시작할 때 이미 있던 읽지 않음은 알리지 않음
  if (apiHealthy()) return; // 데이터 방식이 잘 되면 화면 읽기는 알리지 않음

  // typing-stop은 새 팝업을 만들지 않으므로 개수 제한에서 뺀다
  const stops = fresh.filter(([, k]) => k === 'typing-stop');
  fresh.filter(([, k]) => k !== 'typing-stop').slice(0, 3).reverse().concat(stops)
    .forEach(([r, k]) => domNotify(r, k));
}

// 목록이 바뀌면 바로 읽는다(1.5초 주기를 기다리지 않음). 화면만 읽으므로 요청은 늘지 않는다.
let scanSoonTimer = null;
function scanSoon() {
  if (scanSoonTimer) return;
  scanSoonTimer = setTimeout(() => {
    scanSoonTimer = null;
    try { scanDom(); } catch (e) { /* 구조가 바뀌어도 멈추지 않게 */ }
  }, 300);
}

// 팝업 클릭(화면 읽기 알림은 대화 주소가 없을 수 있음): 이름으로 목록 줄을 찾아 주소를 알려 준다.
// 줄에 링크가 없는 구조면 이름 글자를 눌러 Instagram이 대화를 열게 한다(main이 그 이동을 채팅 창으로 넘김).
// 사진을 누르면 스토리가 열리므로 이름을 누른다.
ipcRenderer.on('watcher:open', (_e, name) => {
  try {
    const el = rowCandidates().find((r) => parseRow(r).name === name);
    if (!el) return ipcRenderer.send('watcher:open-result', '');
    const { url } = parseRow(el);
    if (url) return ipcRenderer.send('watcher:open-result', url);
    const label = [...el.querySelectorAll('span')]
      .find((s) => s.childElementCount === 0 && s.textContent.trim() === name);
    (label || el).click();
  } catch (e) {
    ipcRenderer.send('watcher:open-result', '');
  }
});

/* ================= 시작 ================= */

window.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => checkInbox('start'), 4000);
  setInterval(() => checkInbox('interval'), API_INTERVAL_MS);
  setInterval(() => { try { scanDom(); } catch (e) { /* 구조가 바뀌어도 멈추지 않게 */ } }, 1500);
  try {
    new MutationObserver(scanSoon).observe(document.body, { childList: true, subtree: true, characterData: true });
  } catch (e) { /* 안 되면 1.5초 주기만 쓴다 */ }
});

/* ================= 점검·진단 (메시지 내용은 보내지 않음) ================= */

ipcRenderer.on('watcher:selftest', async () => {
  const result = { path: location.pathname, hidden: document.hidden };
  try {
    const json = await fetchInbox();
    const threads = (json.inbox && json.inbox.threads) || [];
    const first = threads[0] || {};
    const item = (first.items || [])[0] || {};
    const user = (first.users || [])[0] || {};
    result.api = {
      ok: true,
      threads: threads.length,
      hasText: !!item.item_type,
      hasName: !!(user.full_name || user.username),
      samplePic: user.profile_pic_url || '',
    };
  } catch (e) {
    result.api = { ok: false, httpStatus: e.httpStatus || 0, error: e.message };
  }
  const rows = rowCandidates().map(parseRow);
  result.dom = { rows: rows.length, withPreview: rows.filter((r) => r.preview).length };
  ipcRenderer.send('watcher:selftest-result', result);
});

ipcRenderer.on('watcher:dump', () => {
  const rows = rowCandidates().slice(0, 5).map((el) => {
    const walk = (n, d) => {
      if (d > 12) return '';
      const attrs = ['role', 'aria-label', 'href', 'alt']
        .filter((a) => n.getAttribute && n.getAttribute(a))
        .map((a) => `${a}="${a === 'aria-label' || a === 'alt' ? n.getAttribute(a).length + 'chars' : n.getAttribute(a).replace(/\d{5,}/g, 'N')}"`)
        .join(' ');
      const fw = n.nodeType === 1 ? getComputedStyle(n).fontWeight : '';
      const txt = n.childElementCount === 0 && n.textContent.trim() ? ` text(${n.textContent.trim().length}) fw=${fw}` : '';
      return `${'  '.repeat(d)}<${n.tagName.toLowerCase()} ${attrs}>${txt}\n` +
        [...n.children].map((c) => walk(c, d + 1)).join('');
    };
    return walk(el, 0);
  });
  ipcRenderer.send('watcher:dump-result', {
    url: location.href,
    title: document.title.replace(/[^()\d]/g, ''),
    anchors: document.querySelectorAll('a[href*="/direct/t/"]').length,
    rows,
  });
});
