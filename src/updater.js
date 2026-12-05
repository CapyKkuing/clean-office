// 앱 안 업데이트 화면 (안드로이드 앱에서만). 판단은 update-check.js, 내려받기·설치는 안드로이드 AppUpdatePlugin.
// 흐름: (하루 1번 자동 또는 '업데이트 확인') → 홈 위쪽 알림 줄 → [업데이트] → 내려받기(취소 가능) → [설치] → 앱이 닫힘 → 다시 열면 '업데이트됐어요'
// 앱 시작·문서 열기(openSeq·다른 앱에서 열기)와는 따로 돈다: 기다리지 않고, 실패해도 조용히 넘어감.
import { registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { h, toast, ask } from './ui.js';
import { checkForUpdate, checkMessage, failureMessage, autoEnabled, compareVersions, KEY_AUTO, DAY_MS } from './update-check.js';

let AppUpdate = registerPlugin('AppUpdate');
let AppEvents = App;
const KEY_FROM = 'co-update-from'; // 설치 직전 버전 (다시 켰을 때 '업데이트됐어요' 안내)
const KEY_PENDING = 'co-update-pending'; // 설치 허용 설정에 다녀오는 동안 이어서 할 업데이트
const FIRST_CHECK_DELAY_MS = 4000; // 첫 화면·다른 앱에서 연 문서가 먼저 뜨도록

const storage = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 저장 불가 */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* 저장 불가 */ } },
};

let ctx = null; // { isDirty, version }
let found = null; // 찾은 새 버전 { version, tag, asset }
let phase = 'idle'; // idle | checking | downloading | ready | installing
let bar = null;
let installing = null; // 설치 중 안내 창
let watchdog = 0;
let waitingUser = false;

// plugin·app·firstDelayMs 는 시험(tests/browser/updater-ui.mjs)에서 가짜를 넣을 때만 씀
export function initUpdater({ isDirty, version, plugin, app, firstDelayMs = FIRST_CHECK_DELAY_MS }) {
  if (plugin) AppUpdate = plugin;
  if (app) AppEvents = app;
  ctx = { isDirty, version };
  addFooterControls();
  noticeJustUpdated();
  AppUpdate.addListener('updateStatus', onStatus).catch(() => {});
  AppEvents.addListener('resume', () => { if (waitingUser && phase === 'installing') armWatchdog(30000); }).catch(() => {});
  setTimeout(async () => {
    if (await resumePending()) return;
    runCheck(false);
  }, firstDelayMs);
}

// ---------- 확인 ----------
async function runCheck(manual) {
  if (phase !== 'idle') {
    if (manual) {
      if (found) showBar();
      toast(phase === 'checking' ? '확인하는 중이에요' : '업데이트를 진행하는 중이에요');
    }
    return;
  }
  phase = 'checking';
  if (manual) toast('새 버전 확인 중…', 1500);
  let res;
  try {
    res = await checkForUpdate({ fetchLatest: () => AppUpdate.fetchLatest(), currentVersion: ctx.version, storage, manual });
  } finally {
    phase = 'idle';
  }
  if (res.status === 'update') {
    found = res.release;
    showBar();
    if (manual) startUpdate();
  } else if (manual) {
    toast(checkMessage(res, ctx.version), 4000);
  }
}

// ---------- 홈 위쪽 알림 줄 ----------
function showBar() {
  bar?.remove();
  bar = null;
  if (!found) return;
  const ready = phase === 'ready';
  bar = h('div', { class: 'update-bar', role: 'status' },
    h('span', {}, ready ? `새 버전 ${found.version} 설치 준비가 끝났어요` : `새 버전 ${found.version}이 있어요`),
    h('button', { class: 'btn primary', onclick: () => (phase === 'ready' ? installNow() : startUpdate()) }, ready ? '설치' : '업데이트'),
    h('button', { class: 'btn', onclick: () => { bar?.remove(); bar = null; } }, '나중에'));
  document.getElementById('home')?.prepend(bar);
}

// ---------- 내려받기 ----------
async function startUpdate() {
  if (phase !== 'idle' || !found) return;
  const r = found;
  if (ctx.isDirty()) {
    await ask('저장하지 않은 편집 내용이 있어요', '먼저 저장한 뒤 업데이트해 주세요. 설치가 끝나면 앱이 닫혀서, 저장하지 않은 내용은 사라집니다.', { ok: '알겠어요', cancel: '닫기' });
    return;
  }
  const mb = Math.round(r.asset.size / 1048576);
  if (!await ask(`새 버전 ${r.version}로 업데이트할까요?`, `약 ${mb}MB를 내려받아요(와이파이 권장). 설치가 끝나면 앱이 닫혀요. 그때 클린오피스를 다시 열어 주세요.`, { ok: '내려받기', cancel: '나중에' })) return;
  if (!await ensureInstallAllowed(r)) return;
  await download(r);
}

// 설치 허용(출처를 알 수 없는 앱 설치)이 꺼져 있으면 설정 화면으로 안내하고, 돌아오면 이어서 진행
async function ensureInstallAllowed(r) {
  let allowed = (await AppUpdate.canInstall().catch(() => ({ canInstall: true }))).canInstall;
  if (allowed) return true;
  if (!await ask('설치 허용이 필요해요', '다음 화면에서 클린오피스의 "이 출처 허용"(출처를 알 수 없는 앱 설치)을 켠 뒤, 뒤로 가기로 돌아와 주세요. 처음 한 번만 하면 됩니다.', { ok: '설정 열기', cancel: '그만두기' })) return false;
  // 설정을 바꾸는 동안 휴대폰이 앱을 다시 시작할 수 있어 기록해 둠 (다시 켜지면 resumePending)
  storage.set(KEY_PENDING, JSON.stringify({ release: r, at: Date.now() }));
  try {
    allowed = (await AppUpdate.openInstallSettings()).canInstall;
  } catch {
    allowed = false;
  }
  storage.del(KEY_PENDING);
  if (!allowed) failDialog('NO_PERMISSION');
  return !!allowed;
}

async function resumePending() {
  const raw = storage.get(KEY_PENDING);
  if (!raw) return false;
  storage.del(KEY_PENDING);
  let p;
  try { p = JSON.parse(raw); } catch { return false; }
  const r = p?.release;
  if (!r?.asset || !(Date.now() - p.at < 60 * 60 * 1000) || !(compareVersions(r.version, ctx.version) > 0)) return false;
  const allowed = (await AppUpdate.canInstall().catch(() => ({}))).canInstall;
  if (!allowed) return false;
  found = r;
  showBar();
  if (ctx.isDirty()) return true;
  if (await ask('업데이트를 이어서 할까요?', `설치 허용이 켜졌어요. 새 버전 ${r.version}을 내려받을까요?`, { ok: '내려받기', cancel: '나중에' })) download(r);
  return true;
}

async function download(r) {
  if (phase !== 'idle') return;
  phase = 'downloading';
  const ui = progressModal(r, () => AppUpdate.cancel().catch(() => {}));
  let sub = null;
  try {
    sub = await AppUpdate.addListener('updateProgress', (p) => ui.set(p.received, p.total));
    await AppUpdate.download({ url: r.asset.url, size: r.asset.size, sha256: r.asset.sha256 });
    phase = 'ready';
  } catch (e) {
    phase = 'idle';
    if (e?.code === 'CANCELLED') toast('내려받기를 취소했어요');
    else failDialog(e?.code);
    return;
  } finally {
    sub?.remove();
    ui.close();
  }
  showBar();
  installNow();
}

function progressModal(r, onCancel) {
  const fill = h('div', { class: 'update-progress-fill' });
  const txt = h('p', { class: 'modal-msg' }, '내려받는 중…');
  const mb = (n) => (n / 1048576).toFixed(1);
  const wrap = h('div', { class: 'modal-wrap' },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      h('b', { class: 'modal-title' }, `새 버전 ${r.version} 내려받는 중`),
      h('div', { class: 'update-progress' }, fill),
      txt,
      // 뒤로가기도 이 단추를 누른 것과 같음 (closeModal)
      h('div', { class: 'modal-btns' }, h('button', { class: 'btn', onclick: () => { txt.textContent = '취소하는 중…'; onCancel(); } }, '취소'))));
  document.body.append(wrap);
  return {
    set(rcv, tot) {
      const pct = tot > 0 ? Math.min(100, Math.floor((rcv / tot) * 100)) : 0;
      fill.style.width = `${pct}%`;
      txt.textContent = `${mb(rcv)} / ${mb(tot)} MB (${pct}%)`;
    },
    close() { wrap.remove(); },
  };
}

// ---------- 설치 ----------
async function installNow() {
  if (phase !== 'ready' || !found) return;
  if (ctx.isDirty()) {
    await ask('저장하지 않은 편집 내용이 있어요', '설치하면 앱이 닫혀서 그 내용이 사라져요. 먼저 저장한 뒤, 홈 화면 위쪽의 "설치"를 눌러 주세요.', { ok: '알겠어요', cancel: '닫기' });
    return;
  }
  if (!await ask('지금 설치할까요?', '설치가 끝나면 앱이 닫혀요. 홈 화면에서 클린오피스를 다시 열어 주세요. 휴대폰에 따라 확인 창이 한 번 뜰 수 있어요.', { ok: '설치', cancel: '나중에' })) return;
  if (ctx.isDirty()) return; // 확인 창이 떠 있는 사이 바뀐 경우
  phase = 'installing';
  waitingUser = false;
  storage.set(KEY_FROM, JSON.stringify({ from: ctx.version, to: found.version, at: Date.now() }));
  showInstalling('설치하는 중… 잠시 기다려 주세요');
  try {
    await AppUpdate.install();
    if (phase === 'installing' && !waitingUser) armWatchdog(60000);
  } catch (e) {
    closeInstalling();
    storage.del(KEY_FROM);
    if (e?.code === 'NOT_READY') { phase = 'idle'; showBar(); failDialog('VERIFY_FAILED'); return; }
    phase = 'ready';
    failDialog(e?.code);
  }
}

function onStatus(s) {
  clearTimeout(watchdog);
  if (s?.state === 'pendingUser') {
    waitingUser = true;
    setInstallingText('확인 창에서 "업데이트"(또는 "설치")를 눌러 주세요');
    return;
  }
  waitingUser = false;
  closeInstalling();
  if (phase !== 'installing') return; // 화면이 다시 만들어진 뒤 늦게 온 결과 등
  if (s?.state === 'success') {
    phase = 'idle';
    toast('업데이트를 설치했어요');
    return;
  }
  storage.del(KEY_FROM);
  if (s?.state === 'aborted') {
    phase = 'ready';
    showBar();
    toast('설치를 취소했어요. 홈 위쪽의 "설치"로 다시 할 수 있어요', 4500);
    return;
  }
  // 실패: 받은 파일은 버리고 처음부터 (저장 공간 부족은 공간을 비운 뒤 다시 설치할 수 있게 남김)
  if (s?.code === 'STORAGE') phase = 'ready';
  else { phase = 'idle'; AppUpdate.discard().catch(() => {}); }
  showBar();
  failDialog(s?.code);
}

function armWatchdog(ms) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (phase !== 'installing') return;
    closeInstalling();
    phase = 'ready';
    waitingUser = false;
    showBar();
    failDialog('TIMEOUT');
  }, ms);
}

function showInstalling(text) {
  closeInstalling();
  const msg = h('p', { class: 'modal-msg' }, text);
  installing = h('div', { class: 'modal-wrap' },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      h('b', { class: 'modal-title' }, '새 버전 설치'),
      msg,
      // 닫아도 설치는 계속됨 (안내 창만 닫음)
      h('div', { class: 'modal-btns' }, h('button', { class: 'btn', onclick: () => closeInstalling() }, '닫기'))));
  installing.msg = msg;
  document.body.append(installing);
}
function setInstallingText(t) { if (installing) installing.msg.textContent = t; }
function closeInstalling() { installing?.remove(); installing = null; }

async function failDialog(code) {
  const m = failureMessage(code);
  if (await ask(m.title, m.message, { ok: '브라우저에서 받기', cancel: '닫기' })) {
    AppUpdate.openReleasePage().catch(() => toast('브라우저를 열 수 없어요', 4000));
  }
}

// ---------- 다시 켰을 때 ----------
function noticeJustUpdated() {
  const raw = storage.get(KEY_FROM);
  if (!raw) return;
  let p = null;
  try { p = JSON.parse(raw); } catch { /* 깨진 기록 */ }
  if (p && compareVersions(ctx.version, p.from) > 0) {
    storage.del(KEY_FROM);
    setTimeout(() => toast(`클린오피스 v${ctx.version}로 업데이트됐어요`, 4000), 800);
  } else if (!p || !(Date.now() - p.at < DAY_MS)) {
    storage.del(KEY_FROM);
  }
}

// ---------- 홈 아래쪽: 업데이트 확인 단추 · 자동 확인 끄기 ----------
function addFooterControls() {
  const foot = document.querySelector('.app-foot');
  if (!foot) return;
  const box = h('input', { type: 'checkbox' });
  box.checked = autoEnabled(storage);
  box.addEventListener('change', () => storage.set(KEY_AUTO, box.checked ? '1' : '0'));
  foot.append(
    h('div', { class: 'update-foot' },
      h('button', { class: 'link-btn', onclick: () => runCheck(true) }, '업데이트 확인'),
      h('label', { class: 'update-auto' }, box, '앱을 켤 때 새 버전 확인 (하루 1번)')),
    h('div', { class: 'update-note' }, '새 버전을 확인할 때 깃허브(github.com)에 접속해요. 보내는 것은 버전 확인 요청뿐이고, 문서나 기기 정보는 보내지 않아요.'));
}
