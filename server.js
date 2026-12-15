/* =========================================================================
 * 개발·운영 겸용 정적 서버 (의존성 없음)
 *
 *   yarn dev     → 개발 모드: 파일 저장 시 브라우저 자동 새로고침
 *   yarn start   → 운영 모드
 *
 *   포트: 기본 5173  (변경: PORT=8000 yarn dev  또는  yarn dev --port 8000)
 *
 *   /cesium/*        → node_modules/cesium/Build/Cesium (CDN 불필요, 오프라인 동작)
 *   /offline-data/*  → 자체 보유 영상·지형 타일 (인터넷 없는 환경용)
 *   /api/cctv        → CCTV 목록 + 영상 상태 (cctv/cameras.json, RTSP 주소·계정은 내보내지 않음)
 * ========================================================================= */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const DEV = args.includes('--dev');
const PORT = Number(argVal('--port') || process.env.PORT || 5173);
const HOST = argVal('--host') || process.env.HOST || '0.0.0.0';

const ROOT = __dirname;
const CESIUM_DIR = path.join(ROOT, 'node_modules', 'cesium', 'Build', 'Cesium');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json', '.terrain': 'application/vnd.quantized-mesh', '.ktx2': 'image/ktx2',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(path.join(CESIUM_DIR, 'Cesium.js'))) {
  console.error('\n[!] node_modules/cesium 이 없습니다. 먼저 "yarn install" 을 실행하세요.\n');
  process.exit(1);
}

/* ---------------- 개발 모드: 자동 새로고침 ---------------- */
const clients = new Set();
const RELOAD_SNIPPET = `<script>(function(){var es=new EventSource('/__reload');es.onmessage=function(){location.reload()};})();</script>`;
if (DEV) {
  let timer = null;
  const notify = (file) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      console.log(`  ↻ 변경 감지: ${file} → 브라우저 새로고침`);
      for (const res of clients) res.write('data: reload\n\n');
    }, 120);
  };
  for (const target of ['index.html', 'css', 'js']) {
    const p = path.join(ROOT, target);
    if (!fs.existsSync(p)) continue;
    fs.watch(p, { recursive: fs.statSync(p).isDirectory() }, (_e, f) => notify(path.join(target, f || '')));
  }
}

/* ---------------- 요청 처리 ---------------- */
function resolvePath(urlPath) {
  if (urlPath.startsWith('/cesium/')) return safeJoin(CESIUM_DIR, urlPath.slice('/cesium/'.length));
  return safeJoin(ROOT, urlPath === '/' ? 'index.html' : urlPath.slice(1));
}
function safeJoin(base, rel) {
  const p = path.normalize(path.join(base, rel));
  return p.startsWith(base) ? p : null;
}
const BLOCKED = /^(node_modules|scripts|tools|cctv|\.git)([\\/]|$)|^server\.js$|^package\.json$|^yarn\.lock$/i;  // i: Windows는 대소문자 구분 없음 (/CCTV/… 우회 방지)

/* ---------------- CCTV 목록 ----------------
 * 브라우저에는 위치·방향 정보만 주고 RTSP 주소(계정 포함)는 숨김.
 * 영상 상태는 이 PC에서 도는 MediaMTX 관리 API(127.0.0.1)에 물어봄 → 'live' | 'idle' | 'down' */
const CCTV_FILE = path.join(ROOT, 'cctv', 'cameras.json');
async function cctvList() {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(CCTV_FILE, 'utf8')); } catch { return { server: 'none', cameras: [] }; }
  const srv = { webrtcPort: 8889, apiPort: 9997, ...(cfg.server || {}) };
  let paths = null;
  try {
    const r = await fetch(`http://127.0.0.1:${srv.apiPort}/v3/paths/list`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) paths = Object.fromEntries((await r.json()).items.map((p) => [p.name, p]));
  } catch { /* 영상 서버 꺼짐 */ }
  return {
    server: paths ? 'up' : 'down',
    webrtcPort: srv.webrtcPort,
    cameras: (cfg.cameras || []).map((c) => {
      const virtual = !c.source || c.source === 'virtual';
      const p = paths && paths[c.id];
      return {
        id: c.id, name: c.name, site: c.site || null, lon: c.lon, lat: c.lat,
        heading: c.heading || 0, fov: c.fov || 60, range: c.range || 400, virtual,
        status: !paths ? 'down' : p && p.ready ? 'live' : virtual ? 'down' : 'idle',
        readers: p ? (p.readers || []).length : 0,
      };
    }),
  };
}

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split('?')[0]); } catch { res.writeHead(400); return res.end(); }

  if (DEV && urlPath === '/__reload') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (urlPath === '/api/cctv') {
    cctvList().then((j) => { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-cache' }); res.end(JSON.stringify(j)); });
    return;
  }

  const file = resolvePath(urlPath);
  if (!file) { res.writeHead(403); return res.end(); }
  // 정규화된 실제 경로로 검사 (/js/../cctv/… 같은 우회 방지)
  if (!file.startsWith(CESIUM_DIR) && BLOCKED.test(path.relative(ROOT, file))) { res.writeHead(404); return res.end('Not found'); }

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': type };
    // Cesium 라이브러리·타일은 캐시, 앱 소스는 항상 최신
    headers['Cache-Control'] = urlPath.startsWith('/cesium/') || urlPath.startsWith('/offline-data/') ? 'public, max-age=86400' : 'no-cache';

    if (DEV && type.startsWith('text/html')) {
      return fs.readFile(file, 'utf8', (e, html) => {
        if (e) { res.writeHead(500); return res.end(); }
        res.writeHead(200, headers);
        res.end(html.replace('</body>', `${RELOAD_SNIPPET}\n</body>`));
      });
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n[!] 포트 ${PORT} 이(가) 이미 사용 중입니다. 다른 포트로 실행하세요:  yarn dev --port 5174\n`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  const hasLocalImg = fs.existsSync(path.join(ROOT, 'offline-data', 'imagery', 'tilemapresource.xml'));
  const hasLocalTer = fs.existsSync(path.join(ROOT, 'offline-data', 'terrain', 'layer.json'));
  console.log(`\n  한라산 산사태·낙석 감시 예보 시스템  ${DEV ? '(개발 모드 · 자동 새로고침)' : '(운영 모드)'}\n`);
  console.log(`  ➜ Local:   http://localhost:${PORT}/`);
  lan.forEach((ip) => console.log(`  ➜ Network: http://${ip}:${PORT}/`));
  console.log(`\n  Cesium:    로컬 (node_modules/cesium ${require('./node_modules/cesium/package.json').version})`);
  console.log(`  로컬 영상: ${hasLocalImg ? '있음 (offline-data/imagery)' : '없음 → 인터넷 연결 시 Esri, 미연결 시 기본 지도'}`);
  console.log(`  로컬 지형: ${hasLocalTer ? '있음 (offline-data/terrain)' : '없음 → 인터넷 연결 시 Esri, 미연결 시 평면 지형'}\n`);
});
