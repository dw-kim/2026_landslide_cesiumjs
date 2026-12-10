/* =========================================================================
 * engine.js — 계측 시뮬레이션 · 복합 위험도 판정 · 6시간 예보
 *
 *  사면 상태(st)는 강우 → 토양수분 → 간극수압/지하수위 → 안전율(FS) → 변위
 *  순서로 전파되는 단순화된 물리 모델로 갱신된다. 지진은 지진동(PGA)으로
 *  절리를 약화(weak)시키고, 약화된 사면은 이후 강우·여진에 더 취약해진다.
 *  실제 운영 시에는 tick()의 시뮬레이션 대신 수신 계측값을 nodes[].values에
 *  넣으면 판정·예보·경보 로직은 그대로 동작한다.
 * ========================================================================= */
(function () {
  const { clamp } = LS;
  const bus = new EventTarget();
  const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

  /* 결정적 난수 (재현 가능한 데모) */
  let seed = 20261210;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

  const E = {
    bus, emit,
    simTime: new Date(),
    speed: 10,            // 실시간 1초당 시뮬레이션 분
    paused: false,
    rainEvents: [],       // {start(ms), dur(min), peak(mm/h)}
    quakes: [],           // {t(ms), M, lon, lat, main, applied}
    nodes: [],
    sites: LS.SITES,
    userZoneSeq: 0,
  };
  LS.engine = E;

  /* ------------------------------------------------------------------ 초기화 */
  function initState(site) {
    site.st = {
      rain: 0, cum: 8 + rnd() * 20, moisture: 22 + rnd() * 2, pore: 4, gw: 0,
      disp: 0, tilt: 0, accel: 0.6, ae: 5, temp: 0, piezo: 2,
      pga: 0, weak: 0, quakePore: 0, rockBurst: 0, v: 0, fs: site.fs0,
    };
    site.hold = null;      // {score, reason, until}
    site.history = [];     // {t, score, values}
    site.values = {};
    site.missing = [];
    site.risk = { score: 0, level: LS.LEVELS[0], cats: {}, notes: [] };
    site.forecast = [];
    site.rockfalls = 0;
    site.closed = false;
    site.evacuated = false;
  }

  function addNode(site, type, lon, lat, opts = {}) {
    const n = E.nodes.filter((x) => x.siteId === site.id && x.type === type).length + 1;
    const node = {
      id: `${site.id}-${type}-${n}`,
      label: `${type}-${n}`,
      siteId: site.id, type, lon, lat,
      user: !!opts.user,
      slope: opts.slope ?? null,
      height: opts.height ?? null,
      bias: (rnd() - 0.5) * 0.2,
      battery: LS.NODE_TYPES[type].power === 'self' ? null : 70 + rnd() * 30,
      rssi: -70 - rnd() * 25,
      online: true,
      packets: 0,
      lastRx: null,
      values: {},
      installedAt: new Date(E.simTime),
    };
    // 경사가 급한 곳에 설치된 변위·진동 센서일수록 응답이 크게 나타나도록 가중
    node.gain = node.slope != null ? clamp(0.6 + node.slope / 60, 0.6, 1.5) : 1;
    E.nodes.push(node);
    return node;
  }

  E.init = function () {
    E.sites.forEach((site) => {
      initState(site);
      [site.rlon, site.rlat] = LS.offset(site.lon, site.lat, site.repeater.e, site.repeater.n);
      LS.NODE_LAYOUT.forEach((p) => {
        const [lon, lat] = LS.offset(site.lon, site.lat, p.e, p.n);
        addNode(site, p.t, lon, lat);
      });
    });
    // 초기 이력 채우기 (최근 12시간, 맑음)
    const start = E.simTime.getTime() - 12 * 3600e3;
    for (let k = 0; k <= 72; k++) {
      const t = new Date(start + k * 10 * 60e3);
      E.sites.forEach((s) => { stepSite(s, s.st, 10, rainAt(s, t, true), true); sampleNodes(s, t, false); evaluate(s, t, false); });
    }
    E.sites.forEach((s) => { s.history = s.history.slice(-144); });
    E.runForecast();
  };

  /* ------------------------------------------------------------------ 강우장 */
  function rainAt(site, t, noiseFree) {
    const ms = t.getTime();
    let r = 0;
    for (const ev of E.rainEvents) {
      const x = (ms - ev.start) / (ev.dur * 60e3);
      if (x >= 0 && x <= 1) r += ev.peak * Math.sin(Math.PI * x) ** 0.8;
    }
    r *= site.rainFactor;
    if (!noiseFree && r > 0) r = Math.max(0, r * (1 + gauss() * 0.15));
    return r;
  }
  E.rainAt = rainAt;

  /* ------------------------------------------------------------------ 사면 물리 모델 */
  function stepSite(site, st, dtTotal, rainNow, deterministic) {
    let left = dtTotal;
    while (left > 0) {
      const dt = Math.min(5, left); left -= dt;
      st.rain = rainNow;
      st.cum += rainNow * dt / 60 - st.cum * dt / 1440;
      const mt = Math.min(48, 22 + 0.11 * st.cum);
      st.moisture += (mt - st.moisture) * (1 - Math.exp(-dt / 90));
      const pt = 4 + Math.max(0, st.moisture - 26) * 1.25 + st.quakePore;
      st.pore += (pt - st.pore) * (1 - Math.exp(-dt / 60));
      st.quakePore *= Math.exp(-dt / 240);
      const gt = Math.min(3.5, st.cum * 0.012);
      st.gw += (gt - st.gw) * (1 - Math.exp(-dt / 240));
      st.pga *= Math.exp(-dt / 2);
      st.weak *= Math.exp(-dt / (60 * 24 * 5));
      st.rockBurst *= Math.exp(-dt / 10);

      // 안전율(Factor of Safety) 근사
      // 토사사면은 수압에, 암반사면은 절리 약화에 더 민감
      const kw = site.type === 'soil' ? 1 : 0.5, kr = site.type === 'soil' ? 0.28 : 0.42;
      const fs = site.fs0
        - 0.35 * kw * clamp((st.pore - 4) / 21)
        - 0.15 * kw * clamp(st.gw / 2.5)
        - kr * st.weak * (1 + clamp(st.rain / 30))
        - 0.0035 * st.pga;
      st.fs = fs;
      const d = Math.max(0, 1.12 - fs);
      st.v = 70 * Math.pow(d, 1.5);                    // 변위 속도 mm/h
      st.disp += st.v * dt / 60;
      st.tilt = st.disp * 0.032;
      st.ae = 4 + st.v * 14 + st.pga * 1.6 + st.rockBurst;
      st.temp = Math.min(1.6, st.v * 0.06 + st.disp * 0.003);
      st.piezo = 1.5 + st.v * 4.5 + st.pga * 0.7 + st.rockBurst * 0.3;
      st.accel = 0.6 + st.pga;

      // 암반·탐방로: 낙석 발생 확률 (절리 약화 + 강우 + 지진동)
      if (!deterministic && site.type !== 'soil') {
        const rate = 0.002 + 1.4 * st.weak * st.weak * (1 + st.rain / 20) + (st.pga > 40 ? 2.5 : 0);
        if (rnd() < 1 - Math.exp(-rate * dt / 60)) {
          st.rockBurst += 120 + rnd() * 120;
          st.disp += 1 + rnd() * 3;
          site.rockfalls++;
          emit('rockfall', { site });
        }
      }
    }
  }

  /* ------------------------------------------------------------------ 노드 계측 · 통신 */
  function sampleNodes(site, t, comm = true) {
    const st = site.st;
    const nodes = E.nodes.filter((n) => n.siteId === site.id);
    for (const n of nodes) {
      if (comm) {
        const T = LS.NODE_TYPES[n.type];
        if (T.power === 'battery') n.battery = Math.max(0, n.battery - 0.004 * E.speed / 10);
        if (T.power === 'solar') n.battery = clamp(n.battery + (st.rain > 2 ? -0.01 : 0.01), 0, 100);
        n.rssi = clamp(n.rssi + gauss() * 1.5, -115, -55) + (st.rain > 30 ? -0.3 : 0.1);
        const wasOnline = n.online;
        if (n.online && (rnd() < 0.0006 || (n.battery !== null && n.battery < 3))) n.online = false;
        else if (!n.online && rnd() < 0.12 && (n.battery === null || n.battery >= 3)) n.online = true;
        if (wasOnline !== n.online) emit('comm', { node: n, site });
      }
      if (!n.online) continue;
      for (const k of LS.NODE_TYPES[n.type].ind) {
        let v = st[k === 'cumRain' ? 'cum' : k];
        const g = (LS.INDICATORS[k].cat === 'move' || LS.INDICATORS[k].cat === 'vib') ? n.gain : 1;
        v = v * (1 + n.bias * 0.5) * g;
        const span = LS.INDICATORS[k].crit - LS.INDICATORS[k].normal;
        v += gauss() * span * 0.01;
        if (k !== 'temp') v = Math.max(0, v);
        n.values[k] = v;
      }
      n.packets++;
      n.lastRx = new Date(t);
    }
    // 구역 대표값 = 온라인 노드 중 최댓값(보수적 판정)
    const vals = {};
    for (const k of Object.keys(LS.INDICATORS)) {
      const src = nodes.filter((n) => n.online && n.values[k] !== undefined);
      vals[k] = src.length ? Math.max(...src.map((n) => n.values[k])) : null;
    }
    site.values = vals;
    site.missing = Object.keys(vals).filter((k) => vals[k] === null);
  }

  /* ------------------------------------------------------------------ 복합 위험도 판정 */
  function indicatorScore(k, v) {
    const I = LS.INDICATORS[k];
    if (v === null || v === undefined) return null;
    if (v <= I.normal) return 0;
    if (v <= I.warn) return 0.55 * (v - I.normal) / (I.warn - I.normal);
    if (v <= I.crit) return 0.55 + 0.35 * (v - I.warn) / (I.crit - I.warn);
    return 0.9 + 0.1 * Math.min(1, (v - I.crit) / (I.crit - I.normal));
  }
  E.indicatorScore = indicatorScore;

  function computeRisk(site, values, t) {
    const W = LS.WEIGHTS[site.type];
    const cats = {};
    for (const c of Object.keys(LS.CATEGORIES)) cats[c] = { score: null, top: null };
    for (const k of Object.keys(LS.INDICATORS)) {
      const s = indicatorScore(k, values[k]);
      if (s === null) continue;
      const c = cats[LS.INDICATORS[k].cat];
      if (c.score === null || s > c.score) { c.score = s; c.top = k; }
    }
    let wsum = 0, acc = 0;
    const exceeding = [];
    for (const [c, o] of Object.entries(cats)) {
      if (o.score === null) continue;
      wsum += W[c]; acc += W[c] * o.score;
      if (o.score >= 0.55) exceeding.push(o.score);
    }
    const base = wsum ? acc / wsum : 0;
    const notes = [];
    let score = base;
    if (exceeding.length === 1) {
      score = Math.max(base, Math.min(0.62, exceeding[0] * 0.7));
      notes.push('단일 범주만 임계 초과 → 교차 확인 전까지 “주의” 이하로 제한');
    } else if (exceeding.length >= 2) {
      const avg = exceeding.reduce((a, b) => a + b, 0) / exceeding.length;
      score = Math.max(base, 0.5 * base + 0.5 * avg) + 0.05 * (exceeding.length - 2);
      notes.push(`${exceeding.length}개 범주 동시 초과 → 복합 판정 상향`);
    }
    const missingCats = Object.entries(cats).filter(([, o]) => o.score === null).map(([c]) => LS.CATEGORIES[c].name);
    if (missingCats.length) notes.push(`데이터 결측: ${missingCats.join(', ')} (판정에서 제외)`);
    // 지진 후 절리 약화가 남아 있으면 2차 낙석(여진·강우) 위험으로 최소 '주의' 유지
    if (site.type !== 'soil' && site.st.weak >= 0.2) {
      const floor = 0.45 + Math.min(0.15, (site.st.weak - 0.2) * 0.3);
      if (floor > score) { score = floor; notes.unshift(`지진 후 절리 약화 ${Math.round(site.st.weak * 100)}% → 여진·강우 시 2차 낙석 위험`); }
    }
    if (site.hold && t.getTime() < site.hold.until) {
      if (site.hold.score > score) { score = site.hold.score; notes.unshift(site.hold.reason); }
    }
    score = clamp(score, 0, 1);
    return { score, level: LS.levelOf(score), cats, notes, exceeding: exceeding.length };
  }
  E.computeRisk = computeRisk;

  function evaluate(site, t, live = true) {
    const prev = site.risk.level;
    site.risk = computeRisk(site, site.values, t);
    site.history.push({ t: t.getTime(), score: site.risk.score, values: { ...site.values } });
    if (site.history.length > 288) site.history.shift();
    if (live && site.risk.level.key !== prev.key) emit('level', { site, prev, now: site.risk.level });
  }

  /* ------------------------------------------------------------------ 지진 */
  function pgaAt(M, km) {
    return Math.pow(10, 0.5 * M - 1.3 * Math.log10(km + 10) + 1.2);   // gal, 단순 감쇠식
  }
  E.pgaAt = pgaAt;

  E.triggerQuake = function (M, lon, lat, main = true) {
    const q = { t: E.simTime.getTime(), M, lon, lat, main, applied: false, id: 'Q' + Date.now() + Math.floor(rnd() * 1000) };
    E.quakes.push(q);
    applyQuake(q);
    if (main) {
      const n = 3 + Math.floor(rnd() * 4);
      for (let i = 0; i < n; i++) {
        E.quakes.push({
          t: q.t + (10 + rnd() * 360) * 60e3,
          M: Math.max(2.0, M - 1.0 - rnd() * 1.2),
          lon: lon + (rnd() - 0.5) * 0.06, lat: lat + (rnd() - 0.5) * 0.06,
          main: false, applied: false, id: 'A' + i + Date.now(),
        });
      }
      E.quakes.sort((a, b) => a.t - b.t);
    }
    for (const s of E.sites) { sampleNodes(s, E.simTime, false); evaluate(s, E.simTime, true); }
  };

  function applyQuake(q) {
    q.applied = true;
    const impacts = [];
    for (const s of E.sites) {
      const km = LS.distKm(q.lon, q.lat, s.lon, s.lat);
      const amp = s.type === 'soil' ? 1.0 : 1.25;           // 급경사 암반 지형 증폭
      const pga = pgaAt(q.M, km) * amp * (0.85 + rnd() * 0.3);
      s.st.pga = Math.max(s.st.pga, pga);
      s.st.weak = Math.min(1, s.st.weak + Math.max(0, pga - 12) / 150);
      s.st.quakePore += Math.max(0, pga - 30) * 0.05;
      if (pga >= 25 && s.type !== 'soil') {
        // 지진 직후 여진·추가 낙석 위험: 당국 점검 전까지 최소 '경계' 유지
        s.hold = { src: 'quake', score: pga >= 60 ? 0.84 : 0.68, reason: `지진동 ${pga.toFixed(0)} gal 감지 → 안전점검 완료 전 통제 유지`, until: q.t + 6 * 3600e3 };
      } else if (pga >= 40) {
        s.hold = { src: 'quake', score: 0.5, reason: `지진동 ${pga.toFixed(0)} gal → 현장 점검 필요`, until: q.t + 3 * 3600e3 };
      }
      impacts.push({ site: s, km, pga });
    }
    emit('quake', { q, impacts });
  }

  /* ------------------------------------------------------------------ 강우 시나리오 */
  E.addRain = function (peak, durH, delayH = 0) {
    E.rainEvents.push({ start: E.simTime.getTime() + delayH * 3600e3, dur: durH * 60, peak });
    emit('rainScenario', { peak, durH, delayH });
    E.runForecast();
  };

  /* 지진 상황 종료: 남은 여진 취소, 흔들림·지진 영향(절리 약화, 수압 상승) 해제,
   * 지진으로 걸린 등급 유지(hold) 해제. 실제 운영에서는 '당국 안전점검 완료'에 해당한다. */
  E.stopQuake = function () {
    const cancelled = E.quakes.filter((q) => !q.applied).length;
    E.quakes = [];
    for (const s of E.sites) {
      Object.assign(s.st, { pga: 0, quakePore: 0, weak: 0, rockBurst: 0 });
      if (s.hold && s.hold.src === 'quake') s.hold = null;
      sampleNodes(s, E.simTime, false);
      evaluate(s, E.simTime, true);
    }
    emit('quakeStop', { cancelled });
    E.runForecast();
  };
  E.quakeActive = () => E.quakes.some((q) => !q.applied)
    || E.sites.some((s) => s.st.pga > 1 || s.st.weak > 0.02 || (s.hold && s.hold.src === 'quake'));
  E.pendingAftershocks = () => E.quakes.filter((q) => !q.applied).length;

  /* 진행 중·예정된 강우를 모두 해제. 토양수분·지하수위는 물리 모델에 따라 서서히 회복된다. */
  E.stopRain = function () {
    const n = E.rainEvents.length;
    E.rainEvents = [];
    E.sites.forEach((s) => { s.st.rain = 0; });
    emit('rainStop', { n });
    E.runForecast();
  };

  /* ------------------------------------------------------------------ 메인 루프 */
  E.tick = function () {
    if (E.paused) return;
    const dt = E.speed;
    const t = new Date(E.simTime.getTime() + dt * 60e3);
    // 경과 시간 내 지진(여진) 적용
    for (const q of E.quakes) if (!q.applied && q.t <= t.getTime()) applyQuake(q);
    for (const s of E.sites) {
      stepSite(s, s.st, dt, rainAt(s, t, false), false);
      sampleNodes(s, t, true);
      if (s.hold && t.getTime() >= s.hold.until) s.hold = null;
      evaluate(s, t, true);
    }
    E.simTime = t;
    E.runForecastThrottled();
    emit('tick', { t });
  };

  /* ------------------------------------------------------------------ 6시간 예보 */
  let lastFc = 0;
  E.runForecastThrottled = function () {
    if (E.simTime.getTime() - lastFc >= 30 * 60e3) E.runForecast();
  };
  E.runForecast = function () {
    lastFc = E.simTime.getTime();
    for (const s of E.sites) {
      const st = { ...s.st };
      const out = [{ t: E.simTime.getTime(), score: s.risk.score }];
      let peak = { score: s.risk.score, t: E.simTime.getTime() };
      for (let k = 1; k <= 12; k++) {
        const t = new Date(E.simTime.getTime() + k * 30 * 60e3);
        stepSite(s, st, 30, rainAt(s, t, true), true);
        const vals = {};
        for (const key of Object.keys(LS.INDICATORS)) {
          vals[key] = s.missing.includes(key) ? null : st[key === 'cumRain' ? 'cum' : key];
        }
        const r = computeRisk(s, vals, t);
        out.push({ t: t.getTime(), score: r.score });
        if (r.score > peak.score) peak = { score: r.score, t: t.getTime() };
      }
      s.forecast = out;
      s.forecastPeak = peak;
      s.forecastFs = st.fs;
    }
    emit('forecast', {});
  };

  /* ------------------------------------------------------------------ 센서 설치 (사용자) */
  E.installNode = function ({ type, lon, lat, slope, height }) {
    let best = null, bestKm = Infinity;
    for (const s of E.sites) {
      const km = LS.distKm(lon, lat, s.lon, s.lat);
      if (km < bestKm) { best = s; bestKm = km; }
    }
    let site = best, created = false;
    if (bestKm > 1.2) {
      // 기존 구역에서 멀면 새 감시 구역을 개설하고 중계기를 함께 배치
      E.userZoneSeq++;
      const kind = slope != null && slope >= 40 ? 'rock' : 'soil';
      site = {
        id: 'user' + E.userZoneSeq, name: `신규 감시구역 ${E.userZoneSeq}`, region: '사용자 지정 설치 지점', type: kind,
        lon, lat, fs0: slope != null ? clamp(1.62 - slope / 100, 1.32, 1.55) : 1.45, rainFactor: 1.1,
        geology: slope != null ? `지형 경사 약 ${slope.toFixed(0)}° (지형 모델 추정)` : '현장 조사 필요',
        residents: 0, visitors: 0, user: true,
        shelter: null, closures: [], repeater: { e: 250, n: 250 },
      };
      initState(site);
      // 기존 구역 평균 상태를 이어받아 현재 기상 조건 반영
      const ref = best.st;
      Object.assign(site.st, { cum: ref.cum, moisture: ref.moisture, pore: ref.pore, gw: ref.gw, rain: ref.rain, weak: ref.weak * 0.8 });
      [site.rlon, site.rlat] = LS.offset(lon, lat, 250, 250);
      E.sites.push(site);
      created = true;
    }
    const node = addNode(site, type, lon, lat, { user: true, slope, height });
    sampleNodes(site, E.simTime, false);
    evaluate(site, E.simTime, false);
    E.runForecast();
    emit('install', { node, site, created, km: bestKm });
    return { node, site, created };
  };

  E.removeNode = function (id) {
    const i = E.nodes.findIndex((n) => n.id === id);
    if (i < 0) return;
    const [node] = E.nodes.splice(i, 1);
    const site = E.sites.find((s) => s.id === node.siteId);
    sampleNodes(site, E.simTime, false);
    emit('remove', { node, site });
  };

  /* 현장 점검 완료: 통제 유지(hold) 해제 및 변위계 영점 재설정 */
  E.inspect = function (site) {
    site.hold = null;
    site.st.disp *= 0.2; site.st.tilt = site.st.disp * 0.032;
    emit('inspect', { site });
  };

})();
