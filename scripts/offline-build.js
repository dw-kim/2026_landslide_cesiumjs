#!/usr/bin/env node
/* 오프라인 지도 타일 만들기 (인터넷 되는 PC에서 한 번 실행 → offline-data/ 를 폐쇄망으로 복사)
 *
 *   yarn offline:auto                         공개 데이터 자동 받기 + 변환 (Copernicus DEM 30m + Sentinel-2 10m)
 *   yarn offline:build --dem dem.tif --image ortho.tif [옵션]   내려받은 원본 파일 변환
 *
 * 결과
 *   offline-data/terrain/  Cesium heightmap-1.0 지형 타일 (layer.json)
 *   offline-data/imagery/  TMS 영상 타일 (tilemapresource.xml)
 *
 * GDAL·Python·Docker 없이 Node.js만으로 동작합니다 (geotiff, proj4, jpeg-js 사용).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let proj4, jpeg;
try { proj4 = require('proj4'); jpeg = require('jpeg-js'); }
catch (e) { fail('변환용 라이브러리가 없습니다. 먼저 "yarn install" 을 실행하세요.'); }

const ROOT = path.join(__dirname, '..');
const DEFAULT_BBOX = [126.10, 33.10, 127.00, 33.62];   // 제주도 전체 (서, 남, 동, 북)
const STAC_URL = 'https://earth-search.aws.element84.com/v1/search';
const FILL = [4, 18, 43];                                // 영상 빈 곳 채움색 (지구본 바탕색 #04122b)
const TILE = 256;                                        // 영상 타일 크기(px)
const HM = 65;                                           // 지형 타일 격자 (65×65)

const USAGE = `
오프라인 지도 타일 만들기

  yarn offline:auto
      공개 데이터를 자동으로 받아 변환합니다 (인터넷 필요).
      · 지형: Copernicus DEM GLO-30 (30m)
      · 영상: Sentinel-2 L2A 트루컬러 (10m, 구름 적은 날짜 자동 선택)

  yarn offline:build --dem <GeoTIFF> --image <GeoTIFF> [옵션]
      직접 받은 원본(예: 국토지리정보원 DEM·정사영상)을 변환합니다.
      --dem, --image 는 여러 번 쓸 수 있습니다 (앞에 쓴 파일이 우선).
      파일 대신 http(s) 주소(COG)도 됩니다.

옵션
  --bbox 서,남,동,북      변환 범위 (경위도, 기본 ${DEFAULT_BBOX.join(',')} = 제주도)
  --terrain-max N         지형 최대 레벨 (기본: DEM 해상도에 맞춰 자동, 30m → 13)
  --image-max N           영상 최대 레벨 (기본: 영상 해상도에 맞춰 자동, 10m → 13, 최대 17)
  --format jpg|png        영상 타일 형식 (기본 jpg, png는 용량 약 4배)
  --quality N             JPG 품질 1–100 (기본 85)
  --gamma N               영상 밝기 보정 (1 = 원본, 클수록 밝게 · 기본: 자동 Sentinel-2 1.8, 직접 넣은 영상 1)
  --epsg N                좌표계 정보가 없는 파일의 EPSG 코드 (예: 5186, 5179, 32652)
  --proj "<proj4 문자열>"  EPSG 대신 proj4 정의 직접 지정
  --only terrain|imagery  한쪽만 만들기
  --s2-max-cloud N        (자동) Sentinel-2 장면 구름 비율 상한 % (기본 5)
  --s2-date YYYY-MM-DD    (자동) 특정 촬영일 영상만 사용
  --out 폴더              출력 폴더 (기본 offline-data)

좌표계 정보는 GeoTIFF 내부 태그나 같은 이름의 월드 파일(.tfw/.tifw/.wld)에서 읽습니다.
월드 파일만 있는 경우 --epsg 로 좌표계를 알려 주세요.
`;

/* ---------------- 공통 유틸 ---------------- */
function fail(msg) { console.error(`\n✘ ${msg}\n`); process.exit(1); }
const log = (...a) => console.log(...a);
const progress = (msg) => { if (process.stdout.isTTY) process.stdout.write(`\r${msg}\x1b[K`); };
const doneLine = (msg) => { if (process.stdout.isTTY) process.stdout.write('\r\x1b[K'); log(msg); };
const fmtMB = (b) => `${(b / 1048576).toFixed(1)} MB`;
async function retry(fn, what, tries = 4) {
  for (let k = 1; ; k++) {
    try { return await fn(); }
    catch (e) {
      if (k >= tries) throw e;
      log(`    ${what} 실패 (${e.cause?.code || e.message}) → ${k * 3}초 뒤 다시 시도 ${k}/${tries - 1}`);
      await new Promise((r) => setTimeout(r, k * 3000));
    }
  }
}
const intersects = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

function parseArgs(argv) {
  const o = { dem: [], image: [], format: 'jpg', quality: 85, out: 'offline-data', s2MaxCloud: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) fail(`${a} 뒤에 값이 필요합니다.`); return x; };
    switch (a) {
      case '--auto': o.auto = true; break;
      case '--dem': o.dem.push(v()); break;
      case '--image': o.image.push(v()); break;
      case '--bbox': o.bbox = v().split(',').map(Number); break;
      case '--terrain-max': o.terrainMax = parseInt(v(), 10); break;
      case '--image-max': o.imageMax = parseInt(v(), 10); break;
      case '--format': o.format = v().toLowerCase(); o.formatSet = true; break;
      case '--quality': o.quality = parseInt(v(), 10); break;
      case '--gamma': o.gamma = Number(v()); break;
      case '--epsg': o.epsg = parseInt(v(), 10); break;
      case '--proj': o.proj = v(); break;
      case '--only': o.only = v(); break;
      case '--s2-max-cloud': o.s2MaxCloud = Number(v()); break;
      case '--s2-date': o.s2Date = v(); break;
      case '--out': o.out = v(); break;
      case '-h': case '--help': o.help = true; break;
      default: fail(`알 수 없는 옵션: ${a}\n${USAGE}`);
    }
  }
  if (o.bbox && (o.bbox.length !== 4 || o.bbox.some((n) => !Number.isFinite(n)) || o.bbox[0] >= o.bbox[2] || o.bbox[1] >= o.bbox[3]))
    fail('--bbox 는 "서,남,동,북" 경위도 4개 숫자여야 합니다. 예: 126.1,33.1,127.0,33.62');
  if (!['jpg', 'png'].includes(o.format)) fail('--format 은 jpg 또는 png 입니다.');
  if (o.only && !['terrain', 'imagery'].includes(o.only)) fail('--only 는 terrain 또는 imagery 입니다.');
  return o;
}

/* ---------------- 좌표계 ---------------- */
const KOREA_TM = {
  5179: '+proj=tmerc +lat_0=38 +lon_0=127.5 +k=0.9996 +x_0=1000000 +y_0=2000000 +ellps=GRS80 +units=m +no_defs', // UTM-K
  5181: '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=500000 +ellps=GRS80 +units=m +no_defs',
  5185: '+proj=tmerc +lat_0=38 +lon_0=125 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5186: '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',    // 중부원점
  5187: '+proj=tmerc +lat_0=38 +lon_0=129 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
  5188: '+proj=tmerc +lat_0=38 +lon_0=131 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs',
};
function crsDef(code) {
  if ([4326, 4737, 4166, 4019, 4258, 4269].includes(code)) return 'WGS84';        // 경위도 (GRS80/WGS84 계열)
  if (code === 3857 || code === 900913) return 'EPSG:3857';
  if (KOREA_TM[code]) return KOREA_TM[code];
  if (code >= 32601 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code >= 32701 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  return null;
}

/* ---------------- GeoTIFF 원본 열기 ---------------- */
let GT;
async function geotiff() { return GT || (GT = await import('geotiff')); }
const isUrl = (s) => /^https?:\/\//i.test(s);
const fdValue = (img, key) => (img.fileDirectory.getValue ? img.fileDirectory.getValue(key) : img.fileDirectory[key]);

function readWorldFile(file) {
  const base = file.replace(/\.[^.\\/]+$/, '');
  for (const ext of ['.tfw', '.tifw', '.tiffw', '.wld', '.TFW', '.WLD']) {
    if (fs.existsSync(base + ext)) {
      const n = fs.readFileSync(base + ext, 'utf8').trim().split(/\s+/).map(Number);
      if (n.length >= 6 && n.every(Number.isFinite)) return n;      // A D B E C F
    }
  }
  return null;
}

async function openSource(src, opt, label) {
  const { fromFile, fromUrl } = await geotiff();
  let tiff;
  try { tiff = await retry(() => (isUrl(src) ? fromUrl(src) : fromFile(path.resolve(src))), '열기', isUrl(src) ? 4 : 1); }
  catch (e) { fail(`${label} 파일을 열 수 없습니다: ${src}\n  (${e.message})\n  GeoTIFF(.tif) 형식만 지원합니다.`); }
  const img0 = await tiff.getImage(0);
  const W = img0.getWidth(), H = img0.getHeight();

  // 경계 (원본 좌표계 단위)
  let bbox;
  try { bbox = img0.getBoundingBox(); } catch (e) { bbox = null; }
  if (!bbox && !isUrl(src)) {
    const wf = readWorldFile(src);
    if (wf) {
      const [A, , , E, Cx, Fy] = wf;                                   // 월드 파일: 첫 화소 중심 좌표
      const x0 = Cx - A / 2, y1 = Fy - E / 2;
      bbox = [x0, y1 + E * H, x0 + A * W, y1];
    }
  }
  if (!bbox) fail(`${label} 파일에 위치 정보가 없습니다: ${src}\n  GeoTIFF 태그나 같은 이름의 .tfw 월드 파일이 필요합니다.`);

  // 좌표계
  const keys = (() => { try { return img0.getGeoKeys() || {}; } catch (e) { return {}; } })();
  let code = opt.epsg;
  if (!code && keys.ProjectedCSTypeGeoKey && keys.ProjectedCSTypeGeoKey !== 32767) code = keys.ProjectedCSTypeGeoKey;
  if (!code && keys.GeographicTypeGeoKey && keys.GeographicTypeGeoKey !== 32767) code = keys.GeographicTypeGeoKey;
  const def = opt.proj || (code ? crsDef(code) : null);
  if (!def) {
    fail(`${label} 파일의 좌표계를 알 수 없습니다${code ? ` (EPSG:${code})` : ''}: ${src}\n` +
      '  --epsg 5186 처럼 EPSG 코드를 지정하거나 --proj 로 proj4 정의를 넣어 주세요.\n' +
      `  기본 지원: 4326, 3857, 5179, 5181, 5185~5188, UTM(326xx/327xx)`);
  }
  const geographic = def === 'WGS84';
  const tr = geographic ? null : proj4('WGS84', def);
  const fwd = geographic ? (lon, lat) => [lon, lat] : (lon, lat) => tr.forward([lon, lat]);
  const inv = geographic ? (x, y) => [x, y] : (x, y) => tr.inverse([x, y]);

  // 축소본(overview) 목록
  const images = [img0];
  const count = await tiff.getImageCount();
  for (let i = 1; i < count; i++) {
    const im = await tiff.getImage(i);
    const nst = fdValue(im, 'NewSubfileType') || 0;
    if ((nst & 1) && !(nst & 4) && im.getSamplesPerPixel() === img0.getSamplesPerPixel() && im.getWidth() < W) images.push(im);
  }

  // 경위도 범위 (가장자리 촘촘히 역변환)
  const ll = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k <= 32; k++) {
    const t = k / 32;
    for (const [x, y] of [[bbox[0] + t * (bbox[2] - bbox[0]), bbox[1]], [bbox[0] + t * (bbox[2] - bbox[0]), bbox[3]],
      [bbox[0], bbox[1] + t * (bbox[3] - bbox[1])], [bbox[2], bbox[1] + t * (bbox[3] - bbox[1])]]) {
      const [lon, lat] = inv(x, y);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      ll[0] = Math.min(ll[0], lon); ll[1] = Math.min(ll[1], lat); ll[2] = Math.max(ll[2], lon); ll[3] = Math.max(ll[3], lat);
    }
  }

  return {
    src, label, images, bbox, W, H, fwd, geographic, llBox: ll,
    crs: code ? `EPSG:${code}` : 'proj4 지정',
    nativeRes: (bbox[2] - bbox[0]) / W,
    nodata: img0.getGDALNoData(),
    spp: img0.getSamplesPerPixel(),
    hasAlpha: [].concat(fdValue(img0, 'ExtraSamples') || []).some((v) => v === 1 || v === 2),
    bits: img0.getBitsPerSample(),
  };
}

/* 원본에서 bbox 영역을 targetDeg(경위도 화소 크기)에 맞는 해상도로 읽기 */
async function readWindow(S, bbox, targetDeg, maxPx, samples) {
  const [w, s, e, n] = bbox;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let k = 0; k <= 24; k++) {
    const t = k / 24;
    for (const [lon, lat] of [[w + t * (e - w), s], [w + t * (e - w), n], [w, s + t * (n - s)], [e, s + t * (n - s)]]) {
      const [x, y] = S.fwd(lon, lat);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  }
  const [bx0, by0, bx1, by1] = S.bbox;
  minX = Math.max(minX, bx0); minY = Math.max(minY, by0); maxX = Math.min(maxX, bx1); maxY = Math.min(maxY, by1);
  if (minX >= maxX || minY >= maxY) return null;

  // 필요한 해상도보다 너무 세밀하지 않은 축소본 선택
  const midLat = (s + n) / 2;
  const targetRes = S.geographic ? targetDeg : targetDeg * 111320 * Math.cos(midLat * Math.PI / 180);
  const byRes = S.images.map((im) => ({ im, res: (bx1 - bx0) / im.getWidth() })).sort((a, b) => b.res - a.res);
  const pick = byRes.find((c) => c.res <= targetRes * 1.001) || byRes[byRes.length - 1];
  const img = pick.im, IW = img.getWidth(), IH = img.getHeight();
  const rx = (bx1 - bx0) / IW, ry = (by1 - by0) / IH;
  const c0 = Math.max(0, Math.floor((minX - bx0) / rx) - 2), c1 = Math.min(IW, Math.ceil((maxX - bx0) / rx) + 2);
  const r0 = Math.max(0, Math.floor((by1 - maxY) / ry) - 2), r1 = Math.min(IH, Math.ceil((by1 - minY) / ry) + 2);
  let ow = c1 - c0, oh = r1 - r0;
  if (ow * oh > maxPx) {
    const f = Math.sqrt(maxPx / (ow * oh));
    ow = Math.max(1, Math.floor(ow * f)); oh = Math.max(1, Math.floor(oh * f));
    log(`  ! 범위가 커서 ${ow}×${oh} 화소로 줄여 읽습니다 (--bbox 를 좁히면 더 선명해집니다)`);
  }
  const ras = await retry(() => img.readRasters({
    window: [c0, r0, c1, r1], width: ow, height: oh, samples, interleave: false,
    resampleMethod: ow === c1 - c0 ? 'nearest' : 'bilinear',
  }), '원본 읽기');
  return {
    x0: bx0 + c0 * rx, y0: by1 - r0 * ry, rx: ((c1 - c0) * rx) / ow, ry: ((r1 - r0) * ry) / oh,
    w: ow, h: oh, bands: Array.from(ras), res: pick.res,
  };
}

/* ---------------- 지형 (heightmap-1.0) ---------------- */
async function loadDem(srcs, opt, bbox) {
  const list = [];
  for (const src of srcs) {
    log(`  · DEM 읽는 중: ${src}`);
    const S = await openSource(src, opt, 'DEM');
    if (!intersects(S.llBox, bbox)) { log('    범위 밖이라 건너뜀'); continue; }
    const g = await readWindow(S, bbox, 0, 60e6, [0]);           // 지형은 원본 해상도 그대로
    if (!g) { log('    범위 밖이라 건너뜀'); continue; }
    const band = Float32Array.from(g.bands[0]);
    const nd = S.nodata;
    for (let i = 0; i < band.length; i++) {
      const v = band[i];
      if (!Number.isFinite(v) || (nd !== null && nd !== undefined && v === nd) || v < -500 || v > 9000) band[i] = NaN;
    }
    const resM = S.geographic ? g.res * 111320 : g.res;
    log(`    ${S.crs} · ${g.w}×${g.h} 화소 · 약 ${resM.toFixed(1)} m 간격`);
    list.push({ ...S, g: { ...g, band }, resM });
  }
  if (!list.length) fail('DEM이 변환 범위(--bbox)와 겹치지 않습니다.');
  return list;
}

function demHeight(dems, lon, lat) {
  for (const D of dems) {
    const b = D.llBox;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
    const [X, Y] = D.fwd(lon, lat);
    const g = D.g;
    const fx = (X - g.x0) / g.rx - 0.5, fy = (g.y0 - Y) / g.ry - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > g.w - 0.5 || fy > g.h - 0.5) continue;
    const ix = Math.max(0, Math.min(g.w - 2, Math.floor(fx))), iy = Math.max(0, Math.min(g.h - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - ix)), ty = Math.max(0, Math.min(1, fy - iy));
    const a = g.band[iy * g.w + ix], bb = g.band[iy * g.w + ix + 1];
    const c = g.band[(iy + 1) * g.w + ix], d = g.band[(iy + 1) * g.w + ix + 1];
    if (Number.isNaN(a) || Number.isNaN(bb) || Number.isNaN(c) || Number.isNaN(d)) {
      const v = g.band[Math.round(fy) * g.w + Math.round(fx)];
      if (!Number.isNaN(v) && v !== undefined) return v;
      continue;
    }
    return (a * (1 - tx) + bb * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
  return 0;                                                       // 자료 없음 = 해수면
}

function tileRange(z, bbox) {
  const s = 180 / 2 ** z;
  const nx = 2 ** (z + 1), ny = 2 ** z;
  const x0 = Math.max(0, Math.floor((bbox[0] + 180) / s)), x1 = Math.min(nx - 1, Math.ceil((bbox[2] + 180) / s) - 1);
  const y0 = Math.max(0, Math.floor((bbox[1] + 90) / s)), y1 = Math.min(ny - 1, Math.ceil((bbox[3] + 90) / s) - 1);
  return { x0, x1, y0, y1, s };                                   // y: TMS (남쪽부터)
}

async function buildTerrain(dems, bbox, maxZ, outDir, attribution) {
  const dir = path.join(outDir, 'terrain');
  fs.rmSync(dir, { recursive: true, force: true });
  const available = [];
  let count = 0, bytes = 0;
  const t0 = Date.now();
  const total = Array.from({ length: maxZ + 1 }, (_, z) => {
    if (z === 0) return 2;
    const r = tileRange(z, bbox); return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
  }).reduce((a, b) => a + b, 0);

  for (let z = 0; z <= maxZ; z++) {
    const r = z === 0 ? { x0: 0, x1: 1, y0: 0, y1: 0, s: 180 } : tileRange(z, bbox);
    available.push([{ startX: r.x0, startY: r.y0, endX: r.x1, endY: r.y1 }]);
    const childR = z < maxZ ? tileRange(z + 1, bbox) : null;
    for (let x = r.x0; x <= r.x1; x++) {
      fs.mkdirSync(path.join(dir, String(z), String(x)), { recursive: true });
      for (let y = r.y0; y <= r.y1; y++) {
        const west = -180 + x * r.s, north = -90 + (y + 1) * r.s;
        const buf = Buffer.alloc(HM * HM * 2 + 2);
        for (let j = 0; j < HM; j++) {                              // 0행 = 북쪽
          const lat = north - (j / (HM - 1)) * r.s;
          for (let i = 0; i < HM; i++) {
            const h = demHeight(dems, west + (i / (HM - 1)) * r.s, lat);
            buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round((h + 1000) * 5))), (j * HM + i) * 2);
          }
        }
        let mask = 0;                                               // 1 남서 · 2 남동 · 4 북서 · 8 북동
        if (childR) {
          [[0, 0, 1], [1, 0, 2], [0, 1, 4], [1, 1, 8]].forEach(([dx, dy, bit]) => {
            const cx = 2 * x + dx, cy = 2 * y + dy;
            if (cx >= childR.x0 && cx <= childR.x1 && cy >= childR.y0 && cy <= childR.y1) mask |= bit;
          });
        }
        buf[HM * HM * 2] = mask;
        buf[HM * HM * 2 + 1] = 0;                                   // 물 마스크: 전부 육지 취급
        fs.writeFileSync(path.join(dir, String(z), String(x), `${y}.terrain`), buf);
        count++; bytes += buf.length;
        if (count % 50 === 0) progress(`  지형 타일 ${count}/${total} (레벨 ${z})`);
      }
    }
  }
  fs.writeFileSync(path.join(dir, 'layer.json'), JSON.stringify({
    tilejson: '2.1.0', name: 'hallasan-local-terrain', version: '1.0.0', format: 'heightmap-1.0',
    scheme: 'tms', tiles: ['{z}/{x}/{y}.terrain?v={version}'], projection: 'EPSG:4326',
    bounds: [-180, -90, 180, 90], minzoom: 0, maxzoom: maxZ, attribution, available,
  }, null, 1));
  doneLine(`  ✔ 지형 타일 ${count}개 · ${fmtMB(bytes)} · 레벨 0–${maxZ} · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
}

/* ---------------- 영상 (TMS) ---------------- */
function percentileStretch(band, valid) {
  const sample = [];
  const step = Math.max(1, Math.floor(band.length / 200000));
  for (let i = 0; i < band.length; i += step) if (valid[i]) sample.push(band[i]);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.02)] ?? 0, hi = sample[Math.floor(sample.length * 0.98)] ?? 1;
  return (v) => Math.max(0, Math.min(255, ((v - lo) / (hi - lo || 1)) * 255));
}

async function loadImage(S, bbox, targetDeg, gamma = 1) {
  const samples = S.spp >= 3 ? (S.spp >= 4 && S.hasAlpha ? [0, 1, 2, 3] : [0, 1, 2]) : [0];
  const g = await readWindow(S, bbox, targetDeg, 220e6, samples);
  if (!g) return null;
  const n = g.w * g.h;
  const valid = new Uint8Array(n).fill(1);
  const nd = S.nodata;
  const B = g.bands;
  for (let i = 0; i < n; i++) {
    if (samples.length === 4 && B[3][i] === 0) { valid[i] = 0; continue; }
    if (nd !== null && nd !== undefined) { if (B[0][i] === nd && (samples.length === 1 || (B[1][i] === nd && B[2][i] === nd))) valid[i] = 0; }
    else if (samples.length >= 3 && B[0][i] === 0 && B[1][i] === 0 && B[2][i] === 0) valid[i] = 0;
  }
  const eight = [].concat(S.bits ?? 8).every((b) => b === 8) && B[0] instanceof Uint8Array;
  const rgb = [0, 1, 2].map((k) => {
    const src = B[Math.min(k, samples.length === 1 ? 0 : k)];
    if (eight) return src;
    const f = percentileStretch(src, valid);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = f(src[i]);
    return out;
  });
  let ok = 0; for (let i = 0; i < n; i++) ok += valid[i];
  if (!ok) return null;
  if (gamma && gamma !== 1) {                                       // 어두운 위성영상 밝기 보정
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, 1 / gamma));
    for (let k = 0; k < 3; k++) { const src = rgb[k], out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = lut[src[i]]; rgb[k] = out; }
  }
  return { ...S, g: { ...g, rgb, valid } };
}

/* 확인용 격자에서 영상이 덮는 비율 */
function coverage(imgs, bbox) {
  let hit = 0, tot = 0;
  for (let j = 0; j < 120; j++) for (let i = 0; i < 200; i++) {
    const lon = bbox[0] + ((i + 0.5) / 200) * (bbox[2] - bbox[0]), lat = bbox[1] + ((j + 0.5) / 120) * (bbox[3] - bbox[1]);
    tot++;
    for (const I of imgs) {
      const [X, Y] = I.fwd(lon, lat), g = I.g;
      const px = Math.round((X - g.x0) / g.rx - 0.5), py = Math.round((g.y0 - Y) / g.ry - 0.5);
      if (px >= 0 && py >= 0 && px < g.w && py < g.h && g.valid[py * g.w + px]) { hit++; break; }
    }
  }
  return hit / tot;
}

function renderLeaf(imgs, bbox, z, x, y) {
  const s = 180 / 2 ** z, west = -180 + x * s, north = -90 + (y + 1) * s;
  const out = new Uint8Array(TILE * TILE * 4);
  const tb = [west, north - s, west + s, north];
  const GN = 17, step = TILE / (GN - 1);
  // 타일 안 화소가 bbox 안인지 (열·행 범위)
  const pxIn = (lon) => lon >= bbox[0] && lon <= bbox[2], pyIn = (lat) => lat >= bbox[1] && lat <= bbox[3];
  const colOk = new Uint8Array(TILE), rowOk = new Uint8Array(TILE);
  for (let k = 0; k < TILE; k++) { colOk[k] = pxIn(west + ((k + 0.5) / TILE) * s); rowOk[k] = pyIn(north - ((k + 0.5) / TILE) * s); }
  let filled = 0;
  for (const I of imgs) {
    if (!intersects(I.llBox, tb)) continue;
    const g = I.g;
    const G = new Float64Array(GN * GN * 2);                       // 성긴 격자에서만 좌표 변환 후 보간
    for (let gy = 0; gy < GN; gy++) for (let gx = 0; gx < GN; gx++) {
      const [X, Y] = I.fwd(west + (gx / (GN - 1)) * s, north - (gy / (GN - 1)) * s);
      G[(gy * GN + gx) * 2] = (X - g.x0) / g.rx - 0.5;
      G[(gy * GN + gx) * 2 + 1] = (g.y0 - Y) / g.ry - 0.5;
    }
    const [R, Gc, Bc] = g.rgb, V = g.valid, w = g.w, h = g.h;
    for (let py = 0; py < TILE; py++) {
      if (!rowOk[py]) continue;
      const gyf = (py + 0.5) / step, gy0 = Math.min(GN - 2, Math.floor(gyf)), ty = gyf - gy0;
      for (let px = 0; px < TILE; px++) {
        const o = (py * TILE + px) * 4;
        if (!colOk[px] || out[o + 3]) continue;
        const gxf = (px + 0.5) / step, gx0 = Math.min(GN - 2, Math.floor(gxf)), tx = gxf - gx0;
        const i00 = (gy0 * GN + gx0) * 2, i01 = i00 + 2, i10 = i00 + GN * 2, i11 = i10 + 2;
        const fx = (G[i00] * (1 - tx) + G[i01] * tx) * (1 - ty) + (G[i10] * (1 - tx) + G[i11] * tx) * ty;
        const fy = (G[i00 + 1] * (1 - tx) + G[i01 + 1] * tx) * (1 - ty) + (G[i10 + 1] * (1 - tx) + G[i11 + 1] * tx) * ty;
        if (fx < -0.5 || fy < -0.5 || fx > w - 0.5 || fy > h - 0.5) continue;
        const ix = Math.max(0, Math.min(w - 2, Math.floor(fx))), iy = Math.max(0, Math.min(h - 2, Math.floor(fy)));
        const a = iy * w + ix, b = a + 1, c = a + w, d = c + 1;
        if (V[a] && V[b] && V[c] && V[d]) {
          const ux = Math.max(0, Math.min(1, fx - ix)), uy = Math.max(0, Math.min(1, fy - iy));
          const w00 = (1 - ux) * (1 - uy), w01 = ux * (1 - uy), w10 = (1 - ux) * uy, w11 = ux * uy;
          out[o] = R[a] * w00 + R[b] * w01 + R[c] * w10 + R[d] * w11;
          out[o + 1] = Gc[a] * w00 + Gc[b] * w01 + Gc[c] * w10 + Gc[d] * w11;
          out[o + 2] = Bc[a] * w00 + Bc[b] * w01 + Bc[c] * w10 + Bc[d] * w11;
          out[o + 3] = 255; filled++;
        } else {
          const nI = Math.round(fy) * w + Math.round(fx);
          if (V[nI]) { out[o] = R[nI]; out[o + 1] = Gc[nI]; out[o + 2] = Bc[nI]; out[o + 3] = 255; filled++; }
        }
      }
    }
  }
  return out;
}

function downsample(children) {                                     // children[dy][dx], dy=1 북쪽
  const out = new Uint8Array(TILE * TILE * 4);
  const half = TILE / 2;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const c = children[dy][dx];
    if (!c) continue;
    const ox = dx * half, oy = (1 - dy) * half;
    for (let j = 0; j < half; j++) for (let i = 0; i < half; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let v = 0; v < 2; v++) for (let u = 0; u < 2; u++) {
        const k = ((2 * j + v) * TILE + 2 * i + u) * 4, al = c[k + 3];
        r += c[k] * al; g += c[k + 1] * al; b += c[k + 2] * al; a += al;
      }
      if (!a) continue;
      const o = ((oy + j) * TILE + ox + i) * 4;
      out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a / 4;
    }
  }
  return out;
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(TILE, 0); ihdr.writeUInt32BE(TILE, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((TILE * 4 + 1) * TILE);
  for (let y = 0; y < TILE; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * TILE * 4, TILE * 4).copy(raw, y * (TILE * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function encodeJpg(rgba, quality) {
  const d = Buffer.from(rgba);
  for (let i = 0; i < d.length; i += 4) {                           // 빈 곳은 바탕색과 합성
    const a = d[i + 3] / 255;
    if (a < 1) { d[i] = d[i] * a + FILL[0] * (1 - a); d[i + 1] = d[i + 1] * a + FILL[1] * (1 - a); d[i + 2] = d[i + 2] * a + FILL[2] * (1 - a); }
    d[i + 3] = 255;
  }
  return jpeg.encode({ data: d, width: TILE, height: TILE }, quality).data;
}

async function buildImagery(imgs, bbox, minZ, maxZ, opt, outDir) {
  const dir = path.join(outDir, 'imagery');
  fs.rmSync(dir, { recursive: true, force: true });
  const ext = opt.format;
  let count = 0, bytes = 0, total = 0;
  for (let z = minZ; z <= maxZ; z++) { const r = tileRange(z, bbox); total += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1); }
  const t0 = Date.now();

  const write = (z, x, y, rgba) => {
    const d = path.join(dir, String(z), String(x));
    fs.mkdirSync(d, { recursive: true });
    const data = ext === 'png' ? encodePng(rgba) : encodeJpg(rgba, opt.quality);
    fs.writeFileSync(path.join(d, `${y}.${ext}`), data);
    count++; bytes += data.length;
    if (count % 20 === 0) {
      const el = (Date.now() - t0) / 1000;
      progress(`  영상 타일 ${count}/${total} · ${fmtMB(bytes)} · 남은 시간 약 ${Math.max(0, Math.round((el / count) * (total - count)))}초`);
    }
  };
  const ranges = {};
  for (let z = minZ; z <= maxZ; z++) ranges[z] = tileRange(z, bbox);
  const inRange = (z, x, y) => { const r = ranges[z]; return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1; };

  // 최대 레벨은 원본에서, 그 위 레벨은 자식 4장을 합쳐 만듦 (깊이 우선 → 메모리 적게 사용)
  function render(z, x, y) {
    if (!inRange(z, x, y)) return null;
    let rgba;
    if (z === maxZ) rgba = renderLeaf(imgs, bbox, z, x, y);
    else {
      const ch = [[null, null], [null, null]];
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) ch[dy][dx] = render(z + 1, 2 * x + dx, 2 * y + dy);
      rgba = downsample(ch);
    }
    write(z, x, y, rgba);
    return rgba;
  }
  const r0 = ranges[minZ];
  for (let x = r0.x0; x <= r0.x1; x++) for (let y = r0.y0; y <= r0.y1; y++) render(minZ, x, y);

  const sets = [];
  for (let z = minZ; z <= maxZ; z++) sets.push(`    <TileSet href="${z}" units-per-pixel="${(180 / 2 ** z / TILE).toExponential(10)}" order="${z}"/>`);
  fs.writeFileSync(path.join(dir, 'tilemapresource.xml'), `<?xml version="1.0" encoding="utf-8"?>
<TileMap version="1.0.0" tilemapservice="http://tms.osgeo.org/1.0.0">
  <Title>hallasan-local-imagery</Title>
  <Abstract>${imgs.map((i) => i.attribution).filter((v, k, a) => v && a.indexOf(v) === k).join(' / ')}</Abstract>
  <SRS>EPSG:4326</SRS>
  <BoundingBox minx="${bbox[0]}" miny="${bbox[1]}" maxx="${bbox[2]}" maxy="${bbox[3]}"/>
  <Origin x="-180" y="-90"/>
  <TileFormat width="${TILE}" height="${TILE}" mime-type="image/${ext === 'png' ? 'png' : 'jpeg'}" extension="${ext}"/>
  <TileSets profile="geodetic">
${sets.join('\n')}
  </TileSets>
</TileMap>
`);
  doneLine(`  ✔ 영상 타일 ${count}개 · ${fmtMB(bytes)} · 레벨 ${minZ}–${maxZ} · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
}

/* ---------------- 공개 데이터 자동 선택 ---------------- */
async function exists(url) {
  try { const r = await fetch(url, { method: 'HEAD' }); return r.ok; } catch (e) { return false; }
}
async function copernicusDem(bbox) {
  const urls = [];
  for (let lat = Math.floor(bbox[1]); lat < bbox[3]; lat++) for (let lon = Math.floor(bbox[0]); lon < bbox[2]; lon++) {
    const name = `Copernicus_DSM_COG_10_${lat >= 0 ? 'N' : 'S'}${String(Math.abs(lat)).padStart(2, '0')}_00_${lon >= 0 ? 'E' : 'W'}${String(Math.abs(lon)).padStart(3, '0')}_00_DEM`;
    const url = `https://copernicus-dem-30m.s3.amazonaws.com/${name}/${name}.tif`;
    if (await exists(url)) urls.push(url);                          // 바다만 있는 칸은 파일이 없음
  }
  if (!urls.length) fail('Copernicus DEM을 찾지 못했습니다. 인터넷 연결을 확인하세요.');
  return urls;
}

async function sentinelCandidates(bbox, opt) {
  const body = {
    collections: ['sentinel-2-l2a'], bbox, limit: 200,
    query: { 'eo:cloud_cover': { lt: opt.s2MaxCloud } },
    sortby: [{ field: 'properties.eo:cloud_cover', direction: 'asc' }],
    fields: { include: ['geometry', 'properties.eo:cloud_cover', 'properties.grid:code', 'properties.s2:nodata_pixel_percentage', 'properties.datetime', 'assets.visual.href'], exclude: ['links'] },
  };
  if (opt.s2Date) body.datetime = `${opt.s2Date}T00:00:00Z/${opt.s2Date}T23:59:59Z`;
  let j;
  try {
    const r = await fetch(STAC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    j = await r.json();
  } catch (e) { fail(`Sentinel-2 목록 검색 실패 (${e.message}). 인터넷 연결을 확인하세요.`); }
  const items = (j.features || []).filter((f) => f.assets?.visual?.href).map((f) => ({
    url: f.assets.visual.href, tile: f.properties['grid:code'], date: f.properties.datetime.slice(0, 10),
    cloud: f.properties['eo:cloud_cover'], nodata: f.properties['s2:nodata_pixel_percentage'] ?? 0,
    mask: footprintMask(f.geometry, bbox),
  })).filter((it) => it.mask.count > 0);
  if (!items.length) fail(`조건에 맞는 Sentinel-2 영상이 없습니다. --s2-max-cloud 를 높이거나 --s2-date 를 바꿔 보세요.`);

  // 실제 촬영 범위(footprint)로 미리 계산해 필요한 장면만 내려받음
  //  1) 같은 날 촬영본끼리 이어 붙이면 색이 자연스러움 → 하루 촬영분이 가장 넓게 덮는 날짜를 먼저
  //  2) 남은 빈 곳은 구름 적은 순으로 가장 많이 메우는 장면을 차례로 추가
  const union = (list) => { const m = new Uint8Array(GRID_N); for (const it of list) for (let i = 0; i < GRID_N; i++) m[i] |= it.mask.bits[i]; return m; };
  const countOf = (m) => m.reduce((a, b) => a + b, 0);
  const byDate = {};
  for (const it of items) (byDate[it.date] ||= []).push(it);
  const days = Object.entries(byDate).map(([date, list]) => ({ date, list, cov: countOf(union(list)), cloud: Math.max(...list.map((t) => t.cloud)) }))
    .sort((a, b) => b.cov - a.cov || a.cloud - b.cloud || b.date.localeCompare(a.date));
  const picked = [];
  const covered = new Uint8Array(GRID_N);
  const add = (it) => { picked.push(it); for (let i = 0; i < GRID_N; i++) covered[i] |= it.mask.bits[i]; };
  const gain = (it) => { let g = 0; for (let i = 0; i < GRID_N; i++) if (it.mask.bits[i] && !covered[i]) g++; return g; };
  for (const it of days[0].list.slice().sort((a, b) => b.mask.count - a.mask.count)) if (gain(it) > GRID_N * 0.002) add(it);
  while (picked.length < 8) {
    let best = null, bg = 0;
    for (const it of items) {
      if (picked.includes(it)) continue;
      const g = gain(it);
      if (g > bg || (g === bg && best && it.cloud < best.cloud)) { best = it; bg = g; }
    }
    if (!best || bg < GRID_N * 0.002) break;
    add(best);
  }
  log(`  · 촬영 범위 기준 예상 덮음: ${((countOf(covered) / GRID_N) * 100).toFixed(1)}% (${picked.length}장)`);
  return picked;
}

/* bbox 위 확인용 격자 중 촬영 범위(GeoJSON 다각형) 안에 드는 점 */
const GRID_X = 200, GRID_Y = 120, GRID_N = GRID_X * GRID_Y;
function footprintMask(geom, bbox) {
  const bits = new Uint8Array(GRID_N);
  const polys = !geom ? [] : geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  const inside = (lon, lat) => polys.some((rings) => {
    let c = false;                                                  // 짝홀 규칙 (구멍 포함)
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  });
  let count = 0;
  for (let j = 0; j < GRID_Y; j++) for (let i = 0; i < GRID_X; i++) {
    const lon = bbox[0] + ((i + 0.5) / GRID_X) * (bbox[2] - bbox[0]), lat = bbox[1] + ((j + 0.5) / GRID_Y) * (bbox[3] - bbox[1]);
    if (inside(lon, lat)) { bits[j * GRID_X + i] = 1; count++; }
  }
  return { bits, count };
}

/* ---------------- 실행 ---------------- */
async function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.help || (!opt.auto && !opt.dem.length && !opt.image.length)) { log(USAGE); return; }
  const bbox = opt.bbox || DEFAULT_BBOX;
  const outDir = path.resolve(ROOT, opt.out);
  const doTerrain = opt.only !== 'imagery', doImagery = opt.only !== 'terrain';
  const t0 = Date.now();
  log(`\n오프라인 지도 타일 만들기 · 범위 ${bbox.join(', ')} → ${path.relative(ROOT, outDir) || outDir}\n`);
  fs.mkdirSync(outDir, { recursive: true });
  // 출처는 각 폴더 안에 기록 (한쪽만 다시 만들어도 다른 쪽 기록이 지워지지 않도록)
  const writeSources = (sub, lines) => fs.writeFileSync(path.join(outDir, sub, 'SOURCES.txt'),
    `출처 (생성 ${new Date().toISOString().slice(0, 10)} · 범위 ${bbox.join(', ')})\n\n${lines.filter(Boolean).join('\n')}\n`);

  // 지형
  if (doTerrain) {
    let demSrc = opt.dem, attribution = '';
    if (!demSrc.length) {
      if (!opt.auto) log('  – 지형: --dem 이 없어 건너뜀');
      else {
        log('■ 지형: Copernicus DEM GLO-30 찾는 중…');
        demSrc = await copernicusDem(bbox);
        attribution = 'DEM: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA';
      }
    } else log('■ 지형');
    if (demSrc.length) {
      const dems = await loadDem(demSrc, opt, bbox);
      const resM = Math.min(...dems.map((d) => d.resM));
      // 지형 격자(64칸) 간격이 DEM 화소 간격과 비슷해지는 레벨
      const auto = Math.round(Math.log2(180 / ((resM / 111320) * (HM - 1))));
      const maxZ = Math.max(1, Math.min(16, opt.terrainMax || auto));
      log(`  · 레벨 0–${maxZ} 생성 (가장 세밀한 격자 약 ${((180 / 2 ** maxZ / (HM - 1)) * 111320).toFixed(0)} m)`);
      // DEM이 범위를 다 덮지 않으면 빈 곳은 해수면(0m)이 되어 절벽처럼 보임 → 경고
      let hit = 0;
      for (let j = 0; j < 60; j++) for (let i = 0; i < 100; i++) {
        const lon = bbox[0] + ((i + 0.5) / 100) * (bbox[2] - bbox[0]), lat = bbox[1] + ((j + 0.5) / 60) * (bbox[3] - bbox[1]);
        if (dems.some((D) => { const [X, Y] = D.fwd(lon, lat), g = D.g; const px = Math.floor((X - g.x0) / g.rx), py = Math.floor((g.y0 - Y) / g.ry); return px >= 0 && py >= 0 && px < g.w && py < g.h && !Number.isNaN(g.band[py * g.w + px]); })) hit++;
      }
      if (hit < 6000 * 0.98) log(`  ! DEM이 범위의 ${((hit / 6000) * 100).toFixed(1)}%만 덮습니다. 나머지는 해수면 높이(0m)로 처리됩니다 (바다라면 문제없음, 육지라면 경계가 절벽처럼 보임).\n    DEM이 있는 곳으로 --bbox 를 좁히거나 범위를 다 덮는 DEM을 함께 넣어 주세요.`);
      await buildTerrain(dems, bbox, maxZ, outDir, attribution);
      writeSources('terrain', [...demSrc, attribution && `\n${attribution}`]);
    }
  }

  // 영상
  if (doImagery) {
    let cands = opt.image.map((url) => ({ url }));
    let attribution = '';
    if (!cands.length) {
      if (!opt.auto) log('  – 영상: --image 가 없어 건너뜀');
      else {
        log('\n■ 영상: Sentinel-2 구름 적은 장면 찾는 중…');
        cands = await sentinelCandidates(bbox, opt);
        attribution = 'Contains modified Copernicus Sentinel data';
      }
    } else log('\n■ 영상');
    if (cands.length) {
      // 우선 해상도 파악 (첫 파일)
      const first = await openSource(cands[0].url, opt, '영상');
      const resDeg = first.geographic ? first.nativeRes : first.nativeRes / 111320;
      const autoMax = Math.ceil(Math.log2(180 / (TILE * resDeg)) - 0.1);
      const maxZ = Math.max(1, Math.min(17, opt.imageMax || autoMax));
      const span = Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]);
      const minZ = Math.max(0, Math.min(maxZ, Math.floor(Math.log2(180 / span))));
      const targetDeg = 180 / 2 ** maxZ / TILE;
      const est = (() => { const r = tileRange(maxZ, bbox); return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1); })();
      log(`  · 레벨 ${minZ}–${maxZ} (가장 세밀한 화소 약 ${(targetDeg * 111320).toFixed(1)} m, 최대 레벨 타일 약 ${est}장)`);
      if (est > 40000) log('  ! 타일이 매우 많습니다. --image-max 를 낮추거나 --bbox 를 좁히는 것을 권장합니다.');

      const imgs = [];
      let cov = 0;
      const limit = opt.image.length ? cands.length : 8;           // 자동 모드는 최대 8장까지 이어 붙임
      for (let k = 0; k < cands.length && imgs.length < limit && cov < 0.999; k++) {
        const c = cands[k];
        let S;
        try { S = k === 0 ? first : await openSource(c.url, opt, '영상'); } catch (e) { log(`  ! 열기 실패로 건너뜀: ${c.url}`); continue; }
        if (!intersects(S.llBox, bbox)) { log(`  · 범위 밖이라 건너뜀: ${c.url}`); continue; }
        log(`  · 읽는 중${c.date ? ` (${c.date} · ${c.tile} · 구름 ${c.cloud.toFixed(2)}%)` : ''}: ${c.url}`);
        let I;
        try { I = await loadImage(S, bbox, targetDeg, opt.gamma ?? (opt.image.length ? 1 : 1.8)); }
        catch (e) { log(`    ! 내려받기 실패로 이 장면은 건너뜀 (${e.cause?.code || e.message})`); continue; }
        if (!I) { log('    덮는 부분이 없어 건너뜀'); continue; }
        I.attribution = attribution;
        const before = cov;
        imgs.push(I);
        cov = coverage(imgs, bbox);
        if (cov - before < 0.002 && !opt.image.length) { imgs.pop(); cov = before; log('    새로 덮는 부분이 거의 없어 제외'); continue; }
        log(`    ${I.crs} · ${I.g.w}×${I.g.h} 화소 → 범위의 ${(cov * 100).toFixed(1)}% 덮음`);
      }
      if (!imgs.length) fail('영상이 변환 범위(--bbox)와 겹치지 않습니다.');
      // 원본이 범위 일부만 덮으면 영상 범위를 원본이 있는 곳으로 줄임 → 나머지는 바탕 지도가 보임
      const dataBox = imgs.reduce((a, I) => [Math.min(a[0], I.llBox[0]), Math.min(a[1], I.llBox[1]), Math.max(a[2], I.llBox[2]), Math.max(a[3], I.llBox[3])],
        [Infinity, Infinity, -Infinity, -Infinity]);
      const imgBox = [Math.max(bbox[0], dataBox[0]), Math.max(bbox[1], dataBox[1]), Math.min(bbox[2], dataBox[2]), Math.min(bbox[3], dataBox[3])];
      const shrunk = imgBox.some((v, i) => Math.abs(v - bbox[i]) > 1e-9);
      if (shrunk) {
        cov = coverage(imgs, imgBox);
        log(`  · 원본이 있는 범위로 줄임: ${imgBox.map((v) => v.toFixed(4)).join(', ')}`);
      }
      const imgMinZ = shrunk ? Math.max(0, Math.min(maxZ, Math.floor(Math.log2(180 / Math.max(imgBox[2] - imgBox[0], imgBox[3] - imgBox[1]))))) : minZ;
      if (cov < 0.98) {
        if (!opt.formatSet && opt.format === 'jpg') { opt.format = 'png'; log(`  · 영상이 범위의 ${(cov * 100).toFixed(1)}%만 덮어 빈 곳을 투명하게 두려고 PNG로 저장합니다.`); }
        else log(`  ! 영상이 범위의 ${(cov * 100).toFixed(1)}%만 덮습니다.${opt.format === 'jpg' ? ' 빈 곳은 어두운 바탕색으로 채웁니다.' : ''}`);
      }
      await buildImagery(imgs, imgBox, imgMinZ, maxZ, opt, outDir);
      writeSources('imagery', [...imgs.map((i) => i.src), attribution && `\n${attribution}`, `밝기 보정(gamma): ${opt.gamma ?? (opt.image.length ? 1 : 1.8)}`]);
    }
  }

  log(`\n완료 (${((Date.now() - t0) / 1000).toFixed(0)}초). "yarn offline:check" 로 확인한 뒤 offline-data 폴더째 폐쇄망 PC에 복사하세요.\n`);
}

main().catch((e) => { console.error(e); fail(e.message); });
