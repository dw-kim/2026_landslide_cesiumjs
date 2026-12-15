/* 환경 설정 — 필요 시 수정하세요 */
window.LS_CONFIG = {
  /* 지도 데이터 모드
   *  'auto'    : 로컬 데이터 → 인터넷(Esri) → 내장 기본 지도 순으로 자동 선택 (권장)
   *  'online'  : 인터넷 지도만 사용
   *  'offline' : 인터넷 접속을 시도하지 않음 (폐쇄망)  */
  mapMode: 'auto',

  // 인터넷 연결 확인 대기 시간(ms). 폐쇄망에서 시작이 늦으면 줄이세요.
  onlineTimeoutMs: 3000,

  /* 자체 보유 지도 데이터 (인터넷 없는 환경용) — 폴더가 있으면 우선 사용
   *  영상: gdal2tiles 등으로 만든 TMS 타일 (tilemapresource.xml 포함)
   *  지형: quantized-mesh 지형 타일 (layer.json 포함)  → README '오프라인 지도 데이터' 참고 */
  localImagery: 'offline-data/imagery',
  localTerrain: 'offline-data/terrain',

  // Cesium ion 토큰(선택, 인터넷 환경). 넣으면 Cesium World Terrain 사용.
  ionToken: '',

  // 강우 시 화면 빗줄기·어두워짐·번개 효과 (false로 끄기)
  rainEffect: true,
  // 비 효과 세기 (0.5 = 은은하게, 1 = 기본, 1.5 = 강하게)
  rainStrength: 1,

  // 최대 프레임률 제한 (0 = 제한 없음, 권장). 노트북 발열·배터리를 아끼려면 30
  maxFps: 0,

  // 지형 과장 배율 (산지 입체감). 높을수록 입체적이지만 무거움 — 1.0~1.6
  verticalExaggeration: 1.3,

  // 지도 청색 톤 강도 (0~1)
  tintAlpha: 0.5,

  // 구역 선택 시 카메라가 구역 중심을 천천히 회전 (true = 회전, false = 확대만)
  siteOrbit: false,

  /* CCTV 영상 서버(MediaMTX) 주소. 비워두면 http://<지금 접속한 주소>:8889 (cctv/cameras.json 의 webrtcPort)
   *  영상 서버가 다른 PC에 있거나 리버스 프록시를 쓰면 지정: 예) 'http://192.168.0.20:8889' */
  cctvBase: '',
};
