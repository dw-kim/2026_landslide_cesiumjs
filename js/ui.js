/* =========================================================================
 * ui.js — 상황판 패널 · 경보 흐름 · 센서 설치 · 시나리오 제어
 * ========================================================================= */
(function () {
  const E = LS.engine, M = LS.map, CH = LS.charts;
  const $ = (id) => document.getElementById(id);
  let selId = null;   // null = 선택 없음 → 상세 패널은 최고 위험 구역을 자동 표시
  let sensorKey = '';
  const lastRockVis = {};

  const topSite = () => E.sites.reduce((a, s) => (s.risk.score > a.risk.score ? s : a));
  const sel = () => E.sites.find((s) => s.id === selId) || topSite();
  const badge = (L) => `<span class="lv" style="background:${L.color};color:${L.ink}">${L.icon} ${L.name}</span>`;
  const fmt = (k, v) => (v == null ? '—' : v.toFixed(LS.INDICATORS[k].digits));
  const indName = (site, k) => (site.type !== 'soil' && LS.INDICATORS[k].rockName) || LS.INDICATORS[k].name;
  const ts = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  /* ---------------- 로그 · 토스트 · 배너 ---------------- */
  function log(tag, html, color) {
    const row = document.createElement('div');
    row.className = 'log-row new';
    row.innerHTML = `<time>${ts(E.simTime)}</time><span class="tag" style="${color ? `border-color:${color};color:${color}` : ''}">${tag}</span><span>${html}</span>`;
    const body = $('log'); body.prepend(row);
    while (body.children.length > 120) body.lastChild.remove();
  }
  let toastT;
  function toast(msg) { const t = $('toast'); t.innerHTML = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3200); }
  let bannerT;
  function banner(msg, ms = 9000, onClick) {
    const b = $('banner'); b.innerHTML = msg; b.hidden = false; b.style.cursor = onClick ? 'pointer' : '';
    b.onclick = () => { b.hidden = true; onClick && onClick(); };
    clearTimeout(bannerT); bannerT = setTimeout(() => (b.hidden = true), ms);
  }
  function modal(title, html) { $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modal').hidden = false; }
  $('modalX').onclick = () => ($('modal').hidden = true);
  $('modal').onclick = (e) => { if (e.target.id === 'modal') $('modal').hidden = true; };

  /* ---------------- 상단 ---------------- */
  function renderTop() {
    const d = E.simTime;
    $('simDate').textContent = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} (시뮬레이션)`;
    $('simTime').textContent = ts(d);
    $('kZones').textContent = E.sites.length;
    $('kNodes').textContent = E.nodes.length;
    const on = E.nodes.filter((n) => n.online).length;
    $('kOnline').textContent = E.nodes.length ? Math.round(on / E.nodes.length * 100) : 0;
    const top = E.sites.reduce((a, s) => (s.risk.score > a.risk.score ? s : a));
    $('kTop').innerHTML = `<span style="color:${top.risk.level.color}">${top.risk.level.icon} ${top.risk.level.name}</span>`;
    $('kTopSite').textContent = top.name;
    const fc = E.sites.reduce((a, s) => ((s.forecastPeak?.score || 0) > (a.forecastPeak?.score || 0) ? s : a));
    const fl = LS.levelOf(fc.forecastPeak?.score || 0);
    $('kFc').innerHTML = `<span style="color:${fl.color}">${fl.icon} ${fl.name}</span>`;
    $('kFcSite').textContent = fc.forecastPeak ? `${fc.name} ${CH.hhmm(fc.forecastPeak.t)}` : '';
  }

  /* ---------------- 강우 효과 ----------------
   * 선택한 구역의 강우강도로 화면 효과를 낸다 (지역 강우 차이 반영). */
  let lastFlash = 0;
  function renderRain() {
    const s = sel();
    const mm = s.st.rain;
    M.setRain && M.setRain(mm);
    $('btnRainStop').disabled = !E.rainEvents.length;
    const qa = E.quakeActive();
    $('btnQuakeStop').disabled = !qa;
    const qc = $('quakeChip');
    if (qa) {
      const n = E.pendingAftershocks();
      const maxPga = Math.max(...E.sites.map((x) => x.st.pga));
      qc.hidden = false;
      qc.textContent = maxPga > 5 ? `≋ 흔들림 ${maxPga.toFixed(0)} gal` : `≋ 지진 상황${n ? ` · 여진 대기 ${n}건` : ' · 점검 대기'}`;
    } else qc.hidden = true;
    const chip = $('rainChip');
    if (mm >= 2) {
      const lv = mm >= 40 ? '극한호우' : mm >= 20 ? '강한 비' : mm >= 8 ? '보통 비' : '약한 비';
      chip.hidden = false;
      chip.textContent = `☔ ${lv} ${mm.toFixed(1)} mm/h`;
      chip.title = `${s.name} 강우강도 · 누적 ${s.st.cum.toFixed(0)} mm`;
    } else chip.hidden = true;
    // 극한호우: 간헐적 번개
    const cfg = window.LS_CONFIG || {};
    if (cfg.rainEffect !== false && mm >= 45 && Date.now() - lastFlash > 15000 && Math.random() < 0.1) {
      lastFlash = Date.now();
      const f = $('flash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
    }
  }

  /* ---------------- 좌측: 구역 목록 ---------------- */
  function renderZones() {
    const html = E.sites.map((s) => {
      const L = s.risk.level, fl = LS.levelOf(s.forecastPeak?.score || 0);
      const nodes = E.nodes.filter((n) => n.siteId === s.id);
      return `<div class="zone ${s.id === selId ? 'sel' : ''}" data-id="${s.id}" title="${s.id === selId ? '다시 클릭하면 선택 해제' : '클릭하면 이 구역으로 확대합니다'}">
        ${CH.ring(s.risk.score, L.color, { size: 46, text: Math.round(s.risk.score * 100) })}
        <div><div class="nm">${s.name}</div><div class="sub">${LS.TYPE_LABEL[s.type]} · 센서 ${nodes.filter((n) => n.online).length}/${nodes.length}${s.closed ? ` · <b style="color:#ff8b8b">통제중${s.closeReason ? ` (${s.closeReason.short})` : ''}</b>` : ''}</div></div>
        <div class="right">${badge(L)}<span class="fc">6h 예보 ${fl.icon} ${fl.name}</span></div>
      </div>`;
    }).join('');
    $('zoneList').innerHTML = html;
  }
  $('zoneList').addEventListener('click', (e) => {
    const z = e.target.closest('.zone'); if (!z) return;
    select(z.dataset.id, true);
  });

  /* ---------------- 좌측: 네트워크 ---------------- */
  function renderNet() {
    const on = E.nodes.filter((n) => n.online).length, all = E.nodes.length;
    $('netRing').innerHTML = CH.ring(all ? on / all : 0, '#46e0ff', { size: 112, stroke: 9, text: `${on}/${all}`, sub: '온라인' });
    $('netTypes').innerHTML = Object.entries(LS.NODE_TYPES).map(([k, T]) => {
      const ns = E.nodes.filter((n) => n.type === k), o = ns.filter((n) => n.online).length;
      const max = Math.max(...Object.keys(LS.NODE_TYPES).map((t) => E.nodes.filter((n) => n.type === t).length), 1);
      return `<div class="nt" title="${T.name}${T.power === 'self' ? ' (자가 발전형)' : ''}"><span>${T.short}</span>
        <div class="bar"><i style="width:${o / max * 100}%"></i><b style="left:${o / max * 100}%;width:${(ns.length - o) / max * 100}%"></b></div>
        <span>${o}/${ns.length}</span></div>`;
    }).join('');
  }

  /* ---------------- 우측: 상세 ---------------- */
  function renderDetail() {
    const s = sel(), L = s.risk.level, st = s.st;
    const nodes = E.nodes.filter((n) => n.siteId === s.id);
    $('dTitle').innerHTML = selId ? `${s.name} <em>${s.region}</em>` : `${s.name} <em>자동 표시 · 현재 최고 위험 구역</em>`;
    $('dGauge').innerHTML = CH.ring(s.risk.score, L.color, { size: 108, stroke: 9, text: Math.round(s.risk.score * 100), sub: '복합 위험도' });
    $('dLevel').innerHTML = `${badge(L)}${s.closed ? '<span class="lv" style="border:1px solid #ff6b6b;color:#ffb3b3">통제중</span>' : ''}${s.evacuated ? '<span class="lv" style="border:1px solid #53c556;color:#bff5c4">대피 발령</span>' : ''}`
      + (s.closed && s.closeReason ? `<div class="d-close">⛔ 통제 사유 — ${reasonHtml(s)}</div>` : '');
    $('dSub').textContent = `${LS.TYPE_LABEL[s.type]} · ${s.geology}`;
    const kv = [
      ['사면 안전율(FS)', `${st.fs.toFixed(2)} ${st.fs < 1.0 ? '⚠' : st.fs < 1.2 ? '저하' : ''}`],
      ['변위 속도', `${st.v.toFixed(2)} mm/h`],
      ['절리 약화 지수', `${(st.weak * 100).toFixed(0)} %`],
      ['센서 (온라인/설치)', `${nodes.filter((n) => n.online).length} / ${nodes.length}`],
      ['영향 인원', `주민 ${s.residents || 0} · 탐방 ${s.visitors || 0}`],
    ];
    if (s.type !== 'soil') kv.splice(3, 0, ['누적 낙석 감지', `${s.rockfalls} 회`]);
    $('dKv').innerHTML = kv.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

    $('dCats').innerHTML = Object.entries(LS.CATEGORIES).map(([c, C]) => {
      const o = s.risk.cats[c] || {}; const v = o.score;
      const col = v == null ? '#5c6b7d' : LS.levelOf(v * 0.95).color;
      return `<div class="cat" title="${C.desc} · 가중치 ${LS.WEIGHTS[s.type][c]}">
        <div class="row"><span>${C.name}${o.top ? ` · ${indName(s, o.top)}` : ''}</span><b>${v == null ? '결측' : Math.round(v * 100)}</b></div>
        <div class="track"><i style="width:${(v || 0) * 100}%;background:${col};box-shadow:0 0 6px ${col}"></i><s style="left:55%" title="주의 임계"></s></div></div>`;
    }).join('');
    $('dNotes').innerHTML = s.risk.notes.map((n) => `<li>${n}</li>`).join('');

    // 예보
    const past = s.history.map((h) => ({ t: h.t, score: h.score }));
    CH.forecast($('fcChart'), past, s.forecast, E.simTime.getTime());
    const pk = s.forecastPeak, pl = LS.levelOf(pk?.score || 0);
    const trend = (pk?.score || 0) - s.risk.score;
    $('fcSum').innerHTML = pk
      ? `향후 6시간 최고 <b style="color:${pl.color}">${pl.icon} ${pl.name} (${Math.round(pk.score * 100)})</b> · ${CH.hhmm(pk.t)} 예상 · 6시간 뒤 안전율 <b>${s.forecastFs.toFixed(2)}</b>${trend > 0.08 ? ' · <b style="color:#ffb48a">상승 추세 — 사전 대비 필요</b>' : ''}`
      : '';

    // 계측 카드
    const keys = Object.keys(LS.INDICATORS);
    const key = s.id + ':' + nodes.length;
    if (key !== sensorKey) {
      sensorKey = key;
      $('dSensors').innerHTML = keys.map((k) => `<div class="sensor" data-k="${k}">
        <div class="top"><span>${indName(s, k)}</span><span class="st"></span></div>
        <div class="val"></div><div class="spark"><canvas></canvas></div></div>`).join('');
    }
    keys.forEach((k) => {
      const I = LS.INDICATORS[k], v = s.values[k];
      const card = $('dSensors').querySelector(`[data-k="${k}"]`);
      const src = nodes.filter((n) => LS.NODE_TYPES[n.type].ind.includes(k));
      const on = src.filter((n) => n.online).length;
      const cls = v == null ? 'm' : v >= I.crit ? 'c' : v >= I.warn ? 'w' : '';
      card.className = 'sensor ' + cls;
      const stTxt = v == null ? (src.length ? '통신 두절' : '미설치') : v >= I.crit ? '▲ 위험' : v >= I.warn ? '▲ 주의' : '정상';
      const self = k === 'piezo' ? ' · 자가발전' : '';
      card.querySelector('.st').innerHTML = `${stTxt} · ${on}/${src.length}대${self}`;
      card.querySelector('.val').innerHTML = `${fmt(k, v)}<small>${I.unit}</small>`;
      const pts = s.history.slice(-144).map((h) => ({ t: h.t, v: h.values[k] ?? null }));
      CH.spark(card.querySelector('canvas'), pts, { ...I, name: indName(s, k) });
    });

    // 대응 지침
    const acts = LS.ACTIONS[s.type];
    $('dActions').innerHTML = acts.map((a, i) => `<li class="${i === L.key ? 'cur' : i < L.key ? 'past' : ''}">
      <span style="color:${LS.LEVELS[i].color}">${LS.LEVELS[i].icon} ${LS.LEVELS[i].name}</span> — ${a.join(' · ')}</li>`).join('');
    $('btnClose').textContent = s.closed ? '통제 해제' : '통제 실시';
  }

  function renderAll() { renderTop(); renderRain(); renderZones(); renderNet(); renderDetail(); M.refresh(); }

  /* 선택: fly=true면 카메라가 구역으로 이동해 공전.
   * 이미 선택된 구역을 다시 누르면(fly=true) 선택 해제 → 카메라를 전체 보기로 뺀다. */
  function select(id, fly) {
    if (fly && id === selId) { deselect(); return; }
    selId = id; sensorKey = '';
    renderAll();
    if (fly) M.flyToSite(sel());
  }
  // 해제 없이 항상 해당 구역으로 이동 (경보 배너 등)
  function focus(id) { selId = id; sensorKey = ''; renderAll(); M.flyToSite(sel()); }
  function deselect() {
    selId = null; sensorKey = '';
    renderAll();
    M.home(1.8);
  }

  /* ---------------- 통제 사유 ----------------
   * 통제가 걸리는 순간의 판정 근거를 기록해 지도 표지·상세 패널·툴팁·로그에 보여준다.
   * short: 지도 표지용 한 줄, detail: 근거 목록 */
  function riskReason(site) {
    const hold = site.hold && E.simTime.getTime() < site.hold.until ? site.hold : null;
    if (hold && hold.score >= site.risk.score - 1e-6) {
      const short = /낙석/.test(hold.reason) ? '낙석 감지' : /gal/.test(hold.reason) ? `지진동 ${site.st.pga.toFixed(0)} gal` : '현장 확인 필요';
      return { short, detail: [hold.reason] };
    }
    const hits = Object.entries(site.risk.cats || {})
      .filter(([, o]) => o.score != null && o.score >= 0.55)
      .sort((a, b) => b[1].score - a[1].score)
      .map(([c, o]) => {
        const I = LS.INDICATORS[o.top], v = site.values[o.top];
        return { cat: LS.CATEGORIES[c].name, text: `${I.name} ${v == null ? '—' : v.toFixed(I.digits)}${I.unit}${v != null && v >= I.crit ? ' (위험 임계 초과)' : ' (주의 임계 초과)'}` };
      });
    const detail = hits.map((h) => `${h.cat}: ${h.text}`);
    if (site.st.weak >= 0.2) detail.push(`지진 후 절리 약화 ${Math.round(site.st.weak * 100)}% — 2차 낙석 위험`);
    if (site.st.fs < 1.2) detail.push(`사면 안전율 ${site.st.fs.toFixed(2)}로 저하`);
    const short = hits.length ? `${hits.map((h) => h.cat).join('·')} 임계 초과` : `위험 등급 ${site.risk.level.name}`;
    return { short, detail: detail.length ? detail : [`복합 위험도 ${Math.round(site.risk.score * 100)} → ${site.risk.level.name}`] };
  }
  function closeSite(site, by, reason) {
    site.closed = true; site.closedBy = by === 'quake' ? 'quake' : null;
    site.closeReason = { by, ...reason, at: E.simTime.getTime() };
  }
  function openSite(site) { site.closed = false; site.closedBy = null; site.closeReason = null; }
  const BY_LABEL = { auto: '자동 통제', quake: '지진 긴급 통제', manual: '수동 통제' };
  function reasonHtml(s) {
    const r = s.closeReason; if (!r) return '';
    return `<b>${BY_LABEL[r.by]}</b> · ${CH.hhmm(r.at)}부터<br>${r.detail.map((d) => `· ${d}`).join('<br>')}`;
  }

  /* ---------------- 경보 흐름 ---------------- */
  function onLevel({ site, prev, now }) {
    const up = now.key > prev.key;
    log(up ? '등급 상향' : '등급 하향', `${site.name} ${prev.icon} ${prev.name} → <b style="color:${now.color}">${now.icon} ${now.name}</b> (위험도 ${Math.round(site.risk.score * 100)})`, now.color);
    if (!up) return;
    if (now.key >= 2) log('자동 알림', `${site.name} 담당자 SMS·앱 푸시 발송 (현장 점검 요청)`, '#46e0ff');
    if (now.key >= 3 && (site.closures || []).length && !site.closed) {
      const r = riskReason(site);
      closeSite(site, 'auto', r);
      log('자동 통제', `${site.closures.map((c) => c.name).join(', ')} 통제 개시 — 사유: ${r.detail.join(', ')}`, '#f18a59');
    }
    if (now.key >= 3 && site.shelter) log('대피 준비', `${site.name} → ${site.shelter.name} 대피 경로 표시`, '#53c556');
    if (now.key >= 4) {
      site.evacuated = true;
      const people = (site.residents || 0) + (site.visitors || 0);
      log('대피 경보', `${site.name} 대피 명령 · 재난문자 발송 대상 약 ${people}명${site.shelter ? ` → ${site.shelter.name}` : ''}`, '#dc3c3d');
      banner(`✖ 심각 — ${site.name} 대피 경보 발령`, 10000, () => focus(site.id));
    }
  }

  E.bus.addEventListener('level', (e) => onLevel(e.detail));
  E.bus.addEventListener('quake', ({ detail: { q, impacts } }) => {
    M.quake(q);
    const top = impacts.sort((a, b) => b.pga - a.pga).slice(0, 3);
    log(q.main ? '지진 발생' : '여진', `규모 ${q.M.toFixed(1)} · 최대 지진동 ${top.map((i) => `${i.site.name} ${i.pga.toFixed(0)} gal`).join(', ')}`, '#ff6b6b');
    if (q.main) {
      banner(`≋ 규모 ${q.M.toFixed(1)} 지진 감지 — 낙석 위험 구역 통제 · 대피 요령 보기 ▸`, 12000, showGuide);
      impacts.filter((i) => i.pga >= 25 && i.site.type !== 'soil').forEach((i) => {
        if (!i.site.closed && (i.site.closures || []).length) {
          closeSite(i.site, 'quake', {
            short: `지진 M${q.M.toFixed(1)} · ${i.pga.toFixed(0)} gal`,
            detail: [`규모 ${q.M.toFixed(1)} 지진, 이 구역 지진동 ${i.pga.toFixed(0)} gal`, '여진·추가 낙석 위험 — 안전점검 완료 전 출입 금지'],
          });
          log('긴급 통제', `${i.site.closures.map((c) => c.name).join(', ')} — 여진·추가 낙석 위험, 안전점검 완료 전 출입 금지`, '#f18a59');
        }
      });
    }
  });
  E.bus.addEventListener('rockfall', ({ detail: { site } }) => {
    log('낙석 감지', `${site.name} — 음향방출·압전 신호 급증 (누적 ${site.rockfalls}회)`, '#f18a59');
    const t = performance.now();
    if (!lastRockVis[site.id] || t - lastRockVis[site.id] > 5000) { lastRockVis[site.id] = t; M.rockfall(site); }
    // 지진 후 약화·지진동 중의 낙석은 연쇄 위험으로 '심각', 평시 단발 낙석은 '경계' 후 현장 확인
    const chain = site.st.weak >= 0.2 || site.st.pga >= 25;
    const hold = chain
      ? { src: 'quake', score: 0.86, reason: '낙석 발생 감지(지진 영향) → 2시간 심각 유지', until: E.simTime.getTime() + 2 * 3600e3 }
      : { score: 0.68, reason: '단발 낙석 감지 → 1시간 경계, 현장 확인 필요', until: E.simTime.getTime() + 3600e3 };
    if (!site.hold || site.hold.score <= hold.score) site.hold = hold;
  });
  E.bus.addEventListener('comm', ({ detail: { node, site } }) => {
    log(node.online ? '통신 복구' : '통신 두절', `${site.name} ${LS.NODE_TYPES[node.type].name} ${node.label}${node.online ? '' : ' — 데이터 결측, 판정에서 제외'}`, node.online ? '#46e0ff' : '#8fa0b3');
  });
  E.bus.addEventListener('rainScenario', ({ detail: d }) => {
    log(d.delayH ? '강우 예보' : '강우 시작', `시간당 최대 ${d.peak}mm · ${d.durH}시간${d.delayH ? ` (${d.delayH}시간 뒤 시작 예보 → 6h 예보에 반영)` : ''}`, '#338ced');
  });

  /* ---------------- 지도 상호작용 ---------------- */
  M.onPick = (id) => {
    const [kind, rest] = id.split(/:(.*)/s);
    // 마커(다이아몬드·광선 기둥)는 선택/해제 토글, 넓은 위험 영역 원은 실수 방지를 위해 선택만
    if (['site', 'beam'].includes(kind)) select(rest, true);
    else if (['zone', 'pulse'].includes(kind)) { if (rest !== selId) select(rest, true); }
    else if (['shelter', 'rep', 'evac'].includes(kind)) select(rest, false);
    else if (kind === 'closure' || kind === 'closurelbl') select(rest.split(':')[0], false);
    else if (kind === 'node' || kind === 'link') showNode(E.nodes.find((n) => n.id === rest));
  };
  M.onHover = (id, pos) => {
    const [kind, rest] = id.split(/:(.*)/s);
    let html = null;
    if (kind === 'site' || kind === 'zone' || kind === 'beam') {
      const s = E.sites.find((x) => x.id === rest); if (!s) return;
      html = `<b>${s.name}</b> ${badge(s.risk.level)}<br><span class="mut">${LS.TYPE_LABEL[s.type]} · 위험도 ${Math.round(s.risk.score * 100)} · 안전율 ${s.st.fs.toFixed(2)}</span>`;
    } else if (kind === 'node') {
      const n = E.nodes.find((x) => x.id === rest); if (!n) return;
      html = nodeHtml(n, true);
    } else if (kind === 'shelter') {
      const s = E.sites.find((x) => x.id === rest); html = `<b>대피소</b> ${s.shelter.name}`;
    } else if (kind === 'rep') {
      html = `<b>무선 중계기</b><br><span class="mut">현장 센서 수신 → 관제실 전송</span>`;
    } else if (kind === 'closure' || kind === 'closurelbl') {
      const s = E.sites.find((x) => x.id === rest.split(':')[0]);
      html = `<b>${s.closures[+rest.split(':')[1]].name}</b><br>${s.closed ? `<span style="color:#ff8b8b">현재 통제중</span>${s.closeReason ? `<br><span class="mut">${reasonHtml(s)}</span>` : ''}` : '<span class="mut">통제 대상 구간</span>'}`;
    } else if (kind === 'road') {
      const r = LS.road(rest.split(':')[0]); if (!r) return;
      const cls = E.sites.flatMap((s) => (s.closures || []).filter((c) => c.road === r.id).map((c) => ({ s, c })));
      html = `<b>${r.name}</b> <span class="mut">${r.points[0].name} → ${r.points[r.points.length - 1].name}</span>` +
        cls.map(({ s, c }) => s.closed
          ? `<br><span style="color:#ff6b6b">⛔ 통제중: ${c.name}${s.closeReason ? ` (${s.closeReason.short})` : ''}</span>`
          : `<br><span class="mut">통제 대상: ${c.name}</span>`).join('');
    } else if (kind === 'trail' || kind === 'wp') {
      const t = LS.trail(rest.split(':')[0]); if (!t) return;
      const p = kind === 'wp' ? t.points.find((x) => x.name === rest.split(':').slice(1).join(':')) : null;
      const closed = E.sites.filter((s) => s.closed).flatMap((s) => (s.closures || []).filter((c) => c.trail === t.id).map((c) => c.name));
      const end = t.points[t.points.length - 1].name;
      html = (p ? `<b>${p.name}</b>${p.elev ? ` ${p.elev.toLocaleString()}m` : ''}<br>` : '') +
        `<b>${t.name}</b> <span class="mut">${t.km}km · ${t.points[0].name} → ${end}${t.summit ? ' (백록담 정상 등반 가능)' : ''}</span>` +
        (closed.length ? `<br><span style="color:#ff6b6b">⛔ 통제중: ${closed.join(', ')}</span>` : '');
    }
    if (html) { CH.showTip(pos.x, pos.y + 70, html); $('tooltip').dataset.src = 'map'; }
  };
  function nodeHtml(n, short) {
    const T = LS.NODE_TYPES[n.type];
    const s = E.sites.find((x) => x.id === n.siteId);
    const vals = T.ind.map((k) => `${indName(s, k)} ${n.online && n.values[k] != null ? n.values[k].toFixed(LS.INDICATORS[k].digits) + ' ' + LS.INDICATORS[k].unit : '—'}`).join('<br>');
    const pw = T.power === 'self' ? '자가 발전(외부 전원 불필요)' : `${T.power === 'solar' ? '태양광' : '배터리'} ${n.battery.toFixed(0)}%`;
    return `<b>${T.name} ${n.label}</b>${n.user ? ' <span class="mut">(사용자 설치)</span>' : ''}<br>${vals}<br>
      <span class="mut">${n.online ? `수신 ${n.lastRx ? ts(n.lastRx) : '-'} · RSSI ${n.rssi.toFixed(0)} dBm` : '통신 두절'} · ${pw}${n.slope != null ? ` · 설치 경사 ${n.slope.toFixed(0)}°` : ''}</span>
      ${short ? '' : `<p class="mod-note">${T.role}</p>`}`;
  }
  function showNode(n) {
    if (!n) return;
    select(n.siteId, false);
    modal('센서 정보', `<div>${nodeHtml(n, false)}</div>${n.user ? '<button class="btn danger" id="btnRemove" style="margin-top:12px">이 센서 철거</button>' : ''}`);
    const b = $('btnRemove');
    if (b) b.onclick = () => { M.removeNode(n); E.removeNode(n.id); log('센서 철거', `${LS.NODE_TYPES[n.type].name} ${n.label}`); $('modal').hidden = true; sensorKey = ''; renderAll(); };
  }

  /* ---------------- 센서 설치 ---------------- */
  $('insTypes').innerHTML = Object.entries(LS.NODE_TYPES).map(([k, T]) =>
    `<button class="chip" data-t="${k}" title="${T.role}">${T.short}</button>`).join('');
  function setInstall(t) {
    M.installType = M.installType === t ? null : t;
    document.body.classList.toggle('installing', !!M.installType);
    document.querySelectorAll('#insTypes .chip').forEach((b) => b.classList.toggle('on', b.dataset.t === M.installType));
    $('insHint').innerHTML = M.installType
      ? `<b style="color:#46e0ff">${LS.NODE_TYPES[M.installType].name}</b> — 지형을 클릭해 설치 (Esc 종료)`
      : '센서 종류를 고른 뒤 지형을 클릭하면 설치됩니다';
    if (!M.installType) M.clearPreview();
  }
  $('insTypes').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) setInstall(b.dataset.t); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (M.installType) setInstall(M.installType); $('modal').hidden = true; } });

  M.onInstall = async (g) => {
    const type = M.installType;
    const { slope, height } = await M.slopeAt(g.lon, g.lat);
    const { node, site, created } = E.installNode({ type, lon: g.lon, lat: g.lat, slope, height });
    if (created) {
      const [h, rh] = await M.sample([[site.lon, site.lat], [site.rlon, site.rlat]]);
      site.h = h; site.rh = rh;
      M.addSite(site);
    }
    M.addNode(node);
    const advice = slope < 15 ? '완경사 — 붕괴 가능성이 낮아 감지 효과 제한적'
      : slope < 40 ? '토사 붕괴 감시에 적합한 경사'
      : '급경사 암반 — 낙석·균열 감지에 적합';
    log('센서 설치', `${LS.NODE_TYPES[type].name} ${node.label} → ${site.name}${created ? ' <b>(신규 감시구역 개설)</b>' : ''} · 표고 ${height.toFixed(0)} m · 경사 ${slope.toFixed(0)}° (${advice})`, '#7cffc4');
    toast(`${LS.NODE_TYPES[type].short} 센서 설치 완료 — ${site.name} · 경사 ${slope.toFixed(0)}°`);
    selId = site.id; sensorKey = '';
    renderAll();
  };

  /* ---------------- 조작 버튼 ---------------- */
  $('quakeEpi').innerHTML = LS.EPICENTERS.map((p, i) => {
    const km = LS.distKm(p.lon, p.lat, LS.REGION.lon, LS.REGION.lat);
    return `<option value="${i}">${p.name} · ${Math.round(km)}km</option>`;
  }).join('');
  $('btnRainNow').onclick = () => E.addRain(+$('rainPeak').value, +$('rainDur').value, 0);
  $('btnRainFc').onclick = () => E.addRain(+$('rainPeak').value, +$('rainDur').value, 3);
  $('btnRainStop').onclick = () => { E.stopRain(); renderAll(); };
  E.bus.addEventListener('rainStop', ({ detail: d }) => {
    log('강우 중지', `진행 중·예보 강우 ${d.n}건 해제 — 토양수분·지하수위는 서서히 회복되며 위험도도 점차 낮아집니다`, '#338ced');
  });
  $('btnQuake').onclick = () => {
    const p = LS.EPICENTERS[+$('quakeEpi').value];
    E.triggerQuake(+$('quakeM').value, p.lon, p.lat, true);
    E.runForecast(); renderAll();
  };
  $('btnQuakeStop').onclick = () => { E.stopQuake(); renderAll(); };
  E.bus.addEventListener('quakeStop', ({ detail: d }) => {
    M.clearQuakes();
    const reopened = E.sites.filter((s) => s.closedBy === 'quake');
    reopened.forEach(openSite);
    $('banner').hidden = true;
    log('지진 종료', `여진 ${d.cancelled}건 취소 · 지진 영향 해제${reopened.length ? ` · 통제 해제: ${reopened.map((s) => s.name).join(', ')}` : ''}`, '#46e0ff');
  });
  $('btnReset').onclick = () => location.reload();
  $('btnPause').onclick = () => { E.paused = !E.paused; $('btnPause').textContent = E.paused ? '▶' : '❚❚'; };
  $('speedSel').onchange = (e) => { E.speed = +e.target.value; };
  $('btnHome').onclick = () => (selId ? deselect() : M.home());

  $('btnAlert').onclick = () => {
    const s = sel();
    log('수동 알림', `${s.name} 담당자 알림 발송 — 현재 ${s.risk.level.name}, 6h 예보 ${LS.levelOf(s.forecastPeak?.score || 0).name}`, '#46e0ff');
    toast('담당자 알림을 발송했습니다 (시뮬레이션)');
  };
  $('btnClose').onclick = () => {
    const s = sel();
    if (s.closed) openSite(s);
    else {
      // 수동 통제: 관제 담당자 판단 + 그 시점의 계측 근거를 함께 기록
      const r = riskReason(s);
      closeSite(s, 'manual', { short: '관제실 판단', detail: ['관제 담당자 판단에 따른 통제', ...(s.risk.level.key >= 1 ? r.detail : [])] });
    }
    log(s.closed ? '통제 실시' : '통제 해제', `${s.name}${(s.closures || []).length ? ' — ' + s.closures.map((c) => c.name).join(', ') : ''}${s.closed ? ' · 사유: 관제실 판단' : ''}`, s.closed ? '#f18a59' : '#46e0ff');
    renderAll();
  };
  $('btnEvac').onclick = () => {
    const s = sel(); s.evacuated = true;
    log('대피 경보', `${s.name} 수동 발령 · 대상 약 ${(s.residents || 0) + (s.visitors || 0)}명${s.shelter ? ` → ${s.shelter.name}` : ''}`, '#dc3c3d');
    banner(`대피 경보 발령 — ${s.name}`, 6000);
    renderAll();
  };
  $('btnInspect').onclick = () => {
    const s = sel(); E.inspect(s); openSite(s); s.evacuated = false;
    log('점검 완료', `${s.name} 현장 안전점검 완료 — 통제 해제, 변위계 영점 재설정`, '#0aac23');
    renderAll();
  };

  function showGuide() {
    modal('지진 시 낙석 대피 요령', LS.QUAKE_GUIDE.map((g, i) => `<div class="guide-step"><div class="no">${i + 1}</div><div><h3>${g.title}</h3><p>${g.text}</p></div></div>`).join('')
      + `<p class="mod-note">지진이 나면 흔들림으로 암반 균열(절리)이 넓어지고 마찰력이 떨어집니다. 본진 때 버틴 암석도 여진이나 뒤이은 비로 늦게 떨어질 수 있어, 이 시스템은 지진 감지 후 일정 시간 동안 탐방로·절개지의 통제 등급을 유지합니다.</p>`);
  }
  $('btnGuide').onclick = showGuide;
  $('btnCases').onclick = () => {
    modal('주요 사례 — 지진과 낙석', LS.CASES.map((c, i) => `<div class="case"><h3>${c.title}<small>${c.tag}</small></h3><p>${c.text}</p>
      <button class="btn ghost" data-case="${i}">지도에서 보기</button></div>`).join(''));
    $('modalBody').querySelectorAll('[data-case]').forEach((b) => (b.onclick = () => {
      const c = LS.CASES[+b.dataset.case]; $('modal').hidden = true; M.flyToLonLat(c.lon, c.lat, 12000);
    }));
  };

  /* ---------------- 시작 ---------------- */
  (async function start() {
    E.init();
    await M.init();
    renderAll();
    const src = M.source;
    const srcEl = $('mapSrc');
    srcEl.className = 'map-src ' + src.kind;
    srcEl.textContent = { online: '● 온라인 지도', local: '● 로컬 지도', offline: '● 오프라인 기본 지도' }[src.kind];
    srcEl.title = src.label;
    log('지도', `${src.label}${src.kind === 'offline' ? ' — 인터넷 미연결: 저해상도 내장 지도·평면 지형으로 동작 (감시·판정·경보 기능은 정상)' : ''}`, src.kind === 'offline' ? '#fbb315' : '#46e0ff');
    log('시스템', `${LS.REGION.name} ${E.sites.length}개 구역 · 센서 ${E.nodes.length}대 원격 감시 시작 (데모 시뮬레이션 데이터)`, '#46e0ff');
    if (LS.cctv) LS.cctv.init({ log });
    setInterval(() => { E.tick(); renderAll(); }, 1000);
    window.addEventListener('resize', () => renderDetail());
  })();
})();
