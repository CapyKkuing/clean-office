// 회귀 시험: 문서 A를 여는(그리는) 도중 문서 B를 열면 화면에 B만 남아야 함
// 실행: npm run test:browser   (크롬 또는 엣지가 설치돼 있어야 함. 화면 없이 돌아감)
// 하는 일: 시험 파일(PDF 150쪽·PDF 3쪽·DOCX·PPTX·HWP)을 임시 폴더에 만들고, vite 개발 서버와 헤드리스 크롬을 띄워
//          A를 열고 0~300ms 뒤 B를 여는 조합마다 화면(판 개수·쪽 수·도구 단추·상단 단추·'여는 중' 표시)을 확인함.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(root, 'package.json'));
const work = mkdtempSync(join(tmpdir(), 'co-open-race-'));
const fixtures = join(work, 'fixtures');

// ---------- 시험 파일 ----------
async function makeFixtures() {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(fixtures);
  const { jsPDF } = await import('jspdf');
  const pdf = (label, pages) => {
    const d = new jsPDF({ unit: 'mm', format: 'a4' });
    for (let p = 1; p <= pages; p++) {
      if (p > 1) d.addPage();
      d.setFontSize(40);
      d.text(`${label} ${p}`, 105, 60, { align: 'center' });
      d.setFontSize(10);
      for (let l = 0; l < 40; l++) d.text(`${label} page ${p} line ${l + 1}. The quick brown fox jumps over the lazy dog.`, 20, 90 + l * 5);
    }
    return Buffer.from(d.output('arraybuffer'));
  };
  writeFileSync(join(fixtures, 'A.pdf'), pdf('A', 150));
  writeFileSync(join(fixtures, 'B.pdf'), pdf('B', 3));

  const { Document, Packer, Paragraph, HeadingLevel } = await import('docx');
  const kids = [];
  for (let s = 1; s <= 12; s++) {
    kids.push(new Paragraph({ text: `B docx ${s}`, heading: HeadingLevel.HEADING_1 }));
    for (let p = 1; p <= 14; p++) kids.push(new Paragraph({ text: `B docx ${s}-${p}. The quick brown fox jumps over the lazy dog.` }));
  }
  writeFileSync(join(fixtures, 'B.docx'), await Packer.toBuffer(new Document({ sections: [{ children: kids }] })));

  const PptxGenJS = (await import('pptxgenjs')).default;
  const deck = new PptxGenJS();
  for (let i = 1; i <= 3; i++) deck.addSlide().addText(`B slide ${i}`, { x: 1, y: 1, w: 8, h: 1, fontSize: 32 });
  writeFileSync(join(fixtures, 'B.pptx'), Buffer.from(await deck.write({ outputType: 'arraybuffer' })));

  const rhwp = await import('@rhwp/core');
  globalThis.measureTextWidth ??= (font, text) => text.length * 8;
  await rhwp.default({ module_or_path: readFileSync(require.resolve('@rhwp/core/rhwp_bg.wasm')) });
  // 한글: 쪽 수가 다른 두 문서 (A 5쪽, B 2쪽)
  const makeHwp = (label, pages) => {
    const hwp = rhwp.HwpDocument.createEmpty();
    hwp.createBlankDocument();
    hwp.insertText(0, 0, 0, `${label} hwp`);
    for (let i = 1; i < pages; i++) hwp.insertPageBreak(0, hwp.getParagraphCount(0) - 1, 0);
    writeFileSync(join(fixtures, `${label}.hwp`), Buffer.from(hwp.exportHwp()));
    hwp.free?.();
  };
  makeHwp('A', 5);
  makeHwp('B', 2);
}

// ---------- 개발 서버 (시험 파일은 /__fixtures/ 로 내줌) ----------
async function startServer() {
  const { createServer } = await import('vite');
  const server = await createServer({
    root,
    logLevel: 'error',
    server: { port: 0, strictPort: false },
    plugins: [{
      name: 'fixtures',
      configureServer(s) {
        s.middlewares.use('/__fixtures/', (req, res) => {
          const f = join(fixtures, decodeURIComponent(req.url.split('?')[0]).replace(/^\//, ''));
          if (!f.startsWith(fixtures) || !existsSync(f)) { res.statusCode = 404; return res.end(); }
          res.end(readFileSync(f));
        });
      },
    }],
  });
  await server.listen();
  return server;
}

// ---------- 헤드리스 크롬 ----------
function findBrowser() {
  const c = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return c.find((p) => p && existsSync(p));
}

async function startBrowser() {
  const exe = findBrowser();
  if (!exe) throw new Error('크롬/엣지를 찾지 못했습니다 (CHROME_PATH 로 지정 가능)');
  const prof = join(work, 'profile');
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--window-size=1000,900', 'about:blank'], { stdio: 'ignore' });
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

// 페이지 안에서 쓸 도구: 파일 열기(파일 고르기와 같은 경로) · 화면 상태 읽기
const HARNESS = `
// 파일은 미리 받아 둠 (받는 시간 차이로 여는 순서가 뒤바뀌지 않게, __open 은 바로 실행)
window.__files = {};
window.__load = async (names) => { for (const f of names) __files[f] = await (await fetch('/__fixtures/' + f)).blob(); };
window.__open = (f) => {
  const dt = new DataTransfer(); dt.items.add(new File([__files[f]], f));
  const inp = document.getElementById('fileInput');
  Object.defineProperty(inp, 'files', { value: dt.files, configurable: true });
  inp.dispatchEvent(new Event('change'));
};
window.__wait = (ms) => new Promise((r) => setTimeout(r, ms));
window.__settle = async () => { for (let i = 0; i < 150; i++) { await __wait(100); if (document.getElementById('busy').hidden) { await __wait(800); if (document.getElementById('busy').hidden) return; } } };
window.__snap = () => {
  const st = document.querySelectorAll('#stage');
  const s = st[0];
  return {
    stages: st.length,
    title: document.getElementById('docTitle').textContent,
    home: !document.getElementById('home').hidden,
    kids: [...s.children].map((c) => c.className + ':' + c.querySelectorAll('.pdf-page,.pv-slide,section.docx').length).join(','),
    tb: document.getElementById('toolbar').children.length,
    actions: [...document.getElementById('topActions').children].map((b) => b.textContent.trim()).join('|'),
    busy: !document.getElementById('busy').hidden,
  };
};
// 끌어다 놓기 (드래그 앤 드롭 경로)
window.__drop = (f) => {
  const dt = new DataTransfer(); dt.items.add(new File([__files[f]], f));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true }));
};
// '편집' 단추 누르기 (편집 화면 준비는 기다리는 시간이 김)
window.__edit = () => [...document.getElementById('topActions').children].find((b) => b.textContent.includes('편집')).click();
window.confirm = () => true;
// 처리 안 된 오류 모으기 (닫은 문서가 뒤에서 오류를 내지 않는지)
window.__errs = [];
window.addEventListener('error', (e) => { if (!/ResizeObserver loop/.test(e.message)) __errs.push(String(e.message)); });
window.addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason?.message || e.reason)));
window.__home = async () => { if (!document.getElementById('workspace').hidden) { document.getElementById('btnBack').click(); await __wait(150); } };
`;

// ---------- 시험 ----------
const PAIRS = [['A.hwp', 'B.hwp'], ['B.hwp', 'A.hwp'], ['A.pdf', 'B.pdf'], ['A.pdf', 'B.docx'], ['A.pdf', 'B.pptx'], ['A.hwp', 'B.pdf'], ['A.hwp', 'B.docx'], ['B.docx', 'B.pdf'], ['B.pptx', 'A.hwp']];
const DELAYS = [0, 30, 100, 300];

let server;
let browser;
let failed = 0;
try {
  await makeFixtures();
  server = await startServer();
  const url = server.resolvedUrls.local[0];
  browser = await startBrowser();
  await browser.send('Page.enable');
  // 새로 불러온 페이지 (앱을 막 켠 상태: 한글 엔진 등이 아직 안 올라옴)
  const freshPage = async () => {
    await browser.send('Page.navigate', { url });
    for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 200)); if (await browser.evaluate("!window.__files && !!document.getElementById('fileInput') && document.readyState === 'complete'")) break; }
    await new Promise((r) => setTimeout(r, 300));
    await browser.evaluate(HARNESS);
    await browser.evaluate(`__load(${JSON.stringify([...new Set(PAIRS.flat())])})`);
  };

  // 앱을 막 켠 직후 한글 A·B가 함께 도착 (폰에서 앱이 꺼졌다 다시 켜질 때와 같은 상황). 매번 새 페이지에서
  const cold = [];
  for (const d of [0, 30, 100]) {
    for (const [a, b] of [['A.hwp', 'B.hwp'], ['B.hwp', 'A.hwp']]) {
      await freshPage();
      cold.push([`앱을 켜자마자 ${d}ms 뒤 ${a} → ${b}`, b, await browser.evaluate(`(async () => { __open('${a}'); if (${d}) await __wait(${d}); __open('${b}'); await __settle(); await __wait(1500); return __snap(); })()`)]);
    }
  }
  await freshPage();

  // 기준: B만 따로 열었을 때의 화면
  const alone = {};
  for (const f of new Set(PAIRS.map((p) => p[1]))) {
    await browser.evaluate(`(async () => { await __home(); await __open('${f}'); await __settle(); })()`);
    alone[f] = await browser.evaluate('__snap()');
  }

  const check = (label, got, want) => {
    const bad = [];
    if (got.stages !== 1) bad.push(`판이 ${got.stages}개`);
    if (got.title !== want.title) bad.push(`제목 ${got.title}`);
    if (got.kids !== want.kids) bad.push(`화면 내용 ${got.kids} (기대 ${want.kids})`);
    if (got.tb !== want.tb) bad.push(`도구 단추 ${got.tb}개 (기대 ${want.tb})`);
    if (got.actions !== want.actions) bad.push(`상단 단추 ${got.actions} (기대 ${want.actions})`);
    if (got.busy) bad.push("'여는 중' 표시가 남음");
    if (bad.length) { failed++; console.log(`✗ ${label}: ${bad.join(', ')}`); } else console.log(`✓ ${label}`);
  };

  for (const [label, b, got] of cold) check(label, got, alone[b]);

  for (const d of DELAYS) {
    for (const [a, b] of PAIRS) {
      const got = await browser.evaluate(`(async () => { await __home(); __open('${a}'); if (${d}) await __wait(${d}); __open('${b}'); await __settle(); await __wait(1500); return __snap(); })()`);
      check(`${d}ms 뒤 ${a} → ${b}`, got, alone[b]);
    }
  }

  // A를 여는 도중 뒤로가기(홈) → 홈 화면에 A의 단추가 붙거나 '여는 중'이 남으면 안 됨
  for (const a of ['A.pdf', 'A.hwp', 'B.docx', 'B.pptx']) {
    const got = await browser.evaluate(`(async () => { await __home(); __open('${a}'); await __wait(60); document.getElementById('btnBack').click(); await __wait(4000); return __snap(); })()`);
    const bad = [];
    if (!got.home) bad.push('홈이 아님');
    if (got.actions) bad.push(`상단 단추 ${got.actions}`);
    if (got.kids) bad.push(`판에 ${got.kids}`);
    if (got.busy) bad.push("'여는 중' 표시가 남음");
    if (bad.length) { failed++; console.log(`✗ ${a} 여는 도중 홈으로: ${bad.join(', ')}`); } else console.log(`✓ ${a} 여는 도중 홈으로`);
  }

  // 편집 화면을 준비하는 도중 B를 열면 B만 남아야 함 (편집 단추 → openEditor 경로)
  for (const a of ['B.pptx', 'A.hwp', 'B.docx']) {
    const got = await browser.evaluate(`(async () => { await __home(); __open('${a}'); await __settle(); __edit(); await __wait(20); __open('B.pdf'); await __settle(); await __wait(2500); return __snap(); })()`);
    check(`${a} 편집 준비 도중 → B.pdf`, got, alone['B.pdf']);
  }

  // 끌어다 놓기와 파일 고르기가 겹칠 때: 나중에 한 요청만 남음
  for (const d of [0, 30]) {
    let got = await browser.evaluate(`(async () => { await __home(); __drop('A.pdf'); if (${d}) await __wait(${d}); __open('B.docx'); await __settle(); await __wait(1500); return __snap(); })()`);
    check(`${d}ms 뒤 끌어다 놓은 A.pdf → 고른 B.docx`, got, alone['B.docx']);
    got = await browser.evaluate(`(async () => { await __home(); __open('A.pdf'); if (${d}) await __wait(${d}); __drop('B.pptx'); await __settle(); await __wait(1500); return __snap(); })()`);
    check(`${d}ms 뒤 고른 A.pdf → 끌어다 놓은 B.pptx`, got, alone['B.pptx']);
  }

  // 다 본 문서를 닫은 뒤에도 뒤에서 오류가 나지 않아야 함
  const errs = await browser.evaluate('__errs');
  if (errs.length) { failed++; console.log(`✗ 처리 안 된 오류 ${errs.length}건: ${[...new Set(errs)].slice(0, 5).join(' / ')}`); } else console.log('✓ 처리 안 된 오류 없음');
} catch (e) {
  failed++;
  console.error(e);
} finally {
  browser?.close();
  await server?.close();
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 크롬이 늦게 놓으면 임시 폴더가 남을 수 있음 */ }
}
console.log(failed ? `\n실패 ${failed}건` : '\n모두 통과');
process.exit(failed ? 1 : 0);
