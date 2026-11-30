// 2층·3층 테스트 공용: 가짜 Instagram 서버, 작은 테스트 러너, 기다리기 도우미.
// Electron 메인 프로세스에서 돈다(node --test로 돌리지 않음. 그래서 test/ 밖에 둔다).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const FIX = path.join(__dirname, 'fixtures');
const IG = 'https://www.instagram.com';

const page = (name) => new Response(fs.readFileSync(path.join(FIX, name)), {
  headers: { 'content-type': 'text/html; charset=utf-8' },
});

// 이 세션의 https 요청을 모두 가로채 fixture로 답한다. 진짜 Instagram·외부로는 한 번도 나가지 않는다.
// 받은편지함 데이터(/api/)는 지금 실제처럼 404를 돌려줘 화면 읽기 경로를 탄다.
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

function installFakeIg(ses) {
  ses.protocol.handle('https', async (req) => {
    const u = new URL(req.url);
    if (u.hostname !== 'www.instagram.com') return new Response('blocked', { status: 404 });
    const p = u.pathname;
    if (p === '/slow.gif') {
      await sleep(1500);
      return new Response(GIF, { headers: { 'content-type': 'image/gif' } });
    }
    if (p.startsWith('/api/')) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    if (p.startsWith('/direct/t/')) return page('thread.html');
    if (p.startsWith('/direct/')) return page('inbox.html');
    if (p === '/') return page('home.html');
    return new Response('not found', { status: 404 });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fn()이 참이 될 때까지 기다린다. 시간 안에 안 되면 what을 담아 실패
async function waitFor(fn, what, timeout = 8000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch { /* 페이지가 바뀌는 중 */ }
    if (Date.now() > end) throw new Error(`시간 초과: ${what}`);
    await sleep(100);
  }
}

// 페이지를 다 불러올 때까지 (이미 불러왔으면 바로)
function loaded(wc) {
  return new Promise((resolve) => {
    if (!wc.isLoading()) return resolve();
    wc.once('did-finish-load', resolve);
  });
}

// 순서대로 도는 작은 러너. node:test는 Electron 메인 프로세스가 끝나지 않아 결과를 못 내므로 직접 센다.
function runner(title) {
  const tests = [];
  return {
    test: (name, fn) => tests.push([name, fn]),
    async run() {
      let failed = 0;
      console.log(`# ${title}`);
      for (const [name, fn] of tests) {
        const t0 = Date.now();
        try {
          await fn();
          console.log(`ok - ${name} (${Date.now() - t0}ms)`);
        } catch (e) {
          failed += 1;
          console.log(`not ok - ${name}\n  ${String(e && e.stack || e).split('\n').slice(0, 4).join('\n  ')}`);
        }
      }
      console.log(`# ${tests.length - failed}/${tests.length} 통과`);
      app.exit(failed ? 1 : 0);
    },
  };
}

// 어디서 멈추든 테스트 프로세스가 남지 않게
function exitAfter(ms) {
  setTimeout(() => {
    console.log(`not ok - 전체 시간 초과 ${ms}ms`);
    app.exit(2);
  }, ms).unref();
}

module.exports = { IG, installFakeIg, sleep, waitFor, loaded, runner, exitAfter };
