/* yarn offline:check — 인터넷 없는 환경으로 옮기기 전/후 준비 상태 점검 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const ok = (b) => (b ? '✔' : '✘');

const cesium = path.join(root, 'node_modules', 'cesium', 'Build', 'Cesium', 'Cesium.js');
const natural = path.join(root, 'node_modules', 'cesium', 'Build', 'Cesium', 'Assets', 'Textures', 'NaturalEarthII', 'tilemapresource.xml');
const img = path.join(root, 'offline-data', 'imagery', 'tilemapresource.xml');
const ter = path.join(root, 'offline-data', 'terrain', 'layer.json');

// 앱 소스에 외부(인터넷) 주소가 남아 있는지 검사 (map.js의 온라인 대체 경로는 제외)
const external = [];
for (const f of ['index.html', 'css/style.css', 'js/ui.js', 'js/engine.js', 'js/data.js', 'js/charts.js']) {
  const txt = fs.readFileSync(path.join(root, f), 'utf8');
  if (/https?:\/\/(?!localhost)/.test(txt)) external.push(f);
}

console.log('\n오프라인 준비 상태\n');
console.log(` ${ok(fs.existsSync(cesium))} CesiumJS 로컬 설치 (node_modules/cesium)`);
console.log(` ${ok(fs.existsSync(natural))} 내장 기본 지도 (NaturalEarthII)`);
console.log(` ${ok(!external.length)} 앱 화면이 외부 CDN에 의존하지 않음${external.length ? ' → ' + external.join(', ') : ''}`);
const levels = (d) => { try { return fs.readdirSync(d).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b); } catch (e) { return []; } };
const range = (l) => (l.length ? ` · 레벨 ${l[0]}–${l[l.length - 1]}` : '');
console.log(` ${fs.existsSync(img) ? '✔' : '–'} 로컬 고해상도 영상 (offline-data/imagery)${fs.existsSync(img) ? range(levels(path.dirname(img))) : '  · 없으면 저해상도 기본 지도 → "yarn offline:auto" 로 생성'}`);
console.log(` ${fs.existsSync(ter) ? '✔' : '–'} 로컬 지형 (offline-data/terrain)${fs.existsSync(ter) ? range(levels(path.dirname(ter))) : '  · 없으면 평면 지형 → "yarn offline:auto" 로 생성'}`);
console.log('\n폐쇄망으로 옮기는 방법: 이 폴더를 node_modules 포함 통째로 복사 → 대상 PC에서 "yarn dev" 또는 "node server.js"');
console.log('(대상 PC에는 Node.js만 있으면 되고 yarn install 은 다시 하지 않아도 됩니다)\n');
