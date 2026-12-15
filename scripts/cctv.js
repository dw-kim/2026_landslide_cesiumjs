/* =========================================================================
 * CCTV 영상 서버 실행기
 *
 *   yarn cctv            → MediaMTX(RTSP→WebRTC) + 가상 카메라 송출
 *
 *   카메라 목록: cctv/cameras.json
 *     source: "virtual"         → ffmpeg가 위성영상으로 만든 가상 카메라 영상을
 *                                  rtsp://127.0.0.1:8554/<id> 로 송출 (실제 RTSP 카메라와 똑같이 동작)
 *     source: "rtsp://..."      → MediaMTX가 실제 카메라에서 직접 받아옴 (보는 사람이 있을 때만 연결)
 *
 *   브라우저는 WebRTC(WHEP)로 http://<서버>:8889/<id>/whep 에서 영상을 받습니다.
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TOOLS = path.join(ROOT, 'tools');
const WORK = path.join(TOOLS, 'cctv');
const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';

const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'cctv', 'cameras.json'), 'utf8'));
const SRV = { rtspPort: 8554, webrtcPort: 8889, apiPort: 9997, ...(CFG.server || {}) };
const CAMS = CFG.cameras || [];
const isVirtual = (c) => !c.source || c.source === 'virtual';

/* ---------------- 실행 파일 찾기 ---------------- */
function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
    else if (e.name === name) return p;
  }
  return null;
}
function tool(name) {
  const local = findFile(path.join(TOOLS, name), name + EXE);
  if (local) return local;
  const r = spawnSync(WIN ? 'where' : 'which', [name], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}
const MEDIAMTX = tool('mediamtx');
const FFMPEG = tool('ffmpeg');
if (!MEDIAMTX) { console.error('\n[!] MediaMTX가 없습니다. 먼저 "yarn cctv:setup" 을 실행하세요.\n'); process.exit(1); }
if (!FFMPEG && CAMS.some(isVirtual)) { console.error('\n[!] ffmpeg가 없습니다 (가상 카메라용). 먼저 "yarn cctv:setup" 을 실행하세요.\n'); process.exit(1); }
fs.mkdirSync(WORK, { recursive: true });

/* ---------------- 가상 카메라 배경 영상 ----------------
 * 카메라 시야 앞쪽 지점을 중심으로 위성영상을 1024×1024로 이어 붙여 tools/cctv/<id>.jpg 로 저장.
 *  1) 인터넷 연결 시 Esri 위성영상(약 1 m 해상도)  2) offline-data의 Sentinel-2(10 m)  3) ffmpeg 시험 패턴 */
let jpeg = null;
try { jpeg = require('jpeg-js'); } catch { /* devDependency 미설치 → 시험 패턴 */ }

const MOSAIC = 1024;
function viewCenter(c) {
  const d = (c.range || 450) * 0.55, h = (c.heading || 0) * Math.PI / 180;
  return [c.lon + (d * Math.sin(h)) / (111320 * Math.cos(c.lat * Math.PI / 180)), c.lat + (d * Math.cos(h)) / 110940];
}
// tileAt(x, y) → {data,width,height} | null.  px,py = 중심점의 전역 픽셀 좌표
async function mosaic(tileAt, px, py) {
  const out = Buffer.alloc(MOSAIC * MOSAIC * 4, 0);
  const x0 = Math.floor(px - MOSAIC / 2), y0 = Math.floor(py - MOSAIC / 2);
  const jobs = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + MOSAIC - 1) / 256); ty++)
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + MOSAIC - 1) / 256); tx++) jobs.push([tx, ty]);
  const tiles = await Promise.all(jobs.map(([tx, ty]) => tileAt(tx, ty).catch(() => null)));
  if (tiles.filter(Boolean).length < jobs.length * 0.7) return null;
  jobs.forEach(([tx, ty], i) => {
    const t = tiles[i]; if (!t) return;
    for (let y = 0; y < 256; y++) {
      const oy = ty * 256 + y - y0; if (oy < 0 || oy >= MOSAIC) continue;
      for (let x = 0; x < 256; x++) {
        const ox = tx * 256 + x - x0; if (ox < 0 || ox >= MOSAIC) continue;
        t.data.copy(out, (oy * MOSAIC + ox) * 4, (y * 256 + x) * 4, (y * 256 + x) * 4 + 4);
      }
    }
  });
  return jpeg.encode({ data: out, width: MOSAIC, height: MOSAIC }, 88).data;
}
async function fetchJpeg(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return jpeg.decode(Buffer.from(await r.arrayBuffer()), { useTArray: false, formatAsRGBA: true });
  } finally { clearTimeout(t); }
}
function esriImage(c) {   // Web Mercator z17 ≈ 1 m/px (위도 33°)
  const [lon, lat] = viewCenter(c), z = 17, n = 2 ** z * 256;
  const px = ((lon + 180) / 360) * n;
  const s = Math.sin(lat * Math.PI / 180);
  const py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return mosaic((x, y) => fetchJpeg(`https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`), px, py);
}
function localImage(c) {  // offline-data 지오데틱 TMS (원점 남서쪽, y 위로 증가)
  const dir = path.join(ROOT, 'offline-data', 'imagery');
  const levels = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => /^\d+$/.test(d)).map(Number) : [];
  if (!levels.length) return null;
  const z = Math.max(...levels), deg = 180 / 2 ** z, rows = 2 ** z;
  const [lon, lat] = viewCenter(c);
  const px = ((lon + 180) / deg) * 256, py = ((90 - lat) / deg) * 256;   // 북쪽 기준 픽셀
  return mosaic(async (x, y) => {
    const f = path.join(dir, String(z), String(x), `${rows - 1 - y}.jpg`);
    return fs.existsSync(f) ? jpeg.decode(fs.readFileSync(f), { formatAsRGBA: true }) : null;
  }, px, py);
}
async function prepareImage(c) {
  const file = path.join(WORK, c.id + '.jpg');
  const meta = path.join(WORK, c.id + '.json');
  const key = JSON.stringify([c.lon, c.lat, c.heading, c.range]);
  if (fs.existsSync(file) && fs.existsSync(meta)) {
    const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
    if (m.key === key && (m.src === 'esri' || process.argv.includes('--offline'))) return { file, src: m.src };
  }
  if (!jpeg) return null;
  let buf = null, src = null;
  if (!process.argv.includes('--offline')) { buf = await esriImage(c).catch(() => null); src = 'esri'; }
  if (!buf) { buf = await localImage(c); src = 'sentinel'; }
  if (!buf) return fs.existsSync(file) ? { file, src: 'cache' } : null;
  fs.writeFileSync(file, buf);
  fs.writeFileSync(meta, JSON.stringify({ key, src }));
  return { file, src };
}

/* ---------------- 가상 카메라 송출 (ffmpeg) ----------------
 * 위성영상을 카메라 방위로 돌리고(시야 방향이 화면 위쪽), 원근 변환으로 비스듬히 내려다보는 화면을 만든 뒤
 * 바람에 흔들리는 듯한 미세한 움직임 · 센서 노이즈를 더해 H.264로 RTSP 송출 */
function ffmpegArgs(c, img) {
  const url = `rtsp://127.0.0.1:${SRV.rtspPort}/${c.id}`;
  const enc = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p',
    '-r', '15', '-g', '30', '-b:v', '1500k', '-maxrate', '1800k', '-bufsize', '1800k', '-f', 'rtsp', '-rtsp_transport', 'tcp', url];
  if (!img) {
    return ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=15', ...enc];
  }
  const sway = (k, f) => `${k}*W*sin(in/${f})`;
  const persp = [
    `x0=W*0.20+${sway(0.012, 70)}`, 'y0=H*0.20', `x1=W*0.80+${sway(0.012, 70)}`, 'y1=H*0.20',
    `x2=W*0.44+${sway(0.004, 70)}`, 'y2=H*0.74', `x3=W*0.56+${sway(0.004, 70)}`, 'y3=H*0.74',
  ].join(':');
  const vf = [
    `rotate=${(-(c.heading || 0) * Math.PI / 180).toFixed(4)}:fillcolor=black`,
    `perspective=${persp}:interpolation=linear:eval=frame`,
    'scale=960:540',
    'eq=saturation=0.85:contrast=1.06:brightness=0.04',
    'noise=alls=6:allf=t',
  ].join(',');
  return ['-hide_banner', '-loglevel', 'error', '-re', '-loop', '1', '-framerate', '15', '-i', img, '-vf', vf, ...enc];
}

/* ---------------- MediaMTX 설정 ---------------- */
function mediamtxYml() {
  const paths = CAMS.map((c) => isVirtual(c)
    ? `  ${c.id}: {}`
    : `  ${c.id}:\n    source: ${JSON.stringify(c.source)}\n    sourceOnDemand: true\n    rtspTransport: ${c.rtspTransport || 'automatic'}`).join('\n');
  return `# yarn cctv 가 cctv/cameras.json 으로 자동 생성 — 직접 고치지 마세요
logLevel: warn
api: true
apiAddress: 127.0.0.1:${SRV.apiPort}
metrics: false
pprof: false
playback: false
rtsp: true
rtspTransports: [udp, tcp]
rtspAddress: :${SRV.rtspPort}
rtpAddress: :8000
rtcpAddress: :8001
rtmp: false
hls: false
srt: false
moq: false
webrtc: true
webrtcAddress: :${SRV.webrtcPort}
webrtcAllowOrigins: ["*"]
webrtcLocalUDPAddress: :8189
authInternalUsers:
  # 영상 송출(publish)·관리 API는 이 PC에서만
  - user: any
    pass:
    ips: ["127.0.0.1", "::1"]
    permissions:
      - action: publish
      - action: api
  # 시청(read)은 관제 네트워크 어디서나
  - user: any
    pass:
    ips: []
    permissions:
      - action: read
paths:
${paths}
`;
}

/* ---------------- 프로세스 관리 ---------------- */
const children = new Set();
let stopping = false;
function run(name, cmd, args, { restart = false, quiet = false } = {}) {
  let backoff = 2000;
  const start = () => {
    if (stopping) return;
    const t0 = Date.now();
    const p = spawn(cmd, args, { cwd: WORK, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });   // cwd: MediaMTX가 만드는 인증서 등이 tools/cctv/ 에 생기도록
    children.add(p);
    const out = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => { if (!quiet || /error|fail/i.test(l)) console.log(`  [${name}] ${l}`); });
    p.stdout.on('data', out); p.stderr.on('data', out);
    p.on('exit', (code) => {
      children.delete(p);
      if (stopping) return;
      if (!restart) { console.error(`\n[!] ${name} 종료 (코드 ${code})`); shutdown(1); return; }
      backoff = Date.now() - t0 > 20000 ? 2000 : Math.min(backoff * 2, 30000);
      console.log(`  [${name}] 송출 중단 → ${backoff / 1000}초 뒤 재시작`);
      setTimeout(start, backoff);
    });
  };
  start();
}
function shutdown(code = 0) {
  stopping = true;
  for (const p of children) { try { p.kill(); } catch { /* 이미 종료 */ } }
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => { console.log('\n  CCTV 영상 서버 종료'); shutdown(0); });
process.on('SIGTERM', () => shutdown(0));

async function waitApi(ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(`http://127.0.0.1:${SRV.apiPort}/v3/paths/list`); if (r.ok) return true; } catch { /* 아직 시작 전 */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

(async () => {
  console.log('\n  CCTV 영상 서버 (MediaMTX · RTSP → WebRTC)\n');
  const yml = path.join(WORK, 'mediamtx.yml');
  fs.writeFileSync(yml, mediamtxYml());
  run('mediamtx', MEDIAMTX, [yml]);
  if (!(await waitApi())) {
    console.error(`\n[!] MediaMTX가 시작되지 않았습니다. 포트 ${SRV.rtspPort}, ${SRV.webrtcPort}, 8189, ${SRV.apiPort} 가 다른 프로그램에서 쓰이고 있는지 확인하세요.\n`);
    return shutdown(1);
  }
  console.log(`  ✔ MediaMTX ${path.relative(ROOT, MEDIAMTX)}`);

  for (const c of CAMS) {
    if (!isVirtual(c)) {
      console.log(`  ● ${c.id.padEnd(16)} 실제 카메라 (요청 시 연결)`);
      continue;
    }
    const img = await prepareImage(c);
    const label = { esri: 'Esri 위성영상', sentinel: 'Sentinel-2 위성영상', cache: '저장된 영상' }[img && img.src] || '시험 패턴';
    console.log(`  ● ${c.id.padEnd(16)} 가상 카메라 (${label}) → rtsp://127.0.0.1:${SRV.rtspPort}/${c.id}`);
    run(c.id, FFMPEG, ffmpegArgs(c, img && img.file), { restart: true, quiet: true });
  }
  console.log(`\n  브라우저 시청: http://<이 PC 주소>:${SRV.webrtcPort}/<카메라ID>  (WebRTC)`);
  console.log(`  VLC 등에서 확인: rtsp://<이 PC 주소>:${SRV.rtspPort}/<카메라ID>`);
  console.log('  종료: Ctrl+C\n');
})();
