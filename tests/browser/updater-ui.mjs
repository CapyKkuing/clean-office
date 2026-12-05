// 앱 안 업데이트 화면 흐름 시험 (안드로이드 쪽은 가짜로 바꿔 끼움)
// 실행: npm run test:browser:update   (크롬 또는 엣지 필요. 화면 없이 돌아감)
// 확인: 알림 줄 → 업데이트 → 설치 허용 안내 → 내려받기(진행률·취소) → 설치 → 확인 창 대기 → 취소/실패 안내, 저장 안 한 편집 막기,
//       자동 확인 끄기·조용한 실패, 다시 켰을 때 '업데이트됐어요'. 실제 내려받기·설치(안드로이드)는 이 시험 범위 밖.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const work = mkdtempSync(join(tmpdir(), 'co-updater-ui-'));

function findBrowser() {
  const c = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return c.find((p) => p && existsSync(p));
}

async function startBrowser() {
  const exe = findBrowser();
  if (!exe) throw new Error('크롬/엣지를 찾지 못했습니다 (CHROME_PATH 로 지정 가능)');
  const prof = join(work, 'profile');
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--window-size=420,900', 'about:blank'], { stdio: 'ignore' });
  const portFile = join(prof, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
  const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  return { proc, send, evaluate, close: () => { ws.close(); proc.kill(); } };
}

const SHA = 'a'.repeat(64);
const releaseBody = (tag) => JSON.stringify({
  tag_name: tag, draft: false, prerelease: false,
  assets: [{ name: 'CleanOffice.apk', size: 40 * 1048576, digest: `sha256:${SHA}`, state: 'uploaded', browser_download_url: `https://github.com/CapyKkuing/clean-office/releases/download/${tag}/CleanOffice.apk` }],
});

// 페이지 안: 가짜 안드로이드 업데이트 부품 + 단추 누르기 도구
const HARNESS = `
window.__wait = (ms) => new Promise((r) => setTimeout(r, ms));
window.__until = async (fn, ms = 3000) => { for (let t = 0; t < ms; t += 25) { const v = fn(); if (v) return v; await __wait(25); } return null; };
window.__calls = [];
window.__dirty = false;
window.__cfg = window.__cfg || {};
const listeners = {};
const call = (name, arg) => { __calls.push(name); return __cfg[name] ? __cfg[name](arg) : Promise.resolve({}); };
window.__emit = (ev, data) => (listeners[ev] || []).forEach((f) => f(data));
window.__plugin = {
  addListener: (ev, f) => { (listeners[ev] ||= []).push(f); return Promise.resolve({ remove: () => { listeners[ev] = listeners[ev].filter((x) => x !== f); } }); },
  fetchLatest: () => call('fetchLatest'), canInstall: () => call('canInstall'), openInstallSettings: () => call('openInstallSettings'),
  download: (a) => call('download', a), cancel: () => call('cancel'), discard: () => call('discard'), install: () => call('install'),
  openReleasePage: () => call('openReleasePage'),
};
window.__app = { addListener: (ev, f) => { (listeners['app:' + ev] ||= []).push(f); return Promise.resolve({ remove() {} }); } };
window.__modal = () => { const m = [...document.querySelectorAll('.modal-wrap')].pop(); return m ? { title: m.querySelector('.modal-title')?.textContent, msg: m.querySelector('.modal-msg')?.textContent } : null; };
window.__press = (primary) => { const m = [...document.querySelectorAll('.modal-wrap')].pop(); (primary ? m.querySelector('.btn.primary') : m.querySelector('.modal-btns .btn:not(.primary)')).click(); };
window.__bar = () => document.querySelector('.update-bar')?.textContent || null;
window.__toast = () => { const t = document.getElementById('toast'); return t.hidden ? null : t.textContent; };
window.__init = async (version = '0.3.6') => { const m = await import('/src/updater.js'); m.initUpdater({ isDirty: () => __dirty, version, plugin: __plugin, app: __app, firstDelayMs: 0 }); };
`;

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  → ${detail}`}`); if (!ok) failed++; };

let server;
let browser;
try {
  const { createServer } = await import('vite');
  server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await startBrowser();
  await browser.send('Page.enable');
  const E = browser.evaluate;

  // 새 페이지 + 가짜 부품 설정(cfg: 페이지 안에서 실행할 JS 코드 글자)
  async function fresh(cfg, storage = {}) {
    await browser.send('Page.navigate', { url });
    await E(`(async () => { for (let i = 0; i < 100 && !document.getElementById('appVersion')?.textContent.includes('v'); i++) await new Promise((r) => setTimeout(r, 50)); })()`);
    await E(`localStorage.clear(); ${Object.entries(storage).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('')} window.__cfg = {}; ${cfg}; ${HARNESS}`);
  }

  // 1) 자동 확인: 새 버전 → 알림 줄, 아래쪽 확인 단추·자동 확인 상자
  await fresh(`__cfg.fetchLatest = async () => ({ status: 200, body: ${JSON.stringify(releaseBody('v0.3.7'))} })`);
  await E('__init()');
  let bar = await E('__until(__bar)');
  check('자동 확인: 새 버전이면 홈 위쪽 알림 줄', /0\.3\.7/.test(bar) && /업데이트/.test(bar) && /나중에/.test(bar), bar);
  check('알림 줄은 #home 안 (문서 화면 판과 분리)', await E(`!!document.querySelector('#home > .update-bar')`));
  check('아래쪽 "업데이트 확인"·자동 확인 상자·인터넷 안내', await E(`!!document.querySelector('.update-foot .link-btn') && document.querySelector('.update-auto input').checked && /깃허브/.test(document.querySelector('.update-note').textContent)`));
  check('자동 확인은 저절로 내려받지 않음', !(await E('__calls')).includes('download'));
  await E(`[...document.querySelectorAll('.update-bar .btn')].find((b) => b.textContent === '나중에').click()`);
  check('"나중에"는 알림 줄만 닫음', (await E('__bar()')) === null);

  // 2) 조용한 실패: 오프라인·예외·403·깨진 JSON 은 화면에 아무것도 안 뜸
  for (const [name, f] of [['오프라인', 'async () => ({ status: 0 })'], ['예외', 'async () => { throw new Error("x"); }'], ['403', 'async () => ({ status: 403 })'], ['깨진 JSON', 'async () => ({ status: 200, body: "{oops" })']]) {
    await fresh(`__cfg.fetchLatest = ${f}`);
    await E('__init()');
    await E('__wait(300)');
    const s = await E(`({ bar: __bar(), modal: __modal(), toast: __toast(), called: __calls.includes('fetchLatest') })`);
    check(`자동 확인 ${name}: 조용히 넘어감`, s.called && !s.bar && !s.modal && !s.toast, JSON.stringify(s));
  }

  // 3) 자동 확인 끔 → 접속 안 함, 오늘 이미 확인 → 접속 안 함
  await fresh(`__cfg.fetchLatest = async () => ({ status: 0 })`, { 'co-update-auto': '0' });
  await E('__init()');
  await E('__wait(300)');
  check('자동 확인을 끄면 깃허브에 묻지 않음', !(await E('__calls')).includes('fetchLatest'));
  await fresh(`__cfg.fetchLatest = async () => ({ status: 0 })`, { 'co-update-last': String(Date.now() - 1000) });
  await E('__init()');
  await E('__wait(300)');
  check('하루 1번: 오늘 이미 확인했으면 묻지 않음', !(await E('__calls')).includes('fetchLatest'));
  // 수동 확인은 하루 제한과 상관없이, 최신이면 안내
  await E(`__cfg.fetchLatest = async () => ({ status: 200, body: ${JSON.stringify(releaseBody('v0.3.6'))} }); document.querySelector('.update-foot .link-btn').click()`);
  const t = await E(`__until(() => /최신/.test(__toast() || '') && __toast())`);
  check('수동 확인: 최신이면 "최신 버전" 안내', !!t, t);

  // 4) 저장 안 한 편집이 있으면 내려받기 전에 막음
  await fresh(`__cfg.fetchLatest = async () => ({ status: 200, body: ${JSON.stringify(releaseBody('v0.3.7'))} })`);
  await E('__init()');
  await E('__until(__bar)');
  await E(`__dirty = true; document.querySelector('.update-bar .btn.primary').click()`);
  let m = await E('__until(__modal)');
  check('저장 안 한 편집: 먼저 저장하라고 막음', /저장하지 않은/.test(m?.title), JSON.stringify(m));
  await E('__press(true)');
  check('막았을 때 내려받기 안 함', !(await E('__calls')).includes('download'));

  // 5) 처음부터 끝까지: 설치 허용 꺼짐 → 설정 → 내려받기(진행률) → 설치 확인 → 설치 → 확인 창 대기 → 사용자가 취소
  await E(`__dirty = false;
    __cfg.canInstall = async () => ({ canInstall: false });
    __cfg.openInstallSettings = () => new Promise((r) => { window.__backFromSettings = () => r({ canInstall: true }); });
    __cfg.download = (a) => { window.__dlArg = a; return new Promise((res) => { window.__finishDl = () => res({ versionCode: 13 }); }); };
    __cfg.install = async () => ({ committed: true });
    document.querySelector('.update-bar .btn.primary').click()`);
  m = await E('__until(__modal)');
  check('업데이트: 크기와 "앱이 닫혀요" 안내 후 확인', /0\.3\.7/.test(m?.title) && /40MB/.test(m?.msg) && /닫혀요/.test(m?.msg), JSON.stringify(m));
  await E('__press(true)');
  m = await E(`__until(() => /설치 허용/.test(__modal()?.title || '') && __modal())`);
  check('설치 허용이 꺼져 있으면 설정 안내', !!m, JSON.stringify(m));
  await E('__press(true)');
  check('설정에 다녀오는 동안 이어 할 업데이트를 기록', !!(await E(`__until(() => window.__backFromSettings && localStorage.getItem('co-update-pending'))`)));
  await E('__backFromSettings()');
  await E(`__until(() => window.__dlArg)`);
  const arg = await E('window.__dlArg');
  check('설정에서 돌아오면 내려받기 시작 (주소·크기·sha256 전달)', arg?.url?.endsWith('/v0.3.7/CleanOffice.apk') && arg.size === 40 * 1048576 && arg.sha256 === SHA, JSON.stringify(arg));
  check('설정 다녀온 뒤 기록 지움', (await E(`localStorage.getItem('co-update-pending')`)) === null);
  await E(`__emit('updateProgress', { received: 10 * 1048576, total: 40 * 1048576 })`);
  m = await E('__modal()');
  check('내려받기 진행률 표시', /25%/.test(m?.msg) && /내려받는 중/.test(m?.title), JSON.stringify(m));
  // 내려받는 사이 편집을 시작했다면 설치 전에 다시 막음
  await E(`__dirty = true; __finishDl()`);
  m = await E(`__until(() => /저장하지 않은/.test(__modal()?.title || '') && __modal())`);
  check('내려받은 뒤 편집 중이면 설치를 막음', !!m, JSON.stringify(m));
  await E('__press(true)');
  bar = await E('__until(__bar)');
  check('막힌 뒤 홈 위쪽에 "설치" 단추로 남음', /설치 준비/.test(bar) && /설치/.test(bar), bar);
  check('막혔을 때 설치 안 함', !(await E('__calls')).includes('install'));
  await E(`__dirty = false; document.querySelector('.update-bar .btn.primary').click()`);
  m = await E('__until(__modal)');
  check('설치 확인: 앱이 닫힌다고 안내', /설치/.test(m?.title) && /닫혀요/.test(m?.msg), JSON.stringify(m));
  await E('__press(true)');
  await E(`__until(() => __calls.includes('install'))`);
  check('설치 직전 버전을 기록 (다시 켰을 때 안내용)', /0\.3\.6/.test(await E(`localStorage.getItem('co-update-from')`)));
  await E(`__emit('updateStatus', { state: 'pendingUser', status: -1 })`);
  m = await E('__modal()');
  check('확인 창이 필요하면 안내', /확인 창/.test(m?.msg), JSON.stringify(m));
  await E(`__emit('updateStatus', { state: 'aborted', code: 'ABORTED' })`);
  const s5 = await E(`({ modal: __modal(), bar: __bar(), toast: __toast(), from: localStorage.getItem('co-update-from') })`);
  check('확인 창에서 취소: 오류 창 없이 "설치"로 되돌림', !s5.modal && /설치 준비/.test(s5.bar) && /취소/.test(s5.toast) && s5.from === null, JSON.stringify(s5));

  // 6) 설치 실패(서명 충돌) → 쉬운 안내 + 브라우저 단추, 받은 파일 버림
  await E(`document.querySelector('.update-bar .btn.primary').click()`);
  await E('__until(__modal)');
  await E('__press(true)');
  await E(`__until(() => __calls.filter((c) => c === 'install').length === 2)`);
  await E(`__emit('updateStatus', { state: 'failed', code: 'CONFLICT' })`);
  m = await E('__until(__modal)');
  check('서명 충돌: 지우고 새로 설치해야 한다고 안내', /서명/.test(m?.title) && /지우고 새로 설치/.test(m?.msg), JSON.stringify(m));
  await E('__press(true)');
  check('실패 안내의 "브라우저에서 받기" → 내려받기 페이지 열기', await E(`__until(() => __calls.includes('openReleasePage')).then(Boolean)`));
  check('실패하면 받은 파일 버림', (await E('__calls')).includes('discard'));

  // 7) 내려받기 실패(손상) → 안내, 취소 → 조용한 안내
  await fresh(`__cfg.fetchLatest = async () => ({ status: 200, body: ${JSON.stringify(releaseBody('v0.3.7'))} });
    __cfg.canInstall = async () => ({ canInstall: true });
    __cfg.download = async () => { throw Object.assign(new Error('bad'), { code: 'VERIFY_FAILED' }); }`);
  await E('__init()');
  await E('__until(__bar)');
  await E(`document.querySelector('.update-bar .btn.primary').click()`);
  await E('__until(__modal)');
  await E('__press(true)');
  m = await E(`__until(() => /올바르지/.test(__modal()?.title || '') && __modal())`);
  check('받은 파일 검사 실패: 손상 안내', !!m, JSON.stringify(m));
  await E('__press(false)');
  await E(`__cfg.download = () => new Promise((res, rej) => { __cfg.cancel = async () => { rej(Object.assign(new Error('c'), { code: 'CANCELLED' })); }; });
    document.querySelector('.update-bar .btn.primary').click()`);
  await E('__until(__modal)');
  await E('__press(true)');
  await E(`__until(() => /내려받는 중/.test(__modal()?.title || ''))`);
  await E('__press(false)'); // 취소 (뒤로가기도 이 단추)
  const s7 = await E(`__until(() => /취소/.test(__toast() || '')).then(() => ({ toast: __toast(), modal: __modal(), cancel: __calls.includes('cancel') }))`);
  check('내려받기 취소: 오류 창 없이 취소 안내', s7.cancel && !s7.modal && /취소/.test(s7.toast), JSON.stringify(s7));

  // 8) 업데이트 뒤 다시 켜면 안내, 설치 허용 설정 중 앱이 다시 켜졌으면 이어서
  await fresh(`__cfg.fetchLatest = async () => ({ status: 0 })`, { 'co-update-from': JSON.stringify({ from: '0.3.6', to: '0.3.7', at: Date.now() }) });
  await E(`__init('0.3.7')`);
  const t8 = await E(`__until(() => /업데이트됐어요/.test(__toast() || '') && __toast())`);
  check('다시 켰을 때 "업데이트됐어요" 안내', /0\.3\.7/.test(t8 || ''), t8);
  check('안내 뒤 기록 지움', (await E(`localStorage.getItem('co-update-from')`)) === null);
  const rel = JSON.parse(releaseBody('v0.3.7')).assets[0];
  await fresh(`__cfg.canInstall = async () => ({ canInstall: true })`, { 'co-update-pending': JSON.stringify({ at: Date.now(), release: { version: '0.3.7', tag: 'v0.3.7', asset: { name: rel.name, url: rel.browser_download_url, size: rel.size, sha256: SHA } } }) });
  await E('__init()');
  m = await E('__until(__modal)');
  check('설정 다녀오는 사이 앱이 다시 켜졌으면 이어서 할지 물음', /이어서/.test(m?.title), JSON.stringify(m));
  check('이어 하기 때는 자동 확인을 따로 하지 않음', !(await E('__calls')).includes('fetchLatest'));

  const errs = await E(`(window.__errs || []).length`);
  check('처리 안 된 오류 없음', !errs);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  browser?.close();
  await server?.close();
}
console.log(failed ? `\n실패 ${failed}건` : '\n모두 통과');
process.exit(failed ? 1 : 0);
