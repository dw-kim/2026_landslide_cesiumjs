/* =========================================================================
 * cctv.js — CCTV 지도 아이콘 · 시야 표시 · 실시간 영상 팝업 (WebRTC/WHEP)
 *
 *   카메라(RTSP) → MediaMTX(yarn cctv) → WebRTC → 이 화면
 *   목록·상태: /api/cctv (server.js가 cctv/cameras.json + MediaMTX 상태를 합쳐 제공)
 * ========================================================================= */
(function () {
  const C = Cesium;
  const M = LS.map;
  const K = { cams: [], server: 'down', webrtcPort: 8889, wins: new Map(), log: () => {} };
  LS.cctv = K;

  const STATUS = {
    live: { color: '#46e0ff', text: '실시간', cls: 'live' },
    idle: { color: '#8fb3d6', text: '대기 (요청 시 연결)', cls: 'idle' },
    down: { color: '#6b7f99', text: '영상 없음', cls: 'down' },
  };
  const MAX_WINS = 4;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');

  /* ---------------- 아이콘 ---------------- */
  const ICON = {};
  function camIcon(color) {
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const g = c.getContext('2d');
    g.beginPath(); g.arc(24, 24, 19, 0, Math.PI * 2); g.fillStyle = 'rgba(4,20,45,0.92)'; g.fill();
    g.lineWidth = 3; g.strokeStyle = color; g.stroke();
    // 카메라 몸체 + 렌즈 후드
    g.fillStyle = color;
    g.beginPath(); g.roundRect(11, 18, 18, 12, 2); g.fill();
    g.beginPath(); g.moveTo(29, 21); g.lineTo(37, 17); g.lineTo(37, 31); g.lineTo(29, 27); g.closePath(); g.fill();
    g.fillStyle = 'rgba(4,20,45,0.9)'; g.beginPath(); g.arc(17, 24, 2.6, 0, Math.PI * 2); g.fill();
    return c;
  }

  /* ---------------- 지도 표시 ---------------- */
  const ICON_H = 70;   // 아이콘이 지면 위로 떠 있는 높이(m)
  function wedge(cam) {
    const pts = [cam.lon, cam.lat];
    const kx = 111320 * Math.cos(cam.lat * Math.PI / 180), ky = 110940;
    const n = 12;
    for (let i = 0; i <= n; i++) {
      const a = (cam.heading - cam.fov / 2 + (cam.fov * i) / n) * Math.PI / 180;
      pts.push(cam.lon + (cam.range * Math.sin(a)) / kx, cam.lat + (cam.range * Math.cos(a)) / ky);
    }
    return pts;
  }
  async function addCam(cam) {
    const v = M.viewer;
    await M.terrainReady;
    // 시야 테두리: 카메라 → 호 → 카메라. 지형 과장 때문에 clampToGround 선은 묻히므로
    // 지형 높이를 샘플링해 지면 위로 살짝 띄운다 (map.js 탐방로와 같은 방식)
    const w = wedge(cam), outline = [];
    const ring = [];
    for (let i = 0; i < w.length; i += 2) ring.push([w[i], w[i + 1]]);
    ring.push(ring[0]);
    for (let i = 0; i < ring.length - 1; i++) {
      const [a, b] = [ring[i], ring[i + 1]];
      const steps = i === 0 || i === ring.length - 2 ? 10 : 1;   // 반지름 변은 촘촘히
      for (let k = 0; k < steps; k++) outline.push([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
    }
    outline.push(ring[ring.length - 1]);
    const hs = await M.sample([[cam.lon, cam.lat], ...outline]);
    const ground = (hs[0] || 0) * M.exag;
    const top = C.Cartesian3.fromDegrees(cam.lon, cam.lat, ground + ICON_H);
    const ents = [];
    // 시야 부채꼴 (지면)
    ents.push(v.entities.add({
      id: 'cctvfov:' + cam.id,
      polygon: {
        hierarchy: C.Cartesian3.fromDegreesArray(w),
        material: C.Color.fromCssColorString('#46e0ff').withAlpha(0.2),
        classificationType: C.ClassificationType.TERRAIN,
      },
    }));
    ents.push(v.entities.add({
      id: 'cctvfovline:' + cam.id,
      polyline: {
        positions: outline.map(([lon, lat], i) => C.Cartesian3.fromDegrees(lon, lat, (hs[i + 1] || 0) * M.exag + 6)), width: 2,
        material: C.Color.fromCssColorString('#46e0ff').withAlpha(0.85),
        depthFailMaterial: C.Color.fromCssColorString('#46e0ff').withAlpha(0.25),
      },
    }));
    // 기둥 + 아이콘
    ents.push(v.entities.add({
      id: 'cctvmast:' + cam.id,
      polyline: {
        positions: [C.Cartesian3.fromDegrees(cam.lon, cam.lat, ground - 5), top], width: 2,
        material: C.Color.fromCssColorString('#46e0ff').withAlpha(0.6),
      },
    }));
    ents.push(v.entities.add({
      id: 'cctv:' + cam.id, position: top,
      billboard: {
        image: ICON[cam.status], scale: 0.72, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance: new C.NearFarScalar(1500, 1.15, 60000, 0.6),
      },
      label: {
        text: cam.name.replace(/\s*CCTV$/, ''), font: '600 11px sans-serif', fillColor: C.Color.fromCssColorString('#cfeaff'),
        showBackground: true, backgroundColor: C.Color.fromCssColorString('rgba(4,20,45,0.75)'), backgroundPadding: new C.Cartesian2(6, 3),
        pixelOffset: new C.Cartesian2(0, -24), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 14000),
      },
    }));
    cam.ents = ents;
  }
  function setStatus(cam, status) {
    if (cam.status === status) return;
    cam.status = status;
    const e = cam.ents && cam.ents[3];
    if (e) e.billboard.image = ICON[status];
    const w = K.wins.get(cam.id); if (w) w.render();
  }

  /* ---------------- 목록·상태 갱신 ---------------- */
  async function fetchList() {
    const r = await fetch('api/cctv', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function poll() {
    let j;
    try { j = await fetchList(); } catch { return; }
    const was = K.server;
    K.server = j.server;
    j.cameras.forEach((c) => { const cam = K.cams.find((x) => x.id === c.id); if (cam) { cam.readers = c.readers; setStatus(cam, c.status); } });
    if (was !== j.server) {
      if (j.server === 'up') K.log('CCTV', `영상 서버 연결 · 실시간 ${K.cams.filter((c) => c.status === 'live').length}/${K.cams.length}대`, '#46e0ff');
      else K.log('CCTV', '영상 서버(MediaMTX) 응답 없음 — 영상 PC에서 "yarn cctv" 실행 여부를 확인하세요', '#fbb315');
    }
  }

  K.init = async function ({ log } = {}) {
    if (log) K.log = log;
    Object.keys(STATUS).forEach((k) => { ICON[k] = camIcon(STATUS[k].color); });
    let j;
    try { j = await fetchList(); } catch (e) { console.warn('CCTV 목록을 불러오지 못했습니다', e); return; }
    K.server = j.server;
    K.webrtcPort = j.webrtcPort;
    K.cams = j.cameras.map((c) => ({ ...c }));
    if (!K.cams.length) return;
    K.cams.forEach(addCam);
    K.log('CCTV', `${K.cams.length}대 등록 · ${j.server === 'up'
      ? `실시간 ${K.cams.filter((c) => c.status === 'live').length}대 (지도에서 카메라 아이콘을 누르면 영상이 열립니다)`
      : '영상 서버(MediaMTX) 꺼짐 — "yarn cctv" 로 실행하세요'}`, j.server === 'up' ? '#46e0ff' : '#fbb315');
    setInterval(poll, 8000);
    setInterval(() => K.wins.forEach((w) => w.tick()), 1000);
    hookMap();
  };

  /* ---------------- 지도 상호작용 ---------------- */
  function hookMap() {
    const pick = M.onPick, hover = M.onHover;
    M.onPick = (id) => {
      const [kind, rest] = id.split(/:(.*)/s);
      if (kind === 'cctv' || kind === 'cctvmast') return K.open(rest);
      return pick && pick(id);
    };
    M.onHover = (id, pos) => {
      const [kind, rest] = id.split(/:(.*)/s);
      if (!/^cctv/.test(kind)) return hover && hover(id, pos);
      const cam = K.cams.find((c) => c.id === rest); if (!cam) return;
      const st = STATUS[cam.status];
      const site = cam.site && LS.engine.sites.find((s) => s.id === cam.site);
      LS.charts.showTip(pos.x, pos.y + 70,
        `<b>📹 ${esc(cam.name)}</b> <span style="color:${st.color}">● ${st.text}</span><br>` +
        `<span class="mut">${site ? `감시 대상: ${esc(site.name)} · ` : ''}방위 ${cam.heading}° · 화각 ${cam.fov}°${kind === 'cctv' || kind === 'cctvmast' ? '<br>클릭하면 실시간 영상이 열립니다' : ''}</span>`);
      document.getElementById('tooltip').dataset.src = 'map';
    };
  }

  /* ---------------- WebRTC(WHEP) 재생기 ----------------
   * MediaMTX의 WHEP 주소로 SDP offer를 보내고 answer를 받아 연결. 끊기면 자동 재연결 */
  function whepUrl(cam) {
    const base = (window.LS_CONFIG || {}).cctvBase || `${location.protocol}//${location.hostname}:${K.webrtcPort}`;
    return `${base.replace(/\/$/, '')}/${encodeURIComponent(cam.id)}/whep`;
  }
  function Player(video, url, onState) {
    let pc = null, session = null, retryT = null, closed = false, tries = 0;
    const p = { pc: () => pc };
    const cleanup = () => {
      clearTimeout(retryT);
      if (session) { fetch(session, { method: 'DELETE' }).catch(() => {}); session = null; }
      if (pc) { pc.ontrack = pc.onconnectionstatechange = null; pc.close(); pc = null; }
    };
    const retry = (state, ms) => {
      if (closed) return;
      cleanup();
      onState(state);
      tries++;
      retryT = setTimeout(connect, ms ?? Math.min(2000 * tries, 10000));
    };
    async function connect() {
      if (closed) return;
      cleanup();
      onState('connecting');
      const my = pc = new RTCPeerConnection();
      my.addTransceiver('video', { direction: 'recvonly' });
      my.ontrack = (e) => { video.srcObject = e.streams[0] || new MediaStream([e.track]); };
      let dropT = null;
      my.onconnectionstatechange = () => {
        if (my !== pc) return;
        const s = my.connectionState;
        clearTimeout(dropT);
        if (s === 'connected') tries = 0;
        else if (s === 'failed') retry('lost');
        else if (s === 'disconnected') dropT = setTimeout(() => my === pc && my.connectionState !== 'connected' && retry('lost'), 4000);
      };
      try {
        await my.setLocalDescription(await my.createOffer());
        // 후보 수집 완료까지 잠깐 기다림 (같은 네트워크라 STUN 없이 host 후보로 충분)
        await new Promise((res) => {
          if (my.iceGatheringState === 'complete') return res();
          const t = setTimeout(res, 1500);
          my.addEventListener('icegatheringstatechange', () => { if (my.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
        });
        if (my !== pc) return;
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: my.localDescription.sdp });
        if (my !== pc) return;
        if (r.status === 404) return retry('nostream');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const loc = r.headers.get('Location');
        if (loc) session = new URL(loc, url).href;
        await my.setRemoteDescription({ type: 'answer', sdp: await r.text() });
      } catch (e) {
        if (my === pc) retry(e instanceof TypeError ? 'down' : 'lost');
      }
    }
    p.close = () => { closed = true; cleanup(); video.srcObject = null; };
    p.reconnect = () => { tries = 0; connect(); };
    connect();
    return p;
  }

  /* ---------------- 영상 팝업 창 ---------------- */
  const MSG = {
    connecting: '영상 연결 중…',
    nostream: '카메라 영상이 들어오지 않습니다<br><small>카메라 전원·네트워크 또는 RTSP 주소를 확인하세요 · 자동 재시도 중</small>',
    lost: '영상 연결이 끊겼습니다<br><small>자동 재연결 중…</small>',
    down: '영상 서버(MediaMTX)에 연결할 수 없습니다<br><small>영상 PC에서 <code>yarn cctv</code> 실행 여부를 확인하세요 · 자동 재시도 중</small>',
  };

  K.open = function (id) {
    const cam = K.cams.find((c) => c.id === id); if (!cam) return;
    const old = K.wins.get(id);
    if (old) { old.front(); old.el.classList.remove('flash'); void old.el.offsetWidth; old.el.classList.add('flash'); return; }
    if (K.wins.size >= MAX_WINS) K.wins.values().next().value.close();

    const el = document.createElement('div');
    el.className = 'cctv-win panel';
    el.innerHTML = `
      <header class="cw-head">
        <span class="cw-dot"></span>
        <b class="cw-name">${esc(cam.name)}</b>
        <span class="cw-site"></span>
        <span class="cw-btns">
          <button data-act="fly" title="지도에서 카메라 위치로 이동">⌖</button>
          <button data-act="site" title="감시 구역 상세 보기"${cam.site ? '' : ' hidden'}>☰</button>
          <button data-act="max" title="크게 보기">⤢</button>
          <button data-act="close" title="닫기">✕</button>
        </span>
      </header>
      <div class="cw-video">
        <video muted autoplay playsinline></video>
        <div class="cw-osd tl">${esc(cam.id.toUpperCase())}<br>${esc(cam.name)}</div>
        <div class="cw-osd tr"><i class="rec"></i><span class="cw-clock"></span></div>
        <div class="cw-osd bl">${cam.virtual ? 'VIRTUAL CAM · ' : ''}HDG ${String(cam.heading).padStart(3, '0')}° · FOV ${cam.fov}°</div>
        <div class="cw-msg"></div>
      </div>
      <footer class="cw-foot"><span class="cw-stat">WebRTC</span><button class="cw-retry" title="다시 연결">↻</button></footer>`;
    document.body.appendChild(el);

    const $ = (s) => el.querySelector(s);
    const video = $('video');
    const w = { el, cam, state: 'connecting', stats: '' };
    K.wins.set(id, w);

    // 위치: 좌측 패널 오른쪽에서 계단식으로
    const n = [...K.wins.keys()].indexOf(id);
    const colW = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--col-w')) || 360;
    el.style.left = `${colW + 36 + n * 34}px`;
    el.style.top = `${150 + n * 34}px`;

    // 창 순서는 30~33 안에서만 매김 (경보 배너 40·툴팁 50·모달 70보다 항상 아래)
    w.front = () => {
      const others = [...K.wins.values()].filter((x) => x !== w).sort((a, b) => a.el.style.zIndex - b.el.style.zIndex);
      others.forEach((x, i) => { x.el.style.zIndex = 30 + i; });
      el.style.zIndex = 30 + others.length;
    };
    w.front();
    el.addEventListener('pointerdown', w.front);

    w.render = () => {
      const live = w.state === 'live';
      el.dataset.state = w.state;
      $('.cw-dot').style.background = live ? '#ff4d4f' : STATUS[cam.status].color;
      const m = $('.cw-msg');
      m.innerHTML = live ? '' : MSG[w.state] || '';
      m.hidden = live;
      const site = cam.site && LS.engine.sites.find((s) => s.id === cam.site);
      if (site) {
        const L = site.risk.level;
        $('.cw-site').innerHTML = `<span class="cw-lv" style="--c:${L.color}">${L.icon || '●'} ${L.name}</span>`;
        $('.cw-site').title = `${site.name} 현재 위험 등급`;
      }
    };
    w.tick = async () => {
      const d = new Date();
      $('.cw-clock').textContent = `REC ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      w.render();
      const pc = w.player.pc();
      if (!pc || w.state !== 'live' || Date.now() - (w.statAt || 0) < 1900) return;
      w.statAt = Date.now();
      try {
        const st = await pc.getStats();
        let inb = null, rtt = null;
        st.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') inb = r;
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime;
        });
        if (!inb) return;
        const kbps = w.lastBytes != null ? ((inb.bytesReceived - w.lastBytes) * 8) / ((inb.timestamp - w.lastTs) || 1) : null;
        w.lastBytes = inb.bytesReceived; w.lastTs = inb.timestamp;
        $('.cw-stat').textContent = ['WebRTC',
          inb.frameWidth ? `${inb.frameWidth}×${inb.frameHeight}` : null,
          inb.framesPerSecond ? `${Math.round(inb.framesPerSecond)}fps` : null,
          kbps != null ? `${(kbps / 1000).toFixed(1)} Mbps` : null,
          rtt != null ? `RTT ${Math.round(rtt * 1000)}ms` : null].filter(Boolean).join(' · ');
      } catch { /* 연결 종료 중 */ }
    };

    w.player = Player(video, whepUrl(cam), (s) => {
      w.state = s;
      if (s !== 'live') $('.cw-stat').textContent = 'WebRTC · ' + ({ connecting: '연결 중', nostream: '영상 없음', lost: '재연결 중', down: '서버 응답 없음' }[s] || s);
      w.render();
    });
    video.addEventListener('playing', () => { w.state = 'live'; w.render(); });
    video.addEventListener('waiting', () => { if (w.state === 'live') { w.state = 'connecting'; w.render(); } });

    w.close = () => {
      w.player.close();
      el.remove();
      K.wins.delete(id);
      highlight(cam, false);
    };
    el.querySelector('.cw-btns').addEventListener('click', (e) => {
      const act = e.target.closest('button') && e.target.closest('button').dataset.act;
      if (act === 'close') w.close();
      else if (act === 'max') el.classList.toggle('max');
      else if (act === 'fly') M.flyToLonLat(cam.lon, cam.lat, 2500);
      else if (act === 'site' && M.onPick) M.onPick('site:' + cam.site);
    });
    $('.cw-retry').onclick = () => w.player.reconnect();
    $('.cw-video').ondblclick = () => el.classList.toggle('max');

    // 제목 줄을 끌어 이동
    const head = $('.cw-head');
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || el.classList.contains('max')) return;
      const sx = e.clientX - el.offsetLeft, sy = e.clientY - el.offsetTop;
      head.setPointerCapture(e.pointerId);
      const move = (ev) => {
        el.style.left = `${Math.max(0, Math.min(innerWidth - 120, ev.clientX - sx))}px`;
        el.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - sy))}px`;
      };
      const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
    });

    highlight(cam, true);
    w.tick();
  };

  // 영상을 보고 있는 카메라는 아이콘을 키워 지도에서 구분
  function highlight(cam, on) {
    const e = cam.ents && cam.ents[3];
    if (e) e.billboard.scale = on ? 1.0 : 0.72;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !K.wins.size) return;
    if (!document.getElementById('modal').hidden || M.installType) return;   // 모달·센서 설치 취소가 우선
    const top = [...K.wins.values()].sort((a, b) => b.el.style.zIndex - a.el.style.zIndex)[0];
    if (top.el.classList.contains('max')) top.el.classList.remove('max'); else top.close();
  });
})();
