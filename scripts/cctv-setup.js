/* =========================================================================
 * CCTV 영상 변환 도구 설치 (인터넷 필요, 최초 1회)
 *
 *   yarn cctv:setup
 *
 *   tools/mediamtx/   ← MediaMTX  (RTSP → WebRTC 변환 서버)
 *   tools/ffmpeg/     ← ffmpeg    (가상 카메라 영상 송출)
 *
 * 이미 PATH에 mediamtx / ffmpeg 가 있으면 그것을 씁니다.
 * 폐쇄망 PC에는 tools/ 폴더째 복사하면 됩니다.
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const ROOT = path.join(__dirname, '..');
const TOOLS = path.join(ROOT, 'tools');
const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';
const force = process.argv.includes('--force');

const ARCH = { x64: 'amd64', arm64: 'arm64' }[process.arch] || process.arch;
const OS_NAME = { win32: 'windows', linux: 'linux', darwin: 'darwin' }[process.platform];

function onPath(cmd) {
  const r = spawnSync(WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}
function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; }
    else if (e.name === name) return p;
  }
  return null;
}
async function download(url, dest) {
  process.stdout.write(`  받는 중: ${url}\n`);
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'cctv-setup' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0, last = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => {
    got += c.length;
    const now = Date.now();
    if (now - last > 400) { last = now; process.stdout.write(`\r  ${(got / 1048576).toFixed(1)}${total ? ' / ' + (total / 1048576).toFixed(1) : ''} MB   `); }
  });
  await pipeline(body, fs.createWriteStream(dest));
  process.stdout.write(`\r  ${(got / 1048576).toFixed(1)} MB 완료            \n`);
}
function extract(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  // Windows 10 이상 내장 tar(bsdtar)는 zip도 풉니다. Git Bash의 GNU tar는 zip을 못 풀어 경로를 고정합니다.
  const tar = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tar, ['-xf', archive, '-C', dir], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('압축 해제 실패: ' + archive);
}

async function setupMediaMTX() {
  const dir = path.join(TOOLS, 'mediamtx');
  const local = findFile(dir, 'mediamtx' + EXE);
  if (local && !force) return console.log(`✔ MediaMTX 설치됨: ${path.relative(ROOT, local)}`);
  const sys = onPath('mediamtx');
  if (sys && !force) return console.log(`✔ MediaMTX (PATH): ${sys}`);

  console.log('▶ MediaMTX 설치');
  const rel = await (await fetch('https://api.github.com/repos/bluenviron/mediamtx/releases/latest', { headers: { 'User-Agent': 'cctv-setup' } })).json();
  const want = `_${OS_NAME}_${ARCH}.${WIN ? 'zip' : 'tar.gz'}`;
  const asset = (rel.assets || []).find((a) => a.name.endsWith(want));
  if (!asset) throw new Error(`MediaMTX ${rel.tag_name}에 ${OS_NAME}/${ARCH}용 파일이 없습니다. https://github.com/bluenviron/mediamtx/releases 에서 직접 받아 tools/mediamtx/ 에 넣으세요.`);
  const tmp = path.join(os.tmpdir(), asset.name);
  await download(asset.browser_download_url, tmp);
  fs.rmSync(dir, { recursive: true, force: true });
  extract(tmp, dir);
  fs.rmSync(tmp, { force: true });
  console.log(`✔ MediaMTX ${rel.tag_name} → tools/mediamtx/`);
}

async function setupFfmpeg() {
  const dir = path.join(TOOLS, 'ffmpeg');
  const local = findFile(dir, 'ffmpeg' + EXE);
  if (local && !force) return console.log(`✔ ffmpeg 설치됨: ${path.relative(ROOT, local)}`);
  const sys = onPath('ffmpeg');
  if (sys && !force) return console.log(`✔ ffmpeg (PATH): ${sys}`);

  console.log('▶ ffmpeg 설치 (약 100 MB)');
  let url;
  if (WIN) url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
  else if (process.platform === 'linux') url = `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux${process.arch === 'arm64' ? 'arm64' : '64'}-gpl.tar.xz`;
  else throw new Error('macOS는 "brew install ffmpeg" 로 설치하세요.');
  const tmp = path.join(os.tmpdir(), path.basename(url));
  await download(url, tmp);
  fs.rmSync(dir, { recursive: true, force: true });
  extract(tmp, dir);
  fs.rmSync(tmp, { force: true });
  console.log('✔ ffmpeg → tools/ffmpeg/');
}

(async () => {
  console.log('\n  CCTV 영상 변환 도구 설치\n');
  try {
    await setupMediaMTX();
    await setupFfmpeg();
    console.log('\n  완료. 이제 "yarn cctv" 로 영상 서버와 가상 카메라를 켜세요.\n');
  } catch (e) {
    console.error('\n[!] ' + e.message + '\n');
    process.exit(1);
  }
})();
