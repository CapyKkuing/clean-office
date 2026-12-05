// 앱 안 업데이트: 새 버전 확인 판단 (순수 함수만. 안드로이드·화면 코드는 updater.js)
// 깃허브 공개 API(releases/latest)의 응답을 해석해 "새 버전이 있는지, 어떤 파일을 받을지"를 정한다.
// 토큰·식별자는 쓰지 않는다. 실제 내려받기·설치는 안드로이드 쪽(AppUpdatePlugin)이 하고,
// 거기서도 주소·크기·sha256 을 다시 검사한다.

export const REPO = 'CapyKkuing/clean-office';
export const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
export const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_APK_BYTES = 200 * 1024 * 1024;

export const KEY_AUTO = 'co-update-auto'; // '0' 이면 자동 확인 끔
export const KEY_LAST = 'co-update-last'; // 마지막 자동 확인 시각(ms)

// '0.3.10' → [0, 3, 10]. 'v' 앞붙이 허용. 그 밖의 모양(베타 꼬리표 등)은 null
export function parseVersion(v) {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(v ?? '').trim());
  return m ? m.slice(1).map(Number) : null;
}

// a > b 면 1, 같으면 0, 작으면 -1. 해석할 수 없으면 NaN (→ 업데이트로 보지 않음)
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return NaN;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

// 받을 APK 주소는 이 저장소의 그 버전 릴리스 파일만 (https, github.com, 계정·포트·쿼리 없음)
// testOrigin: 디버그 빌드에서 시험 서버를 쓸 때만 안드로이드가 알려 주는 주소(예: http://127.0.0.1:8787).
//   릴리스 빌드의 안드로이드 쪽은 이 값을 주지 않고, 내려받기 주소도 github 만 허용하므로 릴리스에서는 켜질 수 없음.
export function isAllowedAssetUrl(url, tag, testOrigin) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password || u.search || u.hash) return false;
  const isGithub = u.protocol === 'https:' && u.hostname === 'github.com' && !u.port;
  if (!isGithub && !(isTestOrigin(testOrigin) && u.origin === testOrigin)) return false;
  const prefix = `/${REPO}/releases/download/${tag}/`;
  if (!u.pathname.startsWith(prefix)) return false;
  const file = u.pathname.slice(prefix.length);
  return /^[A-Za-z0-9._-]+\.apk$/.test(file);
}

function isTestOrigin(o) {
  if (typeof o !== 'string' || !o) return false;
  try { const u = new URL(o); return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === o; } catch { return false; }
}

// 깃허브 API 응답(글자) → { kind: 'update', version, tag, asset } | { kind: 'none' } | { kind: 'invalid', reason }
export function parseRelease(body, currentVersion, { testOrigin } = {}) {
  let j;
  try { j = typeof body === 'string' ? JSON.parse(body) : body; } catch { return { kind: 'invalid', reason: 'json' }; }
  if (!j || typeof j !== 'object') return { kind: 'invalid', reason: 'json' };
  if (j.draft || j.prerelease) return { kind: 'none' };
  const tag = typeof j.tag_name === 'string' ? j.tag_name : '';
  const version = parseVersion(tag)?.join('.');
  if (!version) return { kind: 'invalid', reason: 'tag' };
  const cmp = compareVersions(version, currentVersion);
  if (Number.isNaN(cmp)) return { kind: 'invalid', reason: 'current' };
  if (cmp <= 0) return { kind: 'none', version };
  const assets = Array.isArray(j.assets) ? j.assets : [];
  // 정확한 이름만: 버전 붙은 파일 먼저, 없으면 고정 이름
  const pick = [`CleanOffice-${version}.apk`, 'CleanOffice.apk']
    .map((name) => assets.find((a) => a && a.name === name))
    .find(Boolean);
  if (!pick) return { kind: 'invalid', reason: 'asset' };
  if (pick.state && pick.state !== 'uploaded') return { kind: 'invalid', reason: 'asset' };
  const size = pick.size;
  if (!Number.isSafeInteger(size) || size < 1024 * 1024 || size > MAX_APK_BYTES) return { kind: 'invalid', reason: 'size' };
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(pick.digest ?? ''));
  if (!m) return { kind: 'invalid', reason: 'digest' };
  if (!isAllowedAssetUrl(pick.browser_download_url, tag, testOrigin)) return { kind: 'invalid', reason: 'url' };
  return {
    kind: 'update',
    version,
    tag,
    asset: { name: pick.name, url: pick.browser_download_url, size, sha256: m[1].toLowerCase() },
  };
}

export function autoEnabled(storage) {
  return storage.get(KEY_AUTO) !== '0';
}

// 자동 확인은 하루 1번. 시계가 뒤로 갔으면(마지막 시각이 미래) 다시 확인
export function shouldAutoCheck({ enabled, lastCheckAt, now }) {
  if (!enabled) return false;
  const last = Number(lastCheckAt);
  if (!Number.isFinite(last) || last <= 0) return true;
  return now - last >= DAY_MS || now < last;
}

// fetchLatest(): Promise<{ status: number, body?: string }> (안드로이드가 깃허브에 GET 한 결과. 연결 실패는 status 0)
// 어떤 경우에도 예외를 던지지 않고 결과 모양으로 돌려줌 (앱 시작·문서 열기를 막지 않게)
// 결과 status: 'update' | 'none' | 'skipped' | 'offline' | 'limited' | 'error'
export async function checkForUpdate({ fetchLatest, currentVersion, storage, now = Date.now(), manual = false, timeoutMs = 15000 }) {
  if (!manual) {
    if (!shouldAutoCheck({ enabled: autoEnabled(storage), lastCheckAt: storage.get(KEY_LAST), now })) return { status: 'skipped' };
    // 실패해도 오늘은 다시 묻지 않음 (깃허브 횟수 제한·배터리)
    try { storage.set(KEY_LAST, String(now)); } catch { /* 저장 불가 */ }
  }
  let res;
  let timer;
  try {
    res = await Promise.race([
      Promise.resolve().then(fetchLatest),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 0, timeout: true }), timeoutMs); }),
    ]);
  } catch {
    res = { status: 0 };
  } finally {
    clearTimeout(timer);
  }
  const code = Number(res?.status) || 0;
  if (code === 0) return { status: 'offline' };
  if (code === 403 || code === 429) return { status: 'limited' };
  if (code !== 200) return { status: 'error', reason: `http${code}` };
  const r = parseRelease(res.body, currentVersion, { testOrigin: res.testOrigin });
  if (r.kind === 'update') return { status: 'update', release: r };
  if (r.kind === 'none') return { status: 'none', latest: r.version };
  return { status: 'error', reason: r.reason };
}

// 수동 확인 결과 안내 (자동 확인은 새 버전이 있을 때만 화면에 보임)
export function checkMessage(result, currentVersion) {
  switch (result.status) {
    case 'none': return `지금 최신 버전이에요 (v${currentVersion})`;
    case 'offline': return '인터넷에 연결되지 않아 확인하지 못했어요';
    case 'limited': return '확인 요청이 많아 잠시 막혔어요. 한 시간쯤 뒤에 다시 눌러 주세요';
    case 'update': return `새 버전 ${result.release.version}이 있어요`;
    default: return '새 버전을 확인하지 못했어요. 잠시 후 다시 시도해 주세요';
  }
}

// 내려받기·설치 실패 안내. code 는 안드로이드 쪽이 돌려준 값
export function failureMessage(code) {
  const m = {
    NETWORK: ['내려받지 못했어요', '인터넷 연결이 끊겼거나 느려요. 와이파이에서 다시 시도해 주세요.'],
    VERIFY_FAILED: ['받은 파일이 올바르지 않아요', '내려받는 중 파일이 손상됐어요. 다시 시도해 주세요. 계속 안 되면 브라우저에서 받아 주세요.'],
    URL_BLOCKED: ['허용되지 않은 주소예요', '안전을 위해 클린오피스 깃허브 릴리스에서만 업데이트를 받아요.'],
    STORAGE: ['저장 공간이 부족해요', '휴대폰 저장 공간을 100MB 이상 비운 뒤 다시 시도해 주세요.'],
    SIGNATURE_MISMATCH: ['지금 앱과 서명이 달라 업데이트할 수 없어요', '지금 깔린 클린오피스가 다른 키로 만든 판(시험용 등)이에요. 앱을 지우고 새로 설치해야 해요. 지우면 최근 문서 목록이 사라집니다(원본 파일은 그대로).'],
    CONFLICT: ['지금 앱과 서명이 달라 업데이트할 수 없어요', '지금 깔린 클린오피스가 다른 키로 만든 판(시험용 등)일 수 있어요. 앱을 지우고 새로 설치해야 해요. 지우면 최근 문서 목록이 사라집니다(원본 파일은 그대로).'],
    NOT_NEWER: ['이미 같거나 더 새 버전이에요', '받은 파일이 지금 앱보다 새 버전이 아니라 설치하지 않았어요.'],
    INVALID: ['설치 파일이 올바르지 않아요', '클린오피스 설치 파일이 아니거나 손상됐어요. 브라우저에서 받아 주세요.'],
    NO_PERMISSION: ['설치 허용이 꺼져 있어요', '설정에서 클린오피스의 "출처를 알 수 없는 앱 설치"를 허용해야 앱 안에서 업데이트할 수 있어요.'],
    BLOCKED: ['휴대폰이 설치를 막았어요', '기기 관리 정책이나 보안 설정이 설치를 막았어요. 브라우저에서 받아 설치해 보세요.'],
    INCOMPATIBLE: ['이 휴대폰에 설치할 수 없어요', '이 버전은 이 휴대폰과 맞지 않아요.'],
    TIMEOUT: ['설치 결과를 받지 못했어요', '설치가 끝났는지 확인하지 못했어요. 앱을 다시 열어 버전을 확인해 주세요.'],
    BUSY: ['이미 업데이트 중이에요', '진행 중인 업데이트가 끝난 뒤 다시 시도해 주세요.'],
  }[code];
  return m ? { title: m[0], message: m[1] } : { title: '업데이트하지 못했어요', message: '잠시 후 다시 시도하거나 브라우저에서 받아 설치해 주세요.' };
}
