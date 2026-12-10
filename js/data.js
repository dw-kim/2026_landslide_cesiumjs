/* =========================================================================
 * data.js — 한라산 감시 구역, 센서 정의, 위험 등급, 사례, 대응 지침
 * 모든 계측값은 데모용 시뮬레이션이며 실제 관측 자료가 아닙니다.
 * 좌표는 데모용 근사 위치입니다. 실제 설치 시 현장 측량 좌표로 교체하세요.
 * ========================================================================= */
window.LS = window.LS || {};

/* ---- 위험 등급 (산사태 위기경보 단계 준용) ---- */
LS.LEVELS = [
  { key: 0, name: '정상', icon: '●', color: '#0aac23', ink: '#ffffff', min: 0 },
  { key: 1, name: '관심', icon: '◆', color: '#338ced', ink: '#ffffff', min: 0.25 },
  { key: 2, name: '주의', icon: '▲', color: '#fbb315', ink: '#0b0b0b', min: 0.45 },
  { key: 3, name: '경계', icon: '■', color: '#f18a59', ink: '#0b0b0b', min: 0.65 },
  { key: 4, name: '심각', icon: '✖', color: '#dc3c3d', ink: '#ffffff', min: 0.82 },
];
LS.levelOf = (score) => {
  let lv = LS.LEVELS[0];
  for (const L of LS.LEVELS) if (score >= L.min) lv = L;
  return lv;
};

/* ---- 판정 범주 : 단일 센서가 아닌 범주 간 교차 확인으로 예측 오차를 줄인다 ---- */
LS.CATEGORIES = {
  rain:  { name: '강우',      desc: '강우강도·누적강우' },
  water: { name: '수분·수압', desc: '토양수분·간극수압·지하수위' },
  move:  { name: '지반 변위', desc: '경사·토양이동·균열' },
  vib:   { name: '진동·음향', desc: '가속도·음향방출·지온·압전' },
};

/* ---- 계측 항목 : normal(평상) / warn(주의 임계) / crit(위험 임계) ---- */
LS.INDICATORS = {
  rain:     { name: '강우강도',       unit: 'mm/h',  cat: 'rain',  normal: 0,  warn: 20,  crit: 40,  digits: 1 },
  cumRain:  { name: '누적강우(24h)',  unit: 'mm',    cat: 'rain',  normal: 0,  warn: 120, crit: 200, digits: 0 },
  moisture: { name: '토양수분',       unit: '%',     cat: 'water', normal: 22, warn: 35,  crit: 42,  digits: 1 },
  pore:     { name: '간극수압',       unit: 'kPa',   cat: 'water', normal: 4,  warn: 15,  crit: 25,  digits: 1 },
  gw:       { name: '지하수위 상승',  unit: 'm',     cat: 'water', normal: 0,  warn: 1.5, crit: 2.5, digits: 2 },
  tilt:     { name: '경사 변화',      unit: '°',     cat: 'move',  normal: 0,  warn: 0.5, crit: 1.0, digits: 2 },
  disp:     { name: '토양이동',       unit: 'mm',    cat: 'move',  normal: 0,  warn: 10,  crit: 30,  digits: 1, rockName: '균열 변위' },
  accel:    { name: '가속도(PGA)',    unit: 'gal',   cat: 'vib',   normal: 1,  warn: 40,  crit: 80,  digits: 1 },
  ae:       { name: '음향방출',       unit: 'hit/분', cat: 'vib',  normal: 5,  warn: 60,  crit: 150, digits: 0 },
  temp:     { name: '지온 변화',      unit: '℃',     cat: 'vib',   normal: 0,  warn: 0.5, crit: 1.0, digits: 2 },
  piezo:    { name: '압전 섬유 신호', unit: 'mV',    cat: 'vib',   normal: 2,  warn: 25,  crit: 60,  digits: 1 },
};

/* ---- 센서 노드 종류 (현장 설치 장비) ---- */
LS.NODE_TYPES = {
  RG: { name: '강우계',                 short: '강우',  ind: ['rain', 'cumRain'], power: 'solar',
        role: '강우강도와 누적강우를 측정합니다.' },
  SM: { name: '토양수분·간극수압 센서', short: '수분',  ind: ['moisture', 'pore'], power: 'battery',
        role: '빗물이 스며드는 정도와 지반 속 물의 압력 변화를 측정합니다.' },
  GW: { name: '지하수위 센서',          short: '수위',  ind: ['gw'], power: 'battery',
        role: '땅속 물 높이가 올라가는지 파악해 사면이 불안정해지는 징후를 확인합니다.' },
  TL: { name: '경사·가속도 센서',       short: '경사',  ind: ['tilt', 'accel'], power: 'battery',
        role: '비탈면 기울기 변화와 지진동(가속도)을 감지합니다.' },
  EX: { name: '토양이동(신장계)',       short: '이동',  ind: ['disp'], power: 'battery',
        role: '토사가 쓸려 내려가는 움직임과 암반 균열 변위를 측정합니다.' },
  AE: { name: '음향·지온 센서',         short: '음향',  ind: ['ae', 'temp'], power: 'battery',
        role: '토사가 마찰하거나 이동할 때 생기는 소리와 온도 변화를 포착합니다.' },
  PZ: { name: '압전 섬유 센서',         short: '압전',  ind: ['piezo'], power: 'self',
        role: '지반이 눌리거나 휘는 압력을 전기로 바꿔 외부 전원 없이 신호를 냅니다(자가 발전형).' },
};

/* 기본 노드 배치 패턴 (구역 중심 기준 동/북 오프셋, m) */
LS.NODE_LAYOUT = [
  { t: 'RG', e: -140, n: 160 },
  { t: 'SM', e: -60,  n: 90 },
  { t: 'SM', e: 70,   n: 40 },
  { t: 'GW', e: 0,    n: -20 },
  { t: 'TL', e: -40,  n: 20 },
  { t: 'TL', e: 60,   n: -70 },
  { t: 'EX', e: 10,   n: 60 },
  { t: 'AE', e: -90,  n: -60 },
  { t: 'PZ', e: 110,  n: 100 },
];

/* ---- 관제실 (원격 전송 최종 수신점) ---- */
LS.REGION = {
  name: '한라산국립공원', lon: 126.5450, lat: 33.3780,
  // 초기 카메라: 남쪽 상공에서 북쪽을 바라봄
  home: { lon: 126.5500, lat: 33.2150, height: 17000, heading: -4, pitch: -38 },
};
LS.CONTROL_CENTER = { name: '한라산 통합 관제실 (제주시)', lon: 126.4990, lat: 33.4880 };

/* ---- 한라산 감시 구역 ----
 * type: soil(토사사면) / rock(암반 절개지) / trail(탐방로 낙석구간)
 * 한라산은 국내 최다우 지역이고, 화산암 절벽(조면암·현무암)과 스코리아층이 섞여
 * 집중호우 시 토석류, 지진·동결융해 시 낙석 위험이 함께 존재한다. */
/* ---- 한라산 탐방로 (한라산국립공원 탐방로 안내도 기준, 주요 지점 좌표는 근사값) ----
 * 색은 다른 표시와 겹치지 않게: 빨강=통제, 황색=도로, 하늘색=전송 경로, 초록=대피
 * 백록담 정상까지는 성판악·관음사 코스만 오를 수 있다.
 * 영실·어리목·돈내코는 남벽분기점까지 (남벽 정상 구간은 자연휴식년제로 출입 금지). */
LS.TRAILS = [
  {
    id: 'gwaneumsa', name: '관음사 탐방로', color: '#4f7dff', summit: true, km: 8.7,
    points: [
      { name: '관음사 탐방안내소', lon: 126.5530, lat: 33.4234, elev: 620, kind: 'gate' },
      { name: '탐라계곡', lon: 126.5468, lat: 33.4055 },
      { name: '개미등', lon: 126.5425, lat: 33.3930 },
      { name: '삼각봉 대피소', lon: 126.5378, lat: 33.3805, elev: 1500, kind: 'shelter' },
      { name: '용진각', lon: 126.5360, lat: 33.3735 },
      { name: '백록담 정상', lon: 126.5345, lat: 33.3620, elev: 1950, kind: 'summit' },
    ],
  },
  {
    id: 'seongpanak', name: '성판악 탐방로', color: '#4f7dff', summit: true, km: 9.6,
    points: [
      { name: '성판악 탐방안내소', lon: 126.6196, lat: 33.3849, elev: 750, kind: 'gate' },
      { name: '속밭 대피소', lon: 126.5990, lat: 33.3800, kind: 'shelter' },
      { name: '사라오름 입구', lon: 126.5840, lat: 33.3745 },
      { name: '진달래밭 대피소', lon: 126.5605, lat: 33.3693, elev: 1500, kind: 'shelter' },
      { name: '백록담 정상', lon: 126.5345, lat: 33.3620, elev: 1950, kind: 'summit' },
    ],
  },
  {
    id: 'eorimok', name: '어리목 탐방로', color: '#d05ce3', summit: false, km: 6.8,
    points: [
      { name: '어리목 탐방안내소', lon: 126.4933, lat: 33.3922, elev: 970, kind: 'gate' },
      { name: '사제비동산', lon: 126.4975, lat: 33.3735 },
      { name: '만세동산', lon: 126.5010, lat: 33.3660 },
      { name: '윗세오름 대피소', lon: 126.5097, lat: 33.3574, elev: 1700, kind: 'shelter' },
      { name: '남벽분기점', lon: 126.5290, lat: 33.3545, elev: 1600, kind: 'junction' },
    ],
  },
  {
    id: 'yeongsil', name: '영실 탐방로', color: '#9b6bff', summit: false, km: 5.8,
    points: [
      { name: '영실 탐방안내소', lon: 126.4874, lat: 33.3366, elev: 1000, kind: 'gate' },
      { name: '영실 탐방로 입구', lon: 126.4955, lat: 33.3455, elev: 1280 },
      { name: '병풍바위', lon: 126.5000, lat: 33.3505 },
      { name: '선작지왓', lon: 126.5060, lat: 33.3545 },
      { name: '윗세오름 대피소', lon: 126.5097, lat: 33.3574, elev: 1700, kind: 'shelter' },
      { name: '남벽분기점', lon: 126.5290, lat: 33.3545, elev: 1600, kind: 'junction' },
    ],
  },
  {
    id: 'donnaeko', name: '돈내코 탐방로', color: '#ff7ab8', summit: false, km: 7.0,
    points: [
      { name: '돈내코 탐방안내소', lon: 126.5794, lat: 33.2971, elev: 500, kind: 'gate' },
      { name: '썩은물통', lon: 126.5650, lat: 33.3160 },
      { name: '살채기도', lon: 126.5540, lat: 33.3290 },
      { name: '평궤 대피소', lon: 126.5440, lat: 33.3395, elev: 1450, kind: 'shelter' },
      { name: '남벽분기점', lon: 126.5290, lat: 33.3545, elev: 1600, kind: 'junction' },
    ],
  },
  {
    id: 'eoseungsaeng', name: '어승생악 탐방로', color: '#e9f1ff', summit: false, km: 1.3,
    points: [
      { name: '어리목 탐방안내소', lon: 126.4933, lat: 33.3922, elev: 970, kind: 'gate' },
      { name: '어승생악', lon: 126.4880, lat: 33.3995, elev: 1169, kind: 'summit' },
    ],
  },
  {
    id: 'seokguram', name: '석굴암 탐방로', color: '#7ee0b0', summit: false, km: 1.5,
    points: [
      { name: '석굴암 탐방로 입구', lon: 126.5062, lat: 33.4245, kind: 'gate' },
      { name: '석굴암', lon: 126.5025, lat: 33.4130 },
    ],
  },
];
/* ---- 도로 (좌표는 근사값) ----
 * 1100도로(지방도 1139): 제주시 → 어리목 입구 → 1100고지 → 영실 입구 → 중문
 * 5·16도로(지방도 1131): 제주시 → 산천단 → 숲터널 → 성판악 → 서귀포
 * 진입로: 도로에서 탐방안내소까지 */
LS.ROADS = [
  {
    id: 'r1100', name: '1100도로', kind: 'main', labelAt: 1,
    points: [
      { name: '제주시 방면', lon: 126.4790, lat: 33.4600 },
      { name: '천왕사 입구', lon: 126.4870, lat: 33.4180 },
      { name: '어리목 입구', lon: 126.4900, lat: 33.3900 },
      { name: '어리목 절개지 북측', lon: 126.4850, lat: 33.3830 },
      { name: '어리목 절개지', lon: 126.4770, lat: 33.3720 },
      { name: '어리목 절개지 남측', lon: 126.4720, lat: 33.3660 },
      { name: '1100고지', lon: 126.4630, lat: 33.3577 },
      { name: '영실 입구', lon: 126.4720, lat: 33.3330 },
      { name: '서귀포자연휴양림', lon: 126.4520, lat: 33.3090 },
      { name: '거린사슴', lon: 126.4390, lat: 33.2960 },
      { name: '중문 방면', lon: 126.4250, lat: 33.2650 },
    ],
  },
  {
    id: 'r516', name: '5·16도로', kind: 'main', labelAt: 2,
    points: [
      { name: '제주시 방면', lon: 126.5450, lat: 33.4700 },
      { name: '산천단', lon: 126.5565, lat: 33.4435 },
      { name: '견월악', lon: 126.5800, lat: 33.4330 },
      { name: '숲터널', lon: 126.5980, lat: 33.4150 },
      { name: '성판악 절개지', lon: 126.6080, lat: 33.3990 },
      { name: '성판악 북측', lon: 126.6140, lat: 33.3910 },
      { name: '성판악 탐방안내소', lon: 126.6196, lat: 33.3849 },
      { name: '물오름 입구', lon: 126.6160, lat: 33.3650 },
      { name: '수악교', lon: 126.5950, lat: 33.3250 },
      { name: '서귀포 방면', lon: 126.5650, lat: 33.2750 },
    ],
  },
  {
    id: 'eorimokRd', name: '어리목 진입로', kind: 'access',
    points: [
      { name: '어리목 입구', lon: 126.4900, lat: 33.3900 },
      { name: '어리목 탐방안내소', lon: 126.4933, lat: 33.3922 },
    ],
  },
  {
    id: 'yeongsilRd', name: '영실 진입로', kind: 'access',
    points: [
      { name: '영실 입구', lon: 126.4720, lat: 33.3330 },
      { name: '영실 탐방안내소', lon: 126.4874, lat: 33.3366 },
    ],
  },
];

LS.trail = (id) => LS.TRAILS.find((t) => t.id === id);
LS.road = (id) => LS.ROADS.find((r) => r.id === id);
/* 탐방로·도로의 두 지점 사이 경로 (지점 이름으로 지정) */
LS.routePath = (route, from, to) => {
  const pts = route.points;
  let a = pts.findIndex((p) => p.name === from), b = pts.findIndex((p) => p.name === to);
  if (a < 0) a = 0;
  if (b < 0) b = pts.length - 1;
  const seg = pts.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => [p.lon, p.lat]);
  return a <= b ? seg : seg.reverse();
};
LS.trailPath = (id, from, to) => LS.routePath(LS.trail(id), from, to);
const TP = (id, name) => LS.trail(id).points.find((p) => p.name === name);

LS.SITES = [
  {
    id: 'baengnokdam', name: '백록담 화구벽', region: '한라산 정상부 · 해발 1,950m', type: 'trail',
    lon: 126.5335, lat: 33.3615, fs0: 1.38, rainFactor: 1.45,
    geology: '조면암 화구벽, 동결융해로 절리 발달', residents: 0, visitors: 650,
    shelter: TP('seongpanak', '진달래밭 대피소'),
    closures: [
      { trail: 'seongpanak', from: '진달래밭 대피소', to: '백록담 정상', name: '성판악 탐방로 진달래밭–정상' },
      { trail: 'gwaneumsa', from: '삼각봉 대피소', to: '백록담 정상', name: '관음사 탐방로 삼각봉–정상' },
    ],
    repeater: { e: 380, n: 300 },
  },
  {
    id: 'yeongsil', name: '영실기암·병풍바위 구간', region: '서귀포시 하원동 · 영실 탐방로', type: 'trail',
    lon: 126.4985, lat: 33.3495, fs0: 1.37, rainFactor: 1.4,
    geology: '조면암 주상절리 암벽, 낙석 이력 구간', residents: 0, visitors: 820,
    shelter: TP('yeongsil', '윗세오름 대피소'),
    closures: [{ trail: 'yeongsil', from: '영실 탐방안내소', to: '윗세오름 대피소', name: '영실 탐방로' }],
    repeater: { e: -350, n: -280 },
  },
  {
    id: 'tamra', name: '관음사 탐방로 탐라계곡', region: '제주시 오등동 · 관음사 탐방로', type: 'soil',
    lon: 126.5468, lat: 33.4055, fs0: 1.43, rainFactor: 1.35,
    geology: '계곡부 붕적층·스코리아 퇴적, 토석류 경로', residents: 0, visitors: 540,
    shelter: TP('gwaneumsa', '관음사 탐방안내소'),
    closures: [{ trail: 'gwaneumsa', from: '관음사 탐방안내소', to: '삼각봉 대피소', name: '관음사 탐방로 안내소–삼각봉' }],
    repeater: { e: 380, n: 280 },
  },
  {
    id: 'saraoreum', name: '성판악 탐방로 사라오름 사면', region: '서귀포시 남원읍 · 성판악 탐방로', type: 'soil',
    lon: 126.5800, lat: 33.3735, fs0: 1.45, rainFactor: 1.3,
    geology: '화산쇄설물(스코리아)·풍화토 1~3m', residents: 0, visitors: 1100,
    shelter: TP('seongpanak', '속밭 대피소'),
    closures: [{ trail: 'seongpanak', from: '성판악 탐방안내소', to: '진달래밭 대피소', name: '성판악 탐방로 안내소–진달래밭' }],
    repeater: { e: -300, n: 350 },
  },
  {
    id: 'road1100', name: '1100도로 어리목 절개지', region: '제주시 해안동 · 1100도로', type: 'rock',
    lon: 126.4770, lat: 33.3720, fs0: 1.37, rainFactor: 1.25,
    geology: '현무암 용암류 절개 사면, 클링커층 협재', residents: 0, visitors: 0,
    shelter: TP('eorimok', '어리목 탐방안내소'),
    closures: [{ road: 'r1100', from: '어리목 입구', to: '1100고지', name: '1100도로 어리목 입구–1100고지' }],
    repeater: { e: 350, n: -320 },
  },
  {
    id: 'road516', name: '5·16도로 성판악 절개지', region: '제주시 조천읍 · 5·16도로', type: 'rock',
    lon: 126.6080, lat: 33.3990, fs0: 1.39, rainFactor: 1.2,
    geology: '현무암 절개 사면, 수목 근계 침투', residents: 30, visitors: 0,
    shelter: { name: '성판악 탐방안내소', lon: 126.6190, lat: 33.3850 },
    closures: [{ road: 'r516', from: '숲터널', to: '성판악 탐방안내소', name: '5·16도로 숲터널–성판악' }],
    repeater: { e: -380, n: 300 },
  },
];

/* 탐방로 기반 통제 구간의 경로 계산 */
LS.SITES.forEach((s) => (s.closures || []).forEach((c) => {
  if (c.trail) c.path = LS.routePath(LS.trail(c.trail), c.from, c.to);
  else if (c.road) c.path = LS.routePath(LS.road(c.road), c.from, c.to);
}));

LS.TYPE_LABEL = { soil: '토사사면', rock: '암반 절개지', trail: '탐방로 낙석구간' };

/* 사면 유형별 범주 가중치 */
LS.WEIGHTS = {
  soil:  { rain: 0.20, water: 0.35, move: 0.30, vib: 0.15 },
  rock:  { rain: 0.10, water: 0.15, move: 0.30, vib: 0.45 },
  trail: { rain: 0.10, water: 0.15, move: 0.30, vib: 0.45 },
};

/* ---- 지진 시나리오 진앙 프리셋 ---- */
/* 제주 주변 지진은 대부분 해안에서 떨어진 바다에서 발생하므로 해역 진앙만 둔다.
 * 선택 목록에는 한라산(LS.REGION)까지의 거리가 자동으로 붙는다. */
LS.EPICENTERS = [
  { name: '제주 남쪽 먼바다',                 lon: 126.550, lat: 32.650 },
  { name: '제주 서쪽 먼바다 (차귀도 서쪽)',   lon: 125.450, lat: 33.300 },
  { name: '제주 동쪽 먼바다 (성산 동쪽)',     lon: 127.700, lat: 33.450 },
  { name: '제주 북쪽 해역 (추자도 부근)',     lon: 126.300, lat: 33.950 },
  { name: '2021년 지진 위치 (서귀포 서남서)', lon: 126.160, lat: 33.090 },
  { name: '서귀포 앞바다 (범섬 남쪽)',        lon: 126.500, lat: 33.110 },
];

/* ---- 주요 사례 (사용자 제공 자료 기반) ---- */
LS.CASES = [
  { title: '2021 제주 서귀포 해역 지진 (규모 4.9)', tag: '국내 · 제주 지진',
    text: '제주 인근 해역에서 발생해 제주 전역에서 흔들림이 감지되었습니다. 한라산처럼 급경사 화산암 절벽이 많은 지형은 지진 직후 탐방로 낙석 점검이 필요합니다.',
    lon: 126.1600, lat: 33.0900 },
  { title: '2016 경주 지진', tag: '국내 · 지진 낙석',
    text: '석굴암 진입도로에 대형 낙석이 발생해 도로가 통제되었습니다.',
    lon: 129.3460, lat: 35.7930 },
  { title: '2022 괴산 지진 (규모 4.1)', tag: '국내 · 지진 낙석',
    text: '산 절개지 암반이 무너지고 속리산·월악산 국립공원 탐방로 35곳이 낙석 위험으로 전면 통제되었습니다. 한라산 탐방로도 같은 방식의 통제 기준이 필요합니다.',
    lon: 127.8790, lat: 36.7350 },
  { title: '대만 화롄 타이루거 협곡', tag: '해외 · 지진 낙석',
    text: '지진 발생 시 거대한 바위가 도로를 덮쳐 차량이 파손되거나 관광객이 고립되는 사고가 빈번합니다. 암벽 아래를 지나는 영실 탐방로·1100도로 절개지와 유사한 위험 구조입니다.',
    lon: 121.6200, lat: 24.1600 },
];

/* ---- 등급별 대응 지침 ---- */
LS.ACTIONS = {
  soil: [
    ['정기 원격 감시 유지', '센서 배터리·통신 상태 주간 점검'],
    ['강우 예보 확인, 감시 주기 단축(10분→5분)', '배수로·사방시설 막힘 점검'],
    ['담당자 알림 발송', '현장 순찰: 사면 균열·용출수 확인', '주민·탐방객 대피 준비 안내'],
    ['사면 하부 도로·탐방로 통제', '취약 인원 우선 대피', '대피소 개방'],
    ['대피 명령 발령 · 경보 사이렌', '전 인원 대피소 이동', '119·지자체 재난상황실 공조'],
  ],
  rock: [
    ['정기 원격 감시 유지', '낙석 방지망·울타리 상태 확인'],
    ['지진·여진 정보 모니터링', '절리 균열계 추세 확인'],
    ['담당자 알림, 현장 안전점검 착수', '도로 이용자 낙석 주의 안내'],
    ['절개지 하부 도로 통제', '차량 우회 안내', '여진 종료 시까지 점검 인력만 진입'],
    ['전면 통제 · 경보 발령', '고립 인원 확인 및 구조 요청', '당국 점검 완료 전 재개방 금지'],
  ],
  trail: [
    ['정기 원격 감시 유지', '탐방로 안내판 점검'],
    ['지진·강우 정보 모니터링', '낙석 위험 구간 안내 방송 준비'],
    ['탐방객 낙석 주의 안내 방송', '위험 구간 우회 탐방 유도'],
    ['탐방로 통제, 하산 유도', '절벽·계곡 아래 체류 금지 안내'],
    ['탐방로 전면 통제 · 긴급 하산', '대피소·탐방지원센터로 이동 안내', '당국 점검 완료 전 출입 금지'],
  ],
};

/* ---- 지진 시 낙석 대피 요령 (사용자 제공 자료) ---- */
LS.QUAKE_GUIDE = [
  { title: '즉각적인 머리 보호', text: '산행 중이거나 절벽·급경사지 근처에서 흔들림을 느끼면 즉시 가방이나 옷가지 등으로 머리와 목을 감싸 보호합니다.' },
  { title: '위험 구역 이탈', text: '흔들림이 잦아들면 낙석 위험이 큰 절벽 아래, 계곡, 급경사 비탈면에서 신속히 벗어나 탁 트인 공터나 안전한 대피소로 이동합니다.' },
  { title: '통제 구역 진입 금지', text: '지진 직후에는 여진에 의한 추가 낙석 위험이 매우 높습니다. 당국의 안전 점검이 끝나기 전까지 통제된 등산로나 해안 절벽 도로에 접근하지 않습니다.' },
];

/* ---- 유틸 ---- */
LS.offset = (lon, lat, e, n) => [
  lon + e / (111320 * Math.cos(lat * Math.PI / 180)),
  lat + n / 110540,
];
LS.distKm = (lon1, lat1, lon2, lat2) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};
LS.clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
