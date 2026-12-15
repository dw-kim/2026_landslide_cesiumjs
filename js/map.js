/* =========================================================================
 * map.js — CesiumJS 3D 지형 · 감시 구역 · 센서 · 전송 경로 · 지진/낙석 연출
 * ========================================================================= */
(function () {
  const C = Cesium;
  const M = { entities: {}, nodeEnts: {}, installType: null, exag: 1 };
  LS.map = M;

  const lvColor = (site) => C.Color.fromCssColorString(site.risk.level.color);
  const now = () => performance.now() / 1000;

  /* ---------------- 아이콘 (캔버스 생성) ---------------- */
  function diamondIcon(color) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
    grd.addColorStop(0, color); grd.addColorStop(0.35, color + 'aa'); grd.addColorStop(1, color + '00');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    g.beginPath(); g.moveTo(32, 12); g.lineTo(48, 32); g.lineTo(32, 52); g.lineTo(16, 32); g.closePath();
    g.fillStyle = color; g.fill(); g.lineWidth = 2; g.strokeStyle = '#ffffff'; g.stroke();
    g.beginPath(); g.moveTo(32, 20); g.lineTo(40, 32); g.lineTo(32, 44); g.lineTo(24, 32); g.closePath();
    g.fillStyle = 'rgba(255,255,255,0.55)'; g.fill();
    return c;
  }
  function circleIcon(fill, ring, glyph) {
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const g = c.getContext('2d');
    g.beginPath(); g.arc(24, 24, 18, 0, Math.PI * 2); g.fillStyle = fill; g.fill();
    g.lineWidth = 3; g.strokeStyle = ring; g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 18px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(glyph, 24, 25);
    return c;
  }
  function ringIcon() {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.lineWidth = 6; g.strokeStyle = '#ffffff'; g.stroke();
    g.beginPath(); g.arc(64, 64, 50, 0, Math.PI * 2); g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.5)'; g.stroke();
    return c;
  }
  const ICONS = {};

  /* ---------------- 지도 데이터 출처 선택 ----------------
   * 영상: 로컬 TMS → Esri(인터넷) → Cesium 내장 NaturalEarthII
   * 지형: 로컬 quantized-mesh → ion/Esri(인터넷) → 평면(Ellipsoid) */
  const ESRI_IMAGERY = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
  const ESRI_TERRAIN = 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer';

  async function probe(url, timeoutMs = 3000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try { const r = await fetch(url, { cache: 'no-store', signal: ctl.signal }); return r.ok; }
    catch (e) { return false; }
    finally { clearTimeout(t); }
  }

  async function pickSources(cfg) {
    const mode = cfg.mapMode || 'auto';
    const [localImg, localTer, online] = await Promise.all([
      mode === 'online' || !cfg.localImagery ? false : probe(`${cfg.localImagery}/tilemapresource.xml`, 1500),
      mode === 'online' || !cfg.localTerrain ? false : probe(`${cfg.localTerrain}/layer.json`, 1500),
      mode === 'offline' ? false : probe(`${ESRI_IMAGERY}?f=json`, cfg.onlineTimeoutMs || 3000),
    ]);
    if (online && cfg.ionToken) C.Ion.defaultAccessToken = cfg.ionToken;

    const natural = () => C.TileMapServiceImageryProvider.fromUrl(C.buildModuleUrl('Assets/Textures/NaturalEarthII'));
    // 로컬 영상은 변환한 범위(제주도)만 있으므로 바탕 지도 위에 겹쳐 올림
    const imagery = localImg ? { label: '로컬 영상', make: online ? () => C.ArcGisMapServerImageryProvider.fromUrl(ESRI_IMAGERY) : natural,
        overlay: () => C.TileMapServiceImageryProvider.fromUrl(cfg.localImagery) }
      : online ? { label: 'Esri 위성영상', make: () => C.ArcGisMapServerImageryProvider.fromUrl(ESRI_IMAGERY) }
      : { label: '내장 기본 지도', make: natural };
    const terrain = localTer ? { label: '로컬 지형', make: () => C.CesiumTerrainProvider.fromUrl(cfg.localTerrain, { requestVertexNormals: true }) }
      : online && cfg.ionToken ? { label: 'Cesium World Terrain', make: () => C.createWorldTerrainAsync() }
      : online ? { label: 'Esri 지형', make: () => C.ArcGISTiledElevationTerrainProvider.fromUrl(ESRI_TERRAIN) }
      : { label: '평면 지형', make: () => Promise.resolve(new C.EllipsoidTerrainProvider()) };

    const kind = localImg || localTer ? 'local' : online ? 'online' : 'offline';
    return {
      kind, online, label: `${imagery.label} · ${terrain.label}`,
      imagery: imagery.make,
      overlay: imagery.overlay,
      // 지형 로드 실패 시 평면 지형으로 대체해 화면이 멈추지 않도록
      terrain: () => terrain.make().catch((e) => { console.warn('지형 로드 실패 → 평면 지형', e); return new C.EllipsoidTerrainProvider(); }),
    };
  }

  /* ---------------- 초기화 ---------------- */
  M.init = async function () {
    const cfg = window.LS_CONFIG || {};
    const src = await pickSources(cfg);
    M.source = src;
    const terrain = new C.Terrain(src.terrain());
    M.terrainReady = new Promise((res) => {
      terrain.readyEvent.addEventListener((p) => res(p instanceof C.EllipsoidTerrainProvider ? null : p));
      terrain.errorEvent.addEventListener((e) => { console.warn('지형 로드 실패 → 평면 지구 사용', e); res(null); });
    });

    const viewer = new C.Viewer('cesium', {
      baseLayer: C.ImageryLayer.fromProviderAsync(src.imagery()),
      terrain,
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
      sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false,
      infoBox: false, selectionIndicator: false,
    });
    M.viewer = viewer;
    // 성능: 프레임 제한은 기본 해제(브라우저 갱신 간격이 불규칙하면 프레임을 절반씩 버려 오히려 느려짐)
    if (cfg.maxFps) viewer.targetFrameRate = cfg.maxFps;
    viewer.scene.globe.tileCacheSize = 300;
    const scene = viewer.scene;
    M.exag = cfg.verticalExaggeration || 1;
    scene.verticalExaggeration = M.exag;
    scene.globe.depthTestAgainstTerrain = true;

    // 마우스 조작: 좌클릭 드래그 = 지도 이동, 우클릭 드래그 = 회전·기울이기, 휠 = 확대·축소
    const ctl = scene.screenSpaceCameraController;
    const ET = C.CameraEventType;
    ctl.rotateEventTypes = ET.LEFT_DRAG;                                   // 3D에서 지도를 잡고 끄는 이동
    ctl.translateEventTypes = ET.LEFT_DRAG;                                // 2D·콜럼버스 뷰 이동
    ctl.tiltEventTypes = [ET.RIGHT_DRAG, ET.MIDDLE_DRAG, ET.PINCH,
      { eventType: ET.LEFT_DRAG, modifier: C.KeyboardEventModifier.CTRL }];  // 지점 기준 회전·기울이기
    ctl.zoomEventTypes = [ET.WHEEL, ET.PINCH];
    ctl.lookEventTypes = undefined;
    scene.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    scene.globe.baseColor = C.Color.fromCssColorString('#04122b');
    scene.backgroundColor = C.Color.fromCssColorString('#020814');
    scene.skyAtmosphere.hueShift = -0.05;
    scene.skyAtmosphere.brightnessShift = -0.35;
    scene.fog.density = 0.00012;

    // 관제 상황판 톤: 위성영상 채도↓ + 청색 오버레이
    const styleLayer = (l) => { l.saturation = 0.35; l.brightness = 0.85; l.contrast = 1.3; l.gamma = 1.05; };
    styleLayer(viewer.imageryLayers.get(0));
    if (src.overlay) {
      const local = C.ImageryLayer.fromProviderAsync(src.overlay());
      styleLayer(local);
      viewer.imageryLayers.add(local, 1);                                  // 바탕 지도 바로 위, 청색 톤 아래
      local.errorEvent.addEventListener((e) => console.warn('로컬 영상 로드 실패', e));
    }
    const tint = document.createElement('canvas'); tint.width = tint.height = 256;
    const tg = tint.getContext('2d');
    const grad = tg.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#0b3d91'); grad.addColorStop(1, '#0a2a66');
    tg.fillStyle = grad; tg.fillRect(0, 0, 256, 256);
    C.SingleTileImageryProvider.fromUrl(tint.toDataURL()).then((p) => {
      const layer = viewer.imageryLayers.addImageryProvider(p);
      layer.alpha = cfg.tintAlpha ?? 0.42;
      // 내장 기본 지도(저해상도)일 때는 관제용 격자를 덧씌워 위치 감각을 보완
      if (src.kind === 'offline') {
        const grid = viewer.imageryLayers.addImageryProvider(new C.GridImageryProvider({
          color: C.Color.fromCssColorString('#46e0ff').withAlpha(0.35), glowColor: C.Color.fromCssColorString('#46e0ff').withAlpha(0.08),
          backgroundColor: C.Color.TRANSPARENT, cells: 4, glowWidth: 2,
        }));
        grid.alpha = 0.6;
      }
    });

    LS.LEVELS.forEach((L) => { ICONS[L.key] = diamondIcon(L.color); });
    ICONS.center = circleIcon('#0a3f7a', '#46e0ff', '◎');
    ICONS.shelter = circleIcon('#0b5a2a', '#53c556', '⌂');
    ICONS.quake = circleIcon('#7a0f12', '#ff6b6b', '≋');
    ICONS.ring = ringIcon();

    drawAreaOutline();
    drawRoads();
    drawTrails();
    addControlCenter();
    LS.engine.sites.forEach(addSite);
    LS.engine.nodes.forEach(addNode);

    // 지형 높이 확보 후 전송 경로(공중 아크) 생성
    M.terrainReady.then(async () => {
      await resolveHeights();
      LS.engine.sites.forEach(addLinks);
    });

    if (cfg.rainEffect !== false) addRainEffect();
    initOrbit();
    bindInput();
    M.home(0);
    return viewer;
  };

  /* ---------------- 지형 높이 ---------------- */
  M.sample = async function (lonlats) {
    const p = await M.terrainReady;
    if (!p) return lonlats.map(() => 0);
    const cartos = lonlats.map(([lon, lat]) => C.Cartographic.fromDegrees(lon, lat));
    try {
      const r = await C.sampleTerrainMostDetailed(p, cartos);
      return r.map((c) => c.height || 0);
    } catch (e) { return lonlats.map(() => 0); }
  };
  async function resolveHeights() {
    const E = LS.engine;
    const pts = [];
    E.sites.forEach((s) => { pts.push([s.lon, s.lat]); pts.push([s.rlon, s.rlat]); });
    E.nodes.forEach((n) => pts.push([n.lon, n.lat]));
    pts.push([LS.CONTROL_CENTER.lon, LS.CONTROL_CENTER.lat]);
    const h = await M.sample(pts);
    let i = 0;
    E.sites.forEach((s) => { s.h = h[i++]; s.rh = h[i++]; });
    E.nodes.forEach((n) => { if (n.height == null) n.height = h[i]; i++; });
    LS.CONTROL_CENTER.h = h[i];
    M._heightsReady = true;
    await pinJobs(pinQueue.splice(0));
    await drapeJobs(drapeQueue.splice(0));
  }
  // 지형 과장 배율을 반영한 절대 위치
  const P = (lon, lat, h, add = 0) => C.Cartesian3.fromDegrees(lon, lat, (h || 0) * M.exag + add);

  /* 지면 기준 높이 고정
   * 이 Cesium 버전은 HeightReference.RELATIVE_TO_GROUND가 지형 과장 배율을 반영하지 못해
   * 빌보드·라벨이 엉뚱한 높이(먼 곳)에 그려진다. 지형 높이를 조회해 절대 높이로 바꿔 둔다.
   * 높이 조회 전에는 임시로 RELATIVE_TO_GROUND로 두었다가, 준비되면 일괄 고정한다. */
  const pinQueue = [];
  function pinLater(ent, lon, lat, add) {
    const job = { ent, lon, lat, add };
    if (M._heightsReady) pinJobs([job]); else pinQueue.push(job);
    return ent;
  }
  async function pinJobs(jobs) {
    if (!jobs.length) return;
    const h = await M.sample(jobs.map((j) => [j.lon, j.lat]));
    jobs.forEach((j, k) => {
      const e = j.ent;
      if (!M.viewer.entities.contains(e)) return;
      e.position = P(j.lon, j.lat, h[k], j.add);
      for (const g of ['billboard', 'label', 'point', 'cylinder']) if (e[g]) e[g].heightReference = C.HeightReference.NONE;
    });
  }

  /* 지면 선 고정
   * clampToGround 선은 지형 과장 배율을 반영하지 못해 땅속에 묻힌다(대피선·통제 구간·권역 외곽선).
   * 경로를 잘게 나눠 지형 높이를 조회한 뒤, 과장된 지형 표면 바로 위에 3D 선으로 다시 그린다. */
  const drapeQueue = [];
  function densify(path, stepM) {
    const out = [];
    for (let i = 0; i < path.length - 1; i++) {
      const [a, b] = [path[i], path[i + 1]];
      const d = Math.hypot((b[0] - a[0]) * 111320 * Math.cos(a[1] * Math.PI / 180), (b[1] - a[1]) * 110940);
      const n = Math.max(1, Math.ceil(d / stepM));
      for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    out.push(path[path.length - 1]);
    return out;
  }
  function drapeLater(ent, path, lift = 12, step = 30) {
    const job = { ent, path, lift, step };
    if (M._heightsReady) drapeJobs([job]); else drapeQueue.push(job);
    return ent;
  }
  async function drapeJobs(jobs) {
    for (const j of jobs) {
      const pts = densify(j.path, j.step);
      const h = await M.sample(pts);
      if (!M.viewer.entities.contains(j.ent)) continue;
      j.ent.polyline.positions = pts.map((p, k) => P(p[0], p[1], h[k], j.lift));
      j.ent.polyline.clampToGround = false;
    }
  }

  /* 공중 경로가 중간 능선에 파묻히지 않도록: 각 점의 지형 높이(과장 반영) + 여유고 아래로는 내려가지 않게 들어 올림.
   * 양 끝점은 그대로 두고, 들어 올린 뒤 이웃 점과 부드럽게 이어지도록 몇 번 다듬는다. */
  async function terrainSafe(positions, clear) {
    const carto = positions.map((p) => C.Cartographic.fromCartesian(p));
    const th = await M.sample(carto.map((c) => [C.Math.toDegrees(c.longitude), C.Math.toDegrees(c.latitude)]));
    const n = carto.length - 1;
    let hs = carto.map((c, i) => (i === 0 || i === n ? c.height : Math.max(c.height, th[i] * M.exag + clear)));
    for (let pass = 0; pass < 3; pass++) {
      hs = hs.map((h, i) => (i === 0 || i === n ? h : Math.max(h, (hs[i - 1] + h + hs[i + 1]) / 3)));
    }
    return carto.map((c, i) => C.Cartesian3.fromRadians(c.longitude, c.latitude, hs[i]));
  }

  function arc(a, b, lift, n = 24) {
    const out = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      out.push(C.Cartesian3.fromDegrees(
        a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f + Math.sin(Math.PI * f) * lift));
    }
    return out;
  }

  /* ---------------- 도로 (1100도로·5·16도로·진입로) ---------------- */
  const ROAD_COLOR = '#f0a830';
  function drawRoads() {
    const v = M.viewer;
    LS.ROADS.forEach((r) => {
      const path = r.points.map((p) => [p.lon, p.lat]);
      const main = r.kind === 'main';
      drapeLater(v.entities.add({
        id: 'road:' + r.id,
        polyline: {
          // 도로 = 황색(앰버). 탐방로(파랑·보라·분홍), 통제(빨강), 전송 경로(하늘색)와 구분
          positions: C.Cartesian3.fromDegreesArray(path.flat()), clampToGround: true, width: main ? 6 : 3.5,
          material: new C.PolylineOutlineMaterialProperty({
            color: C.Color.fromCssColorString(ROAD_COLOR).withAlpha(main ? 0.95 : 0.8),
            outlineColor: C.Color.fromCssColorString('#2a1a00').withAlpha(0.9), outlineWidth: 1.5,
          }),
          depthFailMaterial: C.Color.fromCssColorString(ROAD_COLOR).withAlpha(0.25),
        },
      }), path, 8, 40);
      if (!main) return;
      const k = r.labelAt ?? Math.floor((r.points.length - 1) / 2), a = r.points[k], b = r.points[k + 1];
      const mid = [(a.lon + b.lon) / 2, (a.lat + b.lat) / 2];
      pinLater(v.entities.add({
        id: 'road:' + r.id + ':label', position: C.Cartesian3.fromDegrees(mid[0], mid[1], 40),
        label: {
          text: r.name, font: '700 12px sans-serif', fillColor: C.Color.fromCssColorString('#2a1a00'),
          showBackground: true, backgroundColor: C.Color.fromCssColorString(ROAD_COLOR).withAlpha(0.92), backgroundPadding: new C.Cartesian2(7, 4),
          heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 45000), pixelOffset: new C.Cartesian2(0, -10),
        },
      }), mid[0], mid[1], 40);
    });
  }

  /* ---------------- 탐방로 (7개 코스) ---------------- */
  function drawTrails() {
    const v = M.viewer;
    const siteShelters = new Set(LS.SITES.map((s) => s.shelter && s.shelter.name).filter(Boolean));
    const seen = new Set();
    LS.TRAILS.forEach((t) => {
      const path = t.points.map((p) => [p.lon, p.lat]);
      const col = C.Color.fromCssColorString(t.color);
      drapeLater(v.entities.add({
        id: 'trail:' + t.id,
        polyline: {
          positions: C.Cartesian3.fromDegreesArray(path.flat()), clampToGround: true, width: 4,
          material: new C.PolylineOutlineMaterialProperty({ color: col, outlineColor: C.Color.fromCssColorString('#06122a').withAlpha(0.8), outlineWidth: 1 }),
          depthFailMaterial: col.withAlpha(0.3),
        },
      }), path, 8, 25);
      // 코스 이름 (경로 가운데)
      const k = Math.floor((t.points.length - 1) / 2), a = t.points[k], b = t.points[Math.min(k + 1, t.points.length - 1)];
      const mid = [(a.lon + b.lon) / 2, (a.lat + b.lat) / 2];
      pinLater(v.entities.add({
        id: 'trail:' + t.id + ':label', position: C.Cartesian3.fromDegrees(mid[0], mid[1], 40),
        label: {
          text: t.name, font: '700 12px sans-serif', fillColor: C.Color.WHITE,
          showBackground: true, backgroundColor: col.withAlpha(0.85), backgroundPadding: new C.Cartesian2(7, 4),
          heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 45000), pixelOffset: new C.Cartesian2(0, -10),
        },
      }), mid[0], mid[1], 40);
      // 주요 지점 (안내소·대피소·분기점·정상). 구역 대피소로 이미 표시된 곳은 제외
      t.points.filter((p) => p.kind && !seen.has(p.name) && !siteShelters.has(p.name)).forEach((p) => {
        seen.add(p.name);
        pinLater(v.entities.add({
          id: 'wp:' + t.id + ':' + p.name, position: C.Cartesian3.fromDegrees(p.lon, p.lat, 20),
          point: {
            pixelSize: p.kind === 'summit' ? 9 : 7, color: col, outlineColor: C.Color.WHITE, outlineWidth: 1.5,
            heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
            distanceDisplayCondition: new C.DistanceDisplayCondition(0, 30000),
          },
          label: {
            text: `${p.name}${p.elev ? ` (${p.elev.toLocaleString()}m)` : ''}`, font: '11px sans-serif', pixelOffset: new C.Cartesian2(0, -14),
            fillColor: C.Color.fromCssColorString('#e6f0ff'), outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
            heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
            distanceDisplayCondition: new C.DistanceDisplayCondition(0, 14000),
          },
        }), p.lon, p.lat, 20);
      });
    });
  }

  /* ---------------- 감시 권역 외곽선 ---------------- */
  function drawAreaOutline() {
    const pts = LS.SITES.map((s) => [s.lon, s.lat]);
    pts.push([LS.CONTROL_CENTER.lon, LS.CONTROL_CENTER.lat]);
    const hull = convexHull(pts);
    const cx = hull.reduce((a, p) => a + p[0], 0) / hull.length, cy = hull.reduce((a, p) => a + p[1], 0) / hull.length;
    const pad = hull.map(([x, y]) => {
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
      return [x + dx / d * 0.025, y + dy / d * 0.02];
    });
    const smooth = chaikin(chaikin(chaikin([...pad, pad[0]])));
    drapeLater(M.viewer.entities.add({
      polyline: {
        positions: C.Cartesian3.fromDegreesArray(smooth.flat()), clampToGround: true, width: 8,
        material: new C.PolylineGlowMaterialProperty({ color: C.Color.fromCssColorString('#46e0ff'), glowPower: 0.25 }),
        depthFailMaterial: C.Color.fromCssColorString('#46e0ff').withAlpha(0.25),
      },
    }), smooth, 30, 60);
    pinLater(M.viewer.entities.add({
      position: C.Cartesian3.fromDegrees(pad[0][0], pad[0][1], 600),
      label: {
        text: `${LS.REGION.name} 감시 권역`, font: '600 13px sans-serif', fillColor: C.Color.fromCssColorString('#9fdcff'),
        outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
        heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }), pad[0][0], pad[0][1], 600);
  }
  function convexHull(p) {
    p = p.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  function chaikin(pts) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(out[0]);
    return out;
  }

  /* ---------------- 관제실 ---------------- */
  function addControlCenter() {
    const c = LS.CONTROL_CENTER;
    pinLater(M.viewer.entities.add({
      id: 'center', position: C.Cartesian3.fromDegrees(c.lon, c.lat, 80),
      billboard: { image: ICONS.center, scale: 0.8, heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: c.name, font: '600 12px sans-serif', pixelOffset: new C.Cartesian2(0, -28), fillColor: C.Color.WHITE,
        showBackground: true, backgroundColor: C.Color.fromCssColorString('rgba(4,20,45,0.8)'),
        heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }), c.lon, c.lat, 80);
  }

  /* ---------------- 감시 구역 ---------------- */
  const MARKER_H = 260;   // 마커가 지면 위로 떠 있는 높이(m)
  function addSite(site) {
    const v = M.viewer, ents = [];
    const pos = C.Cartesian3.fromDegrees(site.lon, site.lat, 0);
    // 성능: 지형 위 도형(타원·원기둥·지면 폴리라인)은 속성이 매 프레임 바뀌면 매번 다시 생성된다.
    // 그래서 색·굵기·표시 여부는 상수로 두고 상태가 바뀔 때만 M.refresh()에서 갱신한다.
    ents.push(pinLater(v.entities.add({
      id: 'site:' + site.id,
      position: C.Cartesian3.fromDegrees(site.lon, site.lat, MARKER_H),
      billboard: {
        image: ICONS[0],
        scale: 0.85, heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance: new C.NearFarScalar(1500, 1.3, 60000, 0.7),
      },
      label: {
        text: `${site.name}  ● 정상`,
        font: '600 13px sans-serif', fillColor: C.Color.WHITE, pixelOffset: new C.Cartesian2(0, -34),
        showBackground: true, backgroundColor: C.Color.fromCssColorString('rgba(4,20,45,0.78)'), backgroundPadding: new C.Cartesian2(8, 5),
        heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance: new C.NearFarScalar(1500, 1.0, 60000, 0.75),
      },
    }), site.lon, site.lat, MARKER_H));
    // 광선 기둥
    // 기둥 중심 = 지면 + 높이/2 (살짝 땅속까지 내려 지면과 이어지게)
    ents.push(pinLater(v.entities.add({
      id: 'beam:' + site.id,
      position: C.Cartesian3.fromDegrees(site.lon, site.lat, MARKER_H / 2 - 20),
      cylinder: { length: MARKER_H + 40, topRadius: 3, bottomRadius: 16, material: lvColor(site).withAlpha(0.55), heightReference: C.HeightReference.RELATIVE_TO_GROUND },
    }), site.lon, site.lat, MARKER_H / 2 - 20));
    // 위험 영역
    ents.push(v.entities.add({
      id: 'zone:' + site.id, position: pos,
      ellipse: { semiMajorAxis: 300, semiMinorAxis: 300, material: lvColor(site).withAlpha(0.22) },
    }));
    // 경계 이상 시 확산 파동 — 지면 타원 대신 미터 단위 빌보드 링(재생성 비용 없음)
    const pulseT = () => (now() % 2) / 2;
    ents.push(pinLater(v.entities.add({
      id: 'pulse:' + site.id, position: C.Cartesian3.fromDegrees(site.lon, site.lat, 30), show: false,
      billboard: {
        image: ICONS.ring, sizeInMeters: true,
        width: new C.CallbackProperty(() => 600 + pulseT() * 900, false),
        height: new C.CallbackProperty(() => 600 + pulseT() * 900, false),
        color: new C.CallbackProperty(() => lvColor(site).withAlpha(0.9 * (1 - pulseT())), false),
        heightReference: C.HeightReference.RELATIVE_TO_GROUND,
      },
    }), site.lon, site.lat, 30));
    // 통제 구간 (도로·탐방로)
    (site.closures || []).forEach((cl, i) => {
      // 탐방로·도로 선이 이미 그려져 있으므로 통제 구간은 통제될 때만 덧그림 (경로 없는 구간만 평소 노란 선)
      ents.push(drapeLater(v.entities.add({
        id: `closure:${site.id}:${i}`, show: !cl.trail && !cl.road,
        polyline: {
          positions: C.Cartesian3.fromDegreesArray(cl.path.flat()), clampToGround: true,
          width: 5,
          material: new C.PolylineGlowMaterialProperty({ glowPower: 0.3, color: C.Color.fromCssColorString('#ffe08a').withAlpha(0.75) }),
          depthFailMaterial: C.Color.fromCssColorString('#ffe08a').withAlpha(0.3),
        },
      }), cl.path, 12));
      // 통제 중 표지 (구간 가운데) — 통제될 때만 표시
      const k = Math.floor((cl.path.length - 1) / 2), pa = cl.path[k], pb = cl.path[Math.min(k + 1, cl.path.length - 1)];
      const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
      ents.push(pinLater(v.entities.add({
        id: `closurelbl:${site.id}:${i}`, show: false,
        position: C.Cartesian3.fromDegrees(mid[0], mid[1], 60),
        label: {
          text: `⛔ 통제 · ${cl.name}`, font: '700 13px sans-serif', fillColor: C.Color.WHITE,
          showBackground: true, backgroundColor: C.Color.fromCssColorString('#c81e1e').withAlpha(0.92),
          backgroundPadding: new C.Cartesian2(8, 5), pixelOffset: new C.Cartesian2(0, -12),
          heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 30000),
        },
      }), mid[0], mid[1], 60));
    });
    // 대피소 + 대피 안내선
    if (site.shelter) {
      const sh = site.shelter;
      ents.push(pinLater(v.entities.add({
        id: 'shelter:' + site.id, position: C.Cartesian3.fromDegrees(sh.lon, sh.lat, 40),
        billboard: { image: ICONS.shelter, scale: 0.6, heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text: sh.name, font: '12px sans-serif', pixelOffset: new C.Cartesian2(0, -22), fillColor: C.Color.fromCssColorString('#bff5c4'),
          outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
          heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 25000),
        },
      }), sh.lon, sh.lat, 40));
      ents.push(drapeLater(v.entities.add({
        id: 'evac:' + site.id,
        show: false,
        polyline: {
          positions: C.Cartesian3.fromDegreesArray([site.lon, site.lat, sh.lon, sh.lat]), clampToGround: true, width: 6,
          material: new C.PolylineDashMaterialProperty({ color: C.Color.fromCssColorString('#53c556'), gapColor: C.Color.fromCssColorString('#0b3d1a').withAlpha(0.6), dashLength: 24 }),
          // 능선 뒤로 가려지는 부분도 흐리게 비쳐 보이도록
          depthFailMaterial: new C.PolylineDashMaterialProperty({ color: C.Color.fromCssColorString('#53c556').withAlpha(0.45), gapColor: C.Color.TRANSPARENT, dashLength: 24 }),
        },
      }), [[site.lon, site.lat], [sh.lon, sh.lat]], 15));
    }
    // 중계기
    ents.push(v.entities.add({
      id: 'rep:' + site.id, position: C.Cartesian3.fromDegrees(site.rlon, site.rlat, 0),
      point: { pixelSize: 10, color: C.Color.fromCssColorString('#46e0ff'), outlineColor: C.Color.WHITE, outlineWidth: 2, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: '무선 중계기', font: '11px sans-serif', pixelOffset: new C.Cartesian2(0, -16), fillColor: C.Color.fromCssColorString('#9fdcff'),
        outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE, heightReference: C.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY, distanceDisplayCondition: new C.DistanceDisplayCondition(0, 6000),
      },
    }));
    M.entities[site.id] = ents;
  }
  /* 상태(등급·통제·대피, 센서 상태)가 바뀐 엔티티만 갱신 — UI 갱신 주기(1초)마다 호출 */
  M.refresh = function () {
    const v = M.viewer; if (!v) return;
    const get = (id) => v.entities.getById(id);
    for (const site of LS.engine.sites) {
      const L = site.risk.level;
      const key = `${L.key}|${site.closed ? 1 : 0}|${site.evacuated ? 1 : 0}|${site.closeReason ? site.closeReason.short : ''}`;
      if (site._mapKey === key) continue;
      site._mapKey = key;
      const col = C.Color.fromCssColorString(L.color);
      const s = get('site:' + site.id);
      if (s) { s.billboard.image = ICONS[L.key]; s.label.text = `${site.name}  ${L.icon} ${L.name}`; }
      const beam = get('beam:' + site.id); if (beam) beam.cylinder.material = col.withAlpha(0.55);
      const zone = get('zone:' + site.id); if (zone) zone.ellipse.material = col.withAlpha(0.22);
      const pulse = get('pulse:' + site.id); if (pulse) pulse.show = L.key >= 3;
      (site.closures || []).forEach((cl, i) => {
        const e = get(`closure:${site.id}:${i}`); if (!e) return;
        e.show = (!cl.trail && !cl.road) || !!site.closed;
        if (site.closed) {
          // 통제: 굵은 빨간 선 + 흰 테두리 (어두운 지도에서도 또렷하게)
          e.polyline.width = 12;
          e.polyline.material = new C.PolylineOutlineMaterialProperty({
            color: C.Color.fromCssColorString('#ff2a2a'), outlineColor: C.Color.WHITE.withAlpha(0.95), outlineWidth: 3,
          });
          e.polyline.depthFailMaterial = C.Color.fromCssColorString('#ff2a2a').withAlpha(0.55);
        } else {
          const cc = C.Color.fromCssColorString('#ffe08a').withAlpha(0.75);
          e.polyline.width = 5;
          e.polyline.material = new C.PolylineGlowMaterialProperty({ glowPower: 0.3, color: cc });
          e.polyline.depthFailMaterial = cc.withAlpha(0.3);
        }
        const lbl = get(`closurelbl:${site.id}:${i}`);
        if (lbl) {
          lbl.show = !!site.closed;
          lbl.label.text = `⛔ 통제 · ${cl.name}${site.closeReason ? `
사유: ${site.closeReason.short}` : ''}`;
        }
      });
      const evac = get('evac:' + site.id); if (evac) evac.show = site.evacuated || L.key >= 3;
    }
    for (const node of LS.engine.nodes) {
      const e = M.nodeEnts[node.id]; if (!e) continue;
      const c = nodeColor(node), ck = c.toCssColorString();
      if (node._colKey !== ck) { node._colKey = ck; e.point.color = c; }
      if (node._link && node._onKey !== node.online) {
        node._onKey = node.online;
        node._link.polyline.material = new C.PolylineDashMaterialProperty({
          color: node.online ? C.Color.fromCssColorString('#46e0ff').withAlpha(0.8) : C.Color.GRAY.withAlpha(0.5), dashLength: 10,
        });
      }
    }
  };

  M.addSite = (site) => { addSite(site); if (site.h != null) addLinks(site); };

  /* ---------------- 전송 경로 (센서 → 중계기 → 관제실) ---------------- */
  function addLinks(site) {
    const v = M.viewer;
    const c = LS.CONTROL_CENTER;
    const rep = [site.rlon, site.rlat, (site.rh || 0) * M.exag + 40];
    const cen = [c.lon, c.lat, (c.h || 0) * M.exag + 80];
    let positions = arc(rep, cen, 1100, 96);
    site._uplink = v.entities.add({
      id: 'uplink:' + site.id,
      polyline: {
        positions, width: 2, material: new C.PolylineGlowMaterialProperty({ color: C.Color.fromCssColorString('#2f9dff').withAlpha(0.7), glowPower: 0.2 }),
        depthFailMaterial: C.Color.fromCssColorString('#2f9dff').withAlpha(0.3),
      },
    });
    // 중간 능선에 걸리지 않도록 지형 위로 들어 올린 경로로 교체
    terrainSafe(positions, 150).then((p) => { positions = p; site._uplink.polyline.positions = p; });
    const off = Math.random();
    site._packet = v.entities.add({
      id: 'packet:' + site.id,
      position: new C.CallbackProperty(() => {
        const f = ((now() / 3 + off) % 1) * (positions.length - 1);
        const i = Math.floor(f);
        return C.Cartesian3.lerp(positions[i], positions[Math.min(i + 1, positions.length - 1)], f - i, new C.Cartesian3());
      }, false),
      point: { pixelSize: 6, color: C.Color.fromCssColorString('#bdf6ff'), outlineColor: C.Color.fromCssColorString('#46e0ff'), outlineWidth: 3 },
    });
    LS.engine.nodes.filter((n) => n.siteId === site.id).forEach(addNodeLink);
  }
  function addNodeLink(node) {
    const site = LS.engine.sites.find((s) => s.id === node.siteId);
    if (site.rh == null || node.height == null) return;
    const a = [node.lon, node.lat, node.height * M.exag + 4];
    const b = [site.rlon, site.rlat, site.rh * M.exag + 40];
    if (node._link) M.viewer.entities.remove(node._link);
    const positions = arc(a, b, 60, 16);
    const link = node._link = M.viewer.entities.add({
      id: 'link:' + node.id,
      polyline: {
        positions, width: 1.5,
        depthFailMaterial: C.Color.fromCssColorString('#46e0ff').withAlpha(0.25),
        material: new C.PolylineDashMaterialProperty({
          color: node.online ? C.Color.fromCssColorString('#46e0ff').withAlpha(0.8) : C.Color.GRAY.withAlpha(0.5),
          dashLength: 10,
        }),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 9000),
      },
    });
    terrainSafe(positions, 25).then((p) => { if (node._link === link) link.polyline.positions = p; });
  }

  /* ---------------- 센서 노드 ---------------- */
  function nodeColor(node) {
    if (!node.online) return C.Color.fromCssColorString('#6b7a8c');
    let worst = 0;
    for (const k of LS.NODE_TYPES[node.type].ind) {
      const I = LS.INDICATORS[k], v = node.values[k];
      if (v == null) continue;
      if (v >= I.crit) worst = 2; else if (v >= I.warn) worst = Math.max(worst, 1);
    }
    if (worst === 2) return C.Color.fromCssColorString('#dc3c3d');
    if (worst === 1) return C.Color.fromCssColorString('#fbb315');
    return LS.NODE_TYPES[node.type].power === 'self' ? C.Color.fromCssColorString('#7cffc4') : C.Color.fromCssColorString('#46e0ff');
  }
  function addNode(node) {
    const e = M.viewer.entities.add({
      id: 'node:' + node.id,
      position: C.Cartesian3.fromDegrees(node.lon, node.lat, 0),
      point: {
        pixelSize: node.user ? 12 : 9, color: nodeColor(node),
        outlineColor: node.user ? C.Color.fromCssColorString('#ffffff') : C.Color.fromCssColorString('#0a2a66'), outlineWidth: 2,
        heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 22000),
      },
      label: {
        text: `${LS.NODE_TYPES[node.type].short} ${node.label}`, font: '11px sans-serif', pixelOffset: new C.Cartesian2(0, -14),
        fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
        heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 2600),
      },
    });
    M.nodeEnts[node.id] = e;
    addNodeLink(node);
  }
  M.addNode = addNode;
  M.removeNode = (node) => {
    const e = M.nodeEnts[node.id]; if (e) M.viewer.entities.remove(e);
    if (node._link) M.viewer.entities.remove(node._link);
    delete M.nodeEnts[node.id];
  };

  /* ---------------- 강우 효과 (후처리 셰이더) ----------------
   * 강우강도(mm/h)에 비례해 빗줄기 밀도·화면 어둡기·안개를 조절한다.
   * 강도는 프레임마다 목표값으로 서서히 수렴해 비가 자연스럽게 시작·종료된다. */
  const RAIN_FS = `
    uniform sampler2D colorTexture;
    uniform float u_time;
    uniform float u_intensity;
    uniform float u_strength;
    in vec2 v_textureCoordinates;

    float hash(float x) { return fract(sin(x * 133.3) * 13.13); }

    float rainLayer(vec2 uv, float t, float density, float speed, float scale) {
      float v = 1.0 - sin(hash(floor(uv.x * scale)) * 2.0);
      float thr = 0.989 - 0.026 * density;       // 값이 클수록 빗줄기가 드묾
      return clamp(abs(sin(speed * t * v + uv.y * (5.0 / (2.0 + v)))) - thr, 0.0, 1.0) * 20.0 * v;
    }

    void main() {
      vec2 res = czm_viewport.zw;
      vec2 uv = (gl_FragCoord.xy * 2.0 - res) / min(res.x, res.y);
      float a = -0.22;                          // 바람에 기울어진 빗줄기
      uv *= mat2(cos(a), -sin(a), sin(a), cos(a));
      uv *= length(uv + vec2(0.0, 4.9)) * 0.3 + 1.0;

      float far  = rainLayer(uv, u_time, u_intensity, 18.0, 140.0) * 0.4;
      float near = rainLayer(uv * 0.7 + 3.1, u_time, u_intensity, 24.0, 80.0) * 0.8;
      float streak = clamp(far + near, 0.0, 1.0);

      vec4 base = texture(colorTexture, v_textureCoordinates);
      // 비구름에 의한 은은한 어두워짐 + 약간의 청회색 톤
      base.rgb = mix(base.rgb, base.rgb * vec3(0.75, 0.80, 0.87), u_intensity * 0.5 * u_strength);
      vec3 drop = vec3(0.75, 0.84, 0.95);
      out_FragColor = vec4(mix(base.rgb, drop, clamp(streak * 0.34 * u_intensity * u_strength, 0.0, 1.0)), base.a);
    }`;

  const rainFx = { target: 0, cur: 0 };
  function addRainEffect() {
    const scene = M.viewer.scene;
    const stage = new C.PostProcessStage({
      name: 'ls_rain',
      fragmentShader: RAIN_FS,
      uniforms: { u_time: () => now(), u_intensity: () => rainFx.cur, u_strength: () => (window.LS_CONFIG && LS_CONFIG.rainStrength) ?? 1 },
    });
    stage.enabled = false;
    scene.postProcessStages.add(stage);
    const fog0 = scene.fog.density;
    let last = now();
    scene.preRender.addEventListener(() => {
      // 프레임률과 무관하게 약 1.5초 시정수로 수렴
      const t = now(), dt = Math.min(0.5, t - last); last = t;
      rainFx.cur += (rainFx.target - rainFx.cur) * (1 - Math.exp(-dt / 1.5));
      if (Math.abs(rainFx.cur - rainFx.target) < 0.002) rainFx.cur = rainFx.target;
      stage.enabled = rainFx.cur > 0.01;
      scene.fog.density = fog0 + rainFx.cur * 0.00022;
    });
  }
  /* mm/h → 효과 강도 (0~1). 2mm/h 미만은 효과 없음, 50mm/h 이상은 최대 */
  M.setRain = (mmPerHour) => {
    rainFx.target = mmPerHour < 2 ? 0 : Math.min(1, 0.25 + (mmPerHour - 2) / 64);
  };
  M.rainIntensity = () => rainFx.cur;

  /* ---------------- 카메라 ---------------- */
  /* 구역 중심 공전(orbit): 선택한 구역을 화면 가운데 두고 카메라가 천천히 회전한다.
   * 사용자가 마우스로 지도를 만지면 공전을 멈추고 그 자리에서 자유 조작으로 넘어간다. */
  const ORBIT_SPEED = C.Math.toRadians(6);      // 초당 6° (한 바퀴 60초)
  let orbit = null;
  function stopOrbit() {
    if (!orbit) return;
    orbit = null;
    M.viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);   // 고정 해제 (카메라 위치는 유지)
  }
  M.stopOrbit = stopOrbit;
  M.isOrbiting = () => !!orbit;
  function initOrbit() {
    const v = M.viewer;
    let last = now();
    v.scene.preRender.addEventListener(() => {
      const t = now(), dt = Math.min(0.1, t - last); last = t;
      if (orbit) v.camera.rotateRight(ORBIT_SPEED * dt);
    });
    // 사용자 조작이 시작되면 공전 중지
    const cv = v.scene.canvas;
    ['pointerdown', 'wheel', 'touchstart'].forEach((ev) => cv.addEventListener(ev, () => {
      if (orbit) { stopOrbit(); M.onOrbitStop && M.onOrbitStop(); }
    }, { passive: true }));
  }

  M.home = function (duration = 2.5) {
    stopOrbit();
    M.viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(LS.REGION.home.lon, LS.REGION.home.lat, LS.REGION.home.height),
      orientation: { heading: C.Math.toRadians(LS.REGION.home.heading), pitch: C.Math.toRadians(LS.REGION.home.pitch), roll: 0 },
      duration,
    });
  };
  M.flyToSite = async function (site) {
    stopOrbit();
    const cam = M.viewer.camera;
    // 지형 높이를 아직 모르면 먼저 조회 (임시값으로 공전 중심을 잡으면 땅속을 보게 됨)
    if (site.h == null) {
      const req = (M._flyReq = (M._flyReq || 0) + 1);
      site.h = (await M.sample([[site.lon, site.lat]]))[0];
      if (req !== M._flyReq) return;   // 기다리는 사이 다른 구역을 눌렀으면 취소
    }
    M._flyReq = (M._flyReq || 0) + 1;
    const center = C.Cartesian3.fromDegrees(site.lon, site.lat, site.h * M.exag + 120);
    const pitch = C.Math.toRadians(-30), range = 2800;
    cam.flyToBoundingSphere(new C.BoundingSphere(center, 400), {
      offset: new C.HeadingPitchRange(cam.heading, pitch, range), duration: 1.8,
      complete: () => {
        // 회전은 기본 꺼짐 (config.js의 siteOrbit: true 로 켜면 구역 중심을 천천히 공전)
        if (!(window.LS_CONFIG || {}).siteOrbit) return;
        cam.lookAt(center, new C.HeadingPitchRange(cam.heading, pitch, range));
        orbit = { siteId: site.id };
      },
    });
  };
  M.flyToLonLat = function (lon, lat, range = 9000) {
    stopOrbit();
    M.viewer.camera.flyToBoundingSphere(new C.BoundingSphere(C.Cartesian3.fromDegrees(lon, lat, 0), 500), {
      offset: new C.HeadingPitchRange(0, C.Math.toRadians(-45), range), duration: 2.2,
    });
  };

  /* ---------------- 지진 연출 ---------------- */
  M.quake = function (q) {
    const v = M.viewer, t0 = now(), ents = [];
    if (q.main) {
      // 먼바다 진앙 → 한라산까지 거리선, 그리고 둘이 함께 보이도록 카메라 이동
      const R = LS.REGION, km = LS.distKm(q.lon, q.lat, R.lon, R.lat);
      ents.push(v.entities.add({
        polyline: {
          positions: C.Cartesian3.fromDegreesArrayHeights([q.lon, q.lat, 500, R.lon, R.lat, 3000]), width: 2,
          material: new C.PolylineDashMaterialProperty({ color: C.Color.fromCssColorString('#ff8a8a'), dashLength: 18 }),
        },
      }));
      ents.push(v.entities.add({
        position: C.Cartesian3.fromDegrees((q.lon + R.lon) / 2, (q.lat + R.lat) / 2, 2500),
        label: {
          text: `진앙 거리 ${km.toFixed(0)} km`, font: '600 13px sans-serif', fillColor: C.Color.fromCssColorString('#ffd6d6'),
          showBackground: true, backgroundColor: C.Color.fromCssColorString('rgba(90,10,14,0.8)'), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
      // 화면 중앙(좌우 패널·하단 로그 사이)에 둘 다 들어오도록: 중심을 진앙 쪽으로 약간 옮기고 넉넉히 멀리서 본다
      const mid = C.Cartesian3.fromDegrees(R.lon * 0.35 + q.lon * 0.65, R.lat * 0.35 + q.lat * 0.65, 0);
      stopOrbit();
      v.camera.flyToBoundingSphere(new C.BoundingSphere(mid, 1000), {
        offset: new C.HeadingPitchRange(0, C.Math.toRadians(-62), km * 1000 * 3.6 + 30000), duration: 2.0,
      });
    }
    ents.push(v.entities.add({
      position: C.Cartesian3.fromDegrees(q.lon, q.lat, 120),
      billboard: { image: ICONS.quake, scale: q.main ? 0.9 : 0.6, heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: `${q.main ? '진앙' : '여진'} 규모 ${q.M.toFixed(1)}`, font: '600 13px sans-serif', pixelOffset: new C.Cartesian2(0, -28),
        fillColor: C.Color.fromCssColorString('#ffd6d6'), showBackground: true, backgroundColor: C.Color.fromCssColorString('rgba(90,10,14,0.85)'),
        heightReference: C.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }));
    // 지진파 링 3겹 (미터 단위 빌보드 — 지면 타원보다 훨씬 가벼움)
    const red = C.Color.fromCssColorString('#ff5a5a');
    for (let k = 0; k < 3; k++) {
      const ph = () => (((now() - t0) / 4 + k / 3) % 1);
      const size = new C.CallbackProperty(() => 400 + ph() * (q.M * 8000), false);
      ents.push(v.entities.add({
        position: C.Cartesian3.fromDegrees(q.lon, q.lat, 50),
        billboard: {
          image: ICONS.ring, sizeInMeters: true, width: size, height: size,
          color: new C.CallbackProperty(() => red.withAlpha(0.85 * (1 - ph())), false),
        },
      }));
    }
    // 화면 흔들림
    const cam = v.camera; let n = 0;
    M._quakeEnts = (M._quakeEnts || []).concat(ents);
    const shake = setInterval(() => {
      const a = (q.M / 6) * 0.0018 * (1 - n / 20);
      cam.lookLeft((Math.random() - 0.5) * a); cam.lookUp((Math.random() - 0.5) * a);
      if (++n >= 20) clearInterval(shake);
    }, 40);
    (M._shakes = M._shakes || []).push(shake);
    setTimeout(() => ents.forEach((e) => v.entities.remove(e)), q.main ? 40000 : 15000);
  };
  M.clearQuakes = function () {
    (M._quakeEnts || []).forEach((e) => M.viewer.entities.remove(e));
    (M._shakes || []).forEach(clearInterval);
    M._quakeEnts = []; M._shakes = [];
  };

  /* ---------------- 낙석 연출 ---------------- */
  M.rockfall = function (site) {
    const v = M.viewer, t0 = now(), dur = 2.6;
    const ang = Math.random() * Math.PI * 2;
    const [la, lb] = LS.offset(site.lon, site.lat, Math.cos(ang) * 160, Math.sin(ang) * 160);
    const [ea, eb] = LS.offset(site.lon, site.lat, -Math.cos(ang) * 60, -Math.sin(ang) * 60);
    const rocks = [];
    for (let k = 0; k < 5; k++) {
      const jx = (Math.random() - 0.5) * 40, jy = (Math.random() - 0.5) * 40, delay = k * 0.15;
      rocks.push(v.entities.add({
        position: new C.CallbackProperty(() => {
          const f = Math.min(1, Math.max(0, (now() - t0 - delay) / dur));
          const [lo, lt] = LS.offset(la + (ea - la) * f, lb + (eb - lb) * f, jx, jy);
          const bounce = Math.abs(Math.sin(f * Math.PI * 3)) * 30 * (1 - f);
          return P(lo, lt, site.h, 6 + bounce);
        }, false),
        point: { pixelSize: 9 + Math.random() * 6, color: C.Color.fromCssColorString('#c9b79c'), outlineColor: C.Color.fromCssColorString('#3a2a1a'), outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      }));
    }
    const orange = C.Color.fromCssColorString('#ff8a3d');
    const fsize = new C.CallbackProperty(() => 80 + (now() - t0) * 80, false);
    const flash = v.entities.add({
      position: P(ea, eb, site.h, 10),
      billboard: {
        image: ICONS.ring, sizeInMeters: true, width: fsize, height: fsize,
        color: new C.CallbackProperty(() => orange.withAlpha(Math.max(0, 0.9 - (now() - t0) / 6)), false),
      },
    });
    setTimeout(() => { rocks.forEach((e) => v.entities.remove(e)); v.entities.remove(flash); }, 6500);
  };

  /* ---------------- 입력 (선택 · 센서 설치) ---------------- */
  function groundAt(screenPos) {
    const scene = M.viewer.scene;
    let cart = scene.pickPositionSupported ? scene.pickPosition(screenPos) : null;
    if (!C.defined(cart)) {
      const ray = M.viewer.camera.getPickRay(screenPos);
      cart = scene.globe.pick(ray, scene);
    }
    if (!C.defined(cart)) return null;
    const c = C.Cartographic.fromCartesian(cart);
    return { lon: C.Math.toDegrees(c.longitude), lat: C.Math.toDegrees(c.latitude), height: c.height / M.exag };
  }
  M.slopeAt = async function (lon, lat) {
    const d = 20;
    const pts = [[lon, lat], LS.offset(lon, lat, d, 0), LS.offset(lon, lat, -d, 0), LS.offset(lon, lat, 0, d), LS.offset(lon, lat, 0, -d)];
    const h = await M.sample(pts);
    const dzdx = (h[1] - h[2]) / (2 * d), dzdy = (h[3] - h[4]) / (2 * d);
    return { slope: Math.atan(Math.hypot(dzdx, dzdy)) * 180 / Math.PI, height: h[0] };
  };

  function bindInput() {
    const h = new C.ScreenSpaceEventHandler(M.viewer.scene.canvas);
    let preview = null;
    h.setInputAction((e) => {
      if (M.installType) {
        const g = groundAt(e.position);
        if (g && M.onInstall) M.onInstall(g);
        return;
      }
      const picked = M.viewer.scene.pick(e.position);
      if (C.defined(picked) && picked.id && typeof picked.id.id === 'string' && M.onPick) M.onPick(picked.id.id);
    }, C.ScreenSpaceEventType.LEFT_CLICK);

    h.setInputAction((e) => {
      const tipEl = document.getElementById('tooltip');
      if (M.installType) {
        const g = groundAt(e.endPosition);
        if (!g) return;
        if (!preview) {
          preview = M.viewer.entities.add({
            position: C.Cartesian3.fromDegrees(g.lon, g.lat, 0),
            point: { pixelSize: 14, color: C.Color.fromCssColorString('#46e0ff').withAlpha(0.6), outlineColor: C.Color.WHITE, outlineWidth: 2, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
          });
        }
        preview.position = C.Cartesian3.fromDegrees(g.lon, g.lat, 0);
        const near = nearestSite(g.lon, g.lat);
        LS.charts.showTip(e.endPosition.x, e.endPosition.y + 80,
          `<b>${LS.NODE_TYPES[M.installType].name}</b> 설치 위치<br><span class="mut">표고 약 ${g.height.toFixed(0)} m · ${near.km <= 1.2 ? `${near.site.name}에 편입` : `가장 가까운 구역 ${near.km.toFixed(1)} km → 신규 감시구역 개설`}</span>`);
        return;
      }
      if (preview) { M.viewer.entities.remove(preview); preview = null; }
      const picked = M.viewer.scene.pick(e.endPosition);
      const id = C.defined(picked) && picked.id && typeof picked.id.id === 'string' ? picked.id.id : null;
      M.viewer.scene.canvas.style.cursor = id && /^(site|node|beam|zone|shelter|rep|cctv|cctvmast):/.test(id) ? 'pointer' : '';
      if (id && M.onHover) M.onHover(id, e.endPosition); else if (tipEl && tipEl.dataset.src === 'map') { LS.charts.hideTip(); tipEl.dataset.src = ''; }
    }, C.ScreenSpaceEventType.MOUSE_MOVE);
    M.clearPreview = () => { if (preview) { M.viewer.entities.remove(preview); preview = null; } LS.charts.hideTip(); };
  }
  function nearestSite(lon, lat) {
    let site = null, km = Infinity;
    for (const s of LS.engine.sites) { const d = LS.distKm(lon, lat, s.lon, s.lat); if (d < km) { km = d; site = s; } }
    return { site, km };
  }
})();
