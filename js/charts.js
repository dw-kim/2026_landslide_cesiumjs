/* =========================================================================
 * charts.js — 링 게이지 · 스파크라인 · 예보 영역 차트 (Canvas/SVG, 의존성 없음)
 * ========================================================================= */
(function () {
  const C = {};
  LS.charts = C;
  const tip = () => document.getElementById('tooltip');
  const AX = 'rgba(143,179,214,0.85)';
  const GRID = 'rgba(120,170,230,0.14)';

  C.showTip = (x, y, html) => {
    const t = tip(); t.innerHTML = html; t.hidden = false;
    const w = t.offsetWidth, h = t.offsetHeight;
    t.style.left = Math.min(window.innerWidth - w - 8, x + 14) + 'px';
    t.style.top = Math.max(8, y - h - 10) + 'px';
  };
  C.hideTip = () => { tip().hidden = true; };

  function fit(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
      canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }
  const hhmm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  C.hhmm = hhmm;

  /* ---------------- 링 게이지 (SVG) ---------------- */
  C.ring = function (value, color, { size = 46, stroke = 5, text = '', sub = '' } = {}) {
    const r = (size - stroke) / 2 - 2, cx = size / 2, len = 2 * Math.PI * r;
    const v = Math.max(0, Math.min(1, value));
    return `<svg class="mini-ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${text}">
      <circle cx="${cx}" cy="${cx}" r="${r + stroke / 2 + 1.5}" fill="none" stroke="rgba(70,224,255,0.25)" stroke-width="1" stroke-dasharray="2 3"/>
      <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="rgba(80,140,210,0.18)" stroke-width="${stroke}"/>
      <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"
        stroke-dasharray="${len * v} ${len}" transform="rotate(-90 ${cx} ${cx})" style="filter:drop-shadow(0 0 3px ${color})"/>
      <text x="${cx}" y="${cx + (sub ? -1 : 4)}" text-anchor="middle">${text}</text>
      ${sub ? `<text x="${cx}" y="${cx + 13}" text-anchor="middle" style="font-size:9px;font-weight:400;fill:#8fb3d6">${sub}</text>` : ''}
    </svg>`;
  };

  /* ---------------- 스파크라인 (단일 계열 + 주의/위험 임계선) ---------------- */
  C.spark = function (canvas, pts, ind) {
    const { ctx, w, h } = fit(canvas);
    ctx.clearRect(0, 0, w, h);
    const vals = pts.map((p) => p.v).filter((v) => v !== null);
    if (!vals.length) return;
    const max = Math.max(ind.warn * 1.15, ...vals), min = Math.min(ind.normal, ...vals);
    const y = (v) => h - 2 - (v - min) / (max - min || 1) * (h - 4);
    const x = (i) => i / (pts.length - 1 || 1) * w;
    // 임계선
    ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
    [[ind.warn, 'rgba(251,179,21,0.7)'], [ind.crit, 'rgba(220,60,61,0.8)']].forEach(([v, c]) => {
      if (v > max) return; ctx.strokeStyle = c; ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(w, y(v)); ctx.stroke();
    });
    ctx.setLineDash([]);
    // 영역 + 선
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(70,224,255,0.35)'); g.addColorStop(1, 'rgba(70,224,255,0)');
    ctx.beginPath();
    let started = false;
    pts.forEach((p, i) => { if (p.v === null) return; started ? ctx.lineTo(x(i), y(p.v)) : (ctx.moveTo(x(i), y(p.v)), started = true); });
    ctx.lineWidth = 1.6; ctx.strokeStyle = '#46e0ff'; ctx.shadowColor = '#46e0ff'; ctx.shadowBlur = 4; ctx.stroke(); ctx.shadowBlur = 0;
    ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    canvas._pts = pts; canvas._ind = ind;
    if (!canvas._hover) {
      canvas._hover = true;
      canvas.addEventListener('mousemove', (e) => {
        const r = canvas.getBoundingClientRect(), P = canvas._pts, I = canvas._ind;
        const i = Math.round((e.clientX - r.left) / r.width * (P.length - 1));
        const p = P[Math.max(0, Math.min(P.length - 1, i))];
        if (!p) return;
        C.showTip(e.clientX, e.clientY, `<b>${I.name}</b> ${p.v === null ? '결측' : p.v.toFixed(I.digits) + ' ' + I.unit}<br><span class="mut">${hhmm(p.t)} · 주의 ${I.warn} / 위험 ${I.crit}</span>`);
      });
      canvas.addEventListener('mouseleave', C.hideTip);
    }
  };

  /* ---------------- 예보 차트 : 과거 6h 실측 + 향후 6h 예보 ---------------- */
  C.forecast = function (el, past, fc, nowT) {
    let canvas = el.querySelector('canvas');
    if (!canvas) { canvas = document.createElement('canvas'); el.appendChild(canvas); }
    const { ctx, w, h } = fit(canvas);
    ctx.clearRect(0, 0, w, h);
    const pad = { l: 30, r: 34, t: 8, b: 18 };
    const t0 = nowT - 6 * 3600e3, t1 = nowT + 6 * 3600e3;
    const X = (t) => pad.l + (t - t0) / (t1 - t0) * (w - pad.l - pad.r);
    const Y = (s) => pad.t + (1 - s) * (h - pad.t - pad.b);

    // 등급 경계선 + 우측 라벨
    ctx.font = '10px sans-serif'; ctx.textBaseline = 'middle';
    LS.LEVELS.forEach((L, i) => {
      const next = LS.LEVELS[i + 1]; const mid = (L.min + (next ? next.min : 1)) / 2;
      if (i > 0) { ctx.strokeStyle = GRID; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(pad.l, Y(L.min)); ctx.lineTo(w - pad.r, Y(L.min)); ctx.stroke(); }
      ctx.fillStyle = L.color; ctx.fillRect(w - pad.r + 4, Y(mid) - 3, 6, 6);
      ctx.fillStyle = AX; ctx.textAlign = 'left'; ctx.fillText(L.name, w - pad.r + 12, Y(mid));
    });
    // y축
    ctx.textAlign = 'right';
    [0, 0.5, 1].forEach((s) => { ctx.fillStyle = AX; ctx.fillText(Math.round(s * 100), pad.l - 5, Y(s)); });
    // x축
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let k = -6; k <= 6; k += 3) {
      const t = nowT + k * 3600e3;
      ctx.fillStyle = AX; ctx.fillText(k === 0 ? '현재' : (k > 0 ? '+' : '') + k + 'h', X(t), h - pad.b + 4);
    }
    ctx.strokeStyle = 'rgba(120,170,230,0.35)'; ctx.beginPath(); ctx.moveTo(pad.l, Y(0)); ctx.lineTo(w - pad.r, Y(0)); ctx.stroke();

    const draw = (pts, dashed) => {
      if (pts.length < 2) return;
      const g = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
      g.addColorStop(0, dashed ? 'rgba(241,138,89,0.35)' : 'rgba(70,224,255,0.4)');
      g.addColorStop(1, 'rgba(70,224,255,0)');
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.score)) : ctx.moveTo(X(p.t), Y(p.score))));
      ctx.setLineDash(dashed ? [5, 4] : []); ctx.lineWidth = 2;
      ctx.strokeStyle = dashed ? '#ffb48a' : '#46e0ff'; ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 6; ctx.stroke(); ctx.shadowBlur = 0; ctx.setLineDash([]);
      ctx.lineTo(X(pts[pts.length - 1].t), Y(0)); ctx.lineTo(X(pts[0].t), Y(0)); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    };
    const pastPts = past.filter((p) => p.t >= t0);
    draw(pastPts, false);
    draw(fc, true);
    // 현재선
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(X(nowT), pad.t); ctx.lineTo(X(nowT), h - pad.b); ctx.stroke(); ctx.setLineDash([]);
    // 범례
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '10px sans-serif';
    ctx.fillStyle = '#46e0ff'; ctx.fillRect(pad.l + 4, pad.t + 4, 12, 2); ctx.fillStyle = AX; ctx.fillText('실측', pad.l + 20, pad.t + 5);
    ctx.strokeStyle = '#ffb48a'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(pad.l + 50, pad.t + 5); ctx.lineTo(pad.l + 62, pad.t + 5); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillText('예보', pad.l + 66, pad.t + 5);

    const all = [...pastPts, ...fc];
    canvas._data = { all, X, Y, pad, w, h, nowT };
    if (!canvas._hover) {
      canvas._hover = true;
      canvas.addEventListener('mousemove', (e) => {
        const D = canvas._data; if (!D || !D.all.length) return;
        const r = canvas.getBoundingClientRect(); const mx = e.clientX - r.left;
        let best = D.all[0];
        for (const p of D.all) if (Math.abs(D.X(p.t) - mx) < Math.abs(D.X(best.t) - mx)) best = p;
        const L = LS.levelOf(best.score);
        C.showTip(e.clientX, e.clientY, `<b>${hhmm(best.t)}</b> ${best.t > D.nowT ? '(예보)' : '(실측)'}<br>위험도 ${(best.score * 100).toFixed(0)} · ${L.icon} ${L.name}`);
      });
      canvas.addEventListener('mouseleave', C.hideTip);
    }
  };
})();
