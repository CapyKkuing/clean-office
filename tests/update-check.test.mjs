import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions, parseVersion, isAllowedAssetUrl, parseRelease, shouldAutoCheck, checkForUpdate,
  checkMessage, failureMessage, DAY_MS, KEY_AUTO, KEY_LAST,
} from '../src/update-check.js';

const SHA = '55b3087437cce29eda1c50262aebd5464814739190e5ba0933240fb28a9ab039';
const asset = (name, tag = 'v0.3.6', extra = {}) => ({
  name, size: 40778539, digest: `sha256:${SHA}`, state: 'uploaded',
  browser_download_url: `https://github.com/CapyKkuing/clean-office/releases/download/${tag}/${name}`, ...extra,
});
const release = (tag, assets, extra = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets, ...extra });
const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), m }; };

test('버전 비교: 자리마다 숫자로 (0.3.10 > 0.3.9, v 앞붙이 허용)', () => {
  assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
  assert.equal(compareVersions('0.3.9', '0.3.10'), -1);
  assert.equal(compareVersions('v0.3.6', '0.3.6'), 0);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.equal(compareVersions('0.4.0', '0.3.12'), 1);
  assert.ok(Number.isNaN(compareVersions('0.3.6-beta', '0.3.5')));
  assert.ok(Number.isNaN(compareVersions('', '0.3.5')));
  assert.equal(parseVersion(' v1.2.3 ').join('.'), '1.2.3');
  assert.equal(parseVersion('1.2'), null);
});

test('주소 허용: 이 저장소·이 버전의 릴리스 APK 만', () => {
  const ok = 'https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk';
  assert.ok(isAllowedAssetUrl(ok, 'v0.3.6'));
  for (const bad of [
    'http://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk', // 평문
    'https://github.com/CapyKkuing/clean-office/releases/download/v0.3.5/CleanOffice.apk', // 다른 버전
    'https://github.com/someone/clean-office/releases/download/v0.3.6/CleanOffice.apk', // 다른 저장소
    'https://github.com.evil.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk',
    'https://evil.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk',
    'https://user@github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk',
    'https://github.com:8443/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk',
    'https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.apk?x=1',
    'https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/../../x/CleanOffice.apk',
    'https://github.com/CapyKkuing/clean-office/releases/download/v0.3.6/CleanOffice.zip',
    'https://release-assets.githubusercontent.com/github-production-release-asset/1/x', // 리디렉션 호스트는 안드로이드 쪽에서만
    'javascript:alert(1)', 'not a url', '',
  ]) assert.equal(isAllowedAssetUrl(bad, 'v0.3.6'), false, bad);
});

test('디버그 시험 서버: 안드로이드가 testOrigin 을 줄 때만 그 주소의 같은 경로 파일 허용', () => {
  const T = 'http://127.0.0.1:8787';
  const local = `${T}/CapyKkuing/clean-office/releases/download/v0.3.7/CleanOffice.apk`;
  assert.ok(isAllowedAssetUrl(local, 'v0.3.7', T));
  // 릴리스 빌드처럼 testOrigin 이 없으면 거부
  assert.equal(isAllowedAssetUrl(local, 'v0.3.7'), false);
  assert.equal(isAllowedAssetUrl(local, 'v0.3.7', null), false);
  // 다른 포트·호스트, 경로 규칙 어김, 이상한 testOrigin 값은 거부
  assert.equal(isAllowedAssetUrl('http://127.0.0.1:9999/CapyKkuing/clean-office/releases/download/v0.3.7/CleanOffice.apk', 'v0.3.7', T), false);
  assert.equal(isAllowedAssetUrl(`${T}/other/CleanOffice.apk`, 'v0.3.7', T), false);
  assert.equal(isAllowedAssetUrl(local, 'v0.3.7', `${T}/`), false);
  assert.equal(isAllowedAssetUrl(local, 'v0.3.7', 'javascript:x'), false);
  // checkForUpdate 가 안드로이드의 testOrigin 을 그대로 넘김
  const body = JSON.stringify(release('v0.3.7', [asset('CleanOffice.apk', 'v0.3.7', { browser_download_url: local })]));
  assert.equal(parseRelease(body, '0.3.6').kind, 'invalid');
  assert.equal(parseRelease(body, '0.3.6', { testOrigin: T }).kind, 'update');
  return checkForUpdate({ fetchLatest: async () => ({ status: 200, body, testOrigin: T }), currentVersion: '0.3.6', storage: mem(), manual: true })
    .then((r) => assert.equal(r.status, 'update'))
    .then(() => checkForUpdate({ fetchLatest: async () => ({ status: 200, body }), currentVersion: '0.3.6', storage: mem(), manual: true }))
    .then((r) => assert.equal(r.status, 'error'));
});

test('릴리스 해석: 새 버전이면 정확한 이름의 파일을 고름 (버전 붙은 이름 먼저)', () => {
  const r = parseRelease(JSON.stringify(release('v0.3.6', [asset('CleanOffice.apk'), asset('CleanOffice-0.3.6.apk'), asset('notes.txt')])), '0.3.5');
  assert.equal(r.kind, 'update');
  assert.equal(r.version, '0.3.6');
  assert.equal(r.asset.name, 'CleanOffice-0.3.6.apk');
  assert.equal(r.asset.sha256, SHA);
  assert.equal(r.asset.size, 40778539);
  const only = parseRelease(release('v0.3.6', [asset('CleanOffice.apk')]), '0.3.5');
  assert.equal(only.asset.name, 'CleanOffice.apk');
});

test('릴리스 해석: 같거나 옛 버전·초안·시험판은 업데이트 아님', () => {
  assert.equal(parseRelease(release('v0.3.5', [asset('CleanOffice.apk', 'v0.3.5')]), '0.3.5').kind, 'none');
  assert.equal(parseRelease(release('v0.3.4', [asset('CleanOffice.apk', 'v0.3.4')]), '0.3.5').kind, 'none');
  assert.equal(parseRelease(release('v0.3.6', [asset('CleanOffice.apk')], { draft: true }), '0.3.5').kind, 'none');
  assert.equal(parseRelease(release('v0.3.6', [asset('CleanOffice.apk')], { prerelease: true }), '0.3.5').kind, 'none');
});

test('릴리스 해석: 깨진 응답·이상한 파일은 거부 (설치로 넘어가지 않음)', () => {
  const cases = [
    ['{not json', 'json'],
    ['null', 'json'],
    [release('latest', [asset('CleanOffice.apk')]), 'tag'],
    [release('v0.3.6', [asset('Clean0ffice.apk'), asset('CleanOffice.apk.zip')]), 'asset'],
    [release('v0.3.6', []), 'asset'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { digest: undefined })]), 'digest'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { digest: 'sha1:abc' })]), 'digest'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { size: 0 })]), 'size'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { size: 900 * 1024 * 1024 })]), 'size'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { size: '40778539' })]), 'size'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { state: 'starter' })]), 'asset'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.6', { browser_download_url: 'https://evil.com/CleanOffice.apk' })]), 'url'],
    [release('v0.3.6', [asset('CleanOffice.apk', 'v0.3.5')]), 'url'], // 태그와 다른 버전 폴더
  ];
  for (const [body, reason] of cases) {
    const r = parseRelease(typeof body === 'string' ? body : JSON.stringify(body), '0.3.5');
    assert.deepEqual(r, { kind: 'invalid', reason }, JSON.stringify(body).slice(0, 120));
  }
});

test('자동 확인: 하루 1번, 끄면 안 함, 시계가 뒤로 가면 다시', () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldAutoCheck({ enabled: true, lastCheckAt: null, now }), true);
  assert.equal(shouldAutoCheck({ enabled: true, lastCheckAt: String(now - DAY_MS + 1000), now }), false);
  assert.equal(shouldAutoCheck({ enabled: true, lastCheckAt: String(now - DAY_MS), now }), true);
  assert.equal(shouldAutoCheck({ enabled: true, lastCheckAt: String(now + DAY_MS), now }), true);
  assert.equal(shouldAutoCheck({ enabled: false, lastCheckAt: null, now }), false);
  assert.equal(shouldAutoCheck({ enabled: true, lastCheckAt: 'garbage', now }), true);
});

test('확인: 실패는 모두 조용한 결과로 (예외 없음), 자동 확인은 실패해도 오늘 다시 안 함', async () => {
  const now = 1_800_000_000_000;
  const cur = '0.3.5';
  const run = (fetchLatest, opts = {}) => checkForUpdate({ fetchLatest, currentVersion: cur, storage: mem(), now, ...opts });
  assert.equal((await run(async () => ({ status: 0 }))).status, 'offline');
  assert.equal((await run(async () => { throw new Error('boom'); })).status, 'offline');
  assert.equal((await run(() => { throw new Error('sync boom'); })).status, 'offline');
  assert.equal((await run(async () => ({ status: 403, body: '{"message":"rate limit"}' }))).status, 'limited');
  assert.equal((await run(async () => ({ status: 500 }))).status, 'error');
  assert.equal((await run(async () => ({ status: 200, body: '<html>' }))).status, 'error');
  assert.equal((await run(async () => ({ status: 200, body: JSON.stringify(release('v0.3.5', [])) }))).status, 'none');
  const up = await run(async () => ({ status: 200, body: JSON.stringify(release('v0.3.6', [asset('CleanOffice.apk')])) }));
  assert.equal(up.status, 'update');
  assert.equal(up.release.version, '0.3.6');
  // 시간 초과: 끝나지 않는 요청도 정해진 시간 뒤 offline 으로
  const t0 = Date.now();
  assert.equal((await run(() => new Promise(() => {}), { timeoutMs: 50 })).status, 'offline');
  assert.ok(Date.now() - t0 < 2000);

  const s = mem();
  let calls = 0;
  const f = async () => { calls++; return { status: 0 }; };
  await checkForUpdate({ fetchLatest: f, currentVersion: cur, storage: s, now });
  assert.equal(s.get(KEY_LAST), String(now));
  assert.equal((await checkForUpdate({ fetchLatest: f, currentVersion: cur, storage: s, now: now + 1000 })).status, 'skipped');
  assert.equal(calls, 1);
  // 수동 확인은 하루 제한과 상관없이
  await checkForUpdate({ fetchLatest: f, currentVersion: cur, storage: s, now: now + 1000, manual: true });
  assert.equal(calls, 2);
  // 자동 확인 끔
  const off = mem({ [KEY_AUTO]: '0' });
  assert.equal((await checkForUpdate({ fetchLatest: f, currentVersion: cur, storage: off, now })).status, 'skipped');
  assert.equal(calls, 2);
});

test('안내 문구: 결과·실패 코드마다 쉬운 말, 모르는 코드도 안내', () => {
  assert.match(checkMessage({ status: 'none' }, '0.3.6'), /최신/);
  assert.match(checkMessage({ status: 'offline' }, '0.3.6'), /인터넷/);
  assert.match(checkMessage({ status: 'error' }, '0.3.6'), /확인하지 못했/);
  for (const c of ['NETWORK', 'VERIFY_FAILED', 'STORAGE', 'SIGNATURE_MISMATCH', 'CONFLICT', 'NO_PERMISSION', 'what']) {
    const m = failureMessage(c);
    assert.ok(m.title && m.message, c);
  }
  assert.match(failureMessage('CONFLICT').message, /지우고 새로 설치/);
});
