// 앱 안 업데이트 폰 시험용 서버 (PC에서 실행, 디버그 빌드 전용)
// 깃허브 API·릴리스 파일 주소를 흉내 내어, 폰의 "클린오피스 시험" 앱이 이 PC에서 새 버전 APK 를 받게 함.
//
// 사용: node tools/update-test-server.mjs <새 버전 APK> <버전(예: 0.3.7)> [모드]
//   모드: ok(기본) | corrupt(받은 파일 손상 → 검사 실패 안내) | ratelimit(403 → 조용히 넘어감·수동 확인 땐 안내)
//         | offline(연결 끊음 → 조용히 넘어감)
// 폰 연결: adb reverse tcp:8787 tcp:8787  (폰의 127.0.0.1:8787 이 이 PC 로 이어짐)
// 앱에 시험 주소 알려 주기 (디버그 앱에서만 동작):
//   adb shell "run-as io.github.capykkuing.cleanoffice.debug sh -c 'echo http://127.0.0.1:8787 > files/update-test-base.txt'"
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [apkPath, version, mode = 'ok'] = process.argv.slice(2);
if (!apkPath || !/^\d+\.\d+\.\d+$/.test(version || '')) {
  console.error('사용: node tools/update-test-server.mjs <새 버전 APK> <버전 예: 0.3.7> [ok|corrupt|ratelimit|offline]');
  process.exit(1);
}
const PORT = Number(process.env.PORT || 8787);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const apk = readFileSync(apkPath);
const sha = createHash('sha256').update(apk).digest('hex');
const tag = `v${version}`;
const filePath = `/CapyKkuing/clean-office/releases/download/${tag}/CleanOffice.apk`;

const release = {
  tag_name: tag, draft: false, prerelease: false,
  assets: [{ name: 'CleanOffice.apk', size: apk.length, digest: `sha256:${sha}`, state: 'uploaded', browser_download_url: ORIGIN + filePath }],
};

createServer((req, res) => {
  const path = req.url.split('?')[0];
  console.log(new Date().toLocaleTimeString(), req.method, path, `UA=${req.headers['user-agent']}`);
  if (mode === 'offline') return req.socket.destroy();
  if (path === '/repos/CapyKkuing/clean-office/releases/latest') {
    if (mode === 'ratelimit') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"message":"API rate limit exceeded"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(release));
  }
  if (path === filePath) {
    const body = mode === 'corrupt' ? Buffer.concat([apk.subarray(0, apk.length - 1), Buffer.from([apk[apk.length - 1] ^ 0xff])]) : apk;
    res.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': body.length });
    return res.end(body);
  }
  res.writeHead(404);
  res.end();
}).listen(PORT, '127.0.0.1', () => {
  console.log(`시험 서버: ${ORIGIN} (모드 ${mode})`);
  console.log(`새 버전 ${tag}: ${apkPath} ${apk.length} bytes sha256 ${sha}`);
});
