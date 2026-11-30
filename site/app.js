/* MH US Returns dashboard — client-side filtering over pre-aggregated cubes. */
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let D = null;          // dashboard.json
  let PH = null;         // photos.json (lazy)
  let skuCat, skuPri, skuVen;  // Int16Array per SKU index
  const S = {
    from: 0, to: 0, measure: 'rate', split: 'none',
    f: { channels: null, categories: null, priorities: null, vendors: null, rtypes: null, reasons: null, zones: null },
    sku: { sort: 'ru', asc: false, q: '', min: 50, limit: 25 },
  };
  const charts = {};
  const tables = {};
  const tableOn = {};
  let lastAgg = null;

  // ---------------------------------------------------------------- formatting
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtMonth = (m) => { const [y, mm] = m.split('-'); return `${MON[+mm - 1]} ${y}`; };
  const fmtInt = (v) => Math.round(v).toLocaleString('en-US');
  const compact = (v) => {
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    return fmtInt(v);
  };
  const money = (v) => '$' + compact(v);
  const moneyFull = (v) => '$' + fmtInt(v);
  const pct = (v, d = 1) => (v == null || !isFinite(v) ? '–' : (v * 100).toFixed(d) + '%');
  const MEASURE = {
    rate: { label: 'Return rate', fmt: (v) => pct(v), axis: (v) => (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + '%' },
    units: { label: 'Returned units', fmt: (v) => compact(v), axis: (v) => compact(v) },
    amount: { label: 'Returns $', fmt: (v) => money(v), axis: (v) => money(v) },
  };
  const mval = (a, denomU) => {
    if (S.measure === 'units') return a.ru;
    if (S.measure === 'amount') return a.ra;
    const u = denomU ?? a.u;
    return u > 0 ? a.ru / u : null;
  };

  // ---------------------------------------------------------------- colours
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const slot = (i) => css(`--s${(i % 8) + 1}`);
  const RTYPE_COLOR = (i) => (i === 2 ? css('--muted') : slot(i));

  // ---------------------------------------------------------------- aggregation
  const blank = () => ({ u: 0, s: 0, ru: 0, ra: 0 });
  function skuPassArray() {
    const { categories: c, priorities: p, vendors: v } = S.f;
    if (!c && !p && !v) return null;
    const n = D.dims.skus.length, arr = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      arr[i] = (!c || c.has(skuCat[i])) && (!p || p.has(skuPri[i])) && (!v || v.has(skuVen[i])) ? 1 : 0;
    }
    return arr;
  }

  function aggregate(from, to, opts = {}) {
    const d = D.dims, f = S.f, sp = skuPassArray();
    const onlySku = opts.sku ?? -1;
    const nm = d.months.length, nc = d.channels.length, nz = d.zones.length, nr = d.reasons.length, nt = d.rtypes.length;
    const nk = d.skus.length, ncat = d.categories.length, np = d.priorities.length;
    const mk = (n) => Array.from({ length: n }, blank);
    const A = {
      tot: blank(), month: mk(nm), channel: mk(nc), zone: mk(nz), cat: mk(ncat), pri: mk(np),
      reason: mk(nr), rtype: mk(nt), sku: opts.full ? mk(nk) : null,
      mc: opts.full ? Array.from({ length: nm }, () => mk(nc)) : null,
      mt: opts.full ? Array.from({ length: nm }, () => mk(nt)) : null,
      skuReason: opts.full ? new Float64Array(nk * nr) : null,
      mReason: null,
    };
    if (onlySku >= 0) A.mReason = Array.from({ length: nm }, () => new Float64Array(nr));
    for (const r of D.sales) {
      const m = r[0];
      if (m < from || m > to) continue;
      if (onlySku >= 0 ? r[2] !== onlySku : (sp && !sp[r[2]])) continue;
      if (f.channels && !f.channels.has(r[1])) continue;
      if (f.zones && !f.zones.has(r[3])) continue;
      const u = r[4], s = r[5], k = r[2];
      const add = (g) => { g.u += u; g.s += s; };
      add(A.tot); add(A.month[m]); add(A.channel[r[1]]); add(A.zone[r[3]]); add(A.cat[skuCat[k]]); add(A.pri[skuPri[k]]);
      if (A.sku) { add(A.sku[k]); add(A.mc[m][r[1]]); }
    }
    for (const r of D.returns) {
      const m = r[0];
      if (m < from || m > to) continue;
      if (onlySku >= 0 ? r[2] !== onlySku : (sp && !sp[r[2]])) continue;
      if (f.channels && !f.channels.has(r[1])) continue;
      if (f.zones && !f.zones.has(r[3])) continue;
      if (f.rtypes && !f.rtypes.has(r[4])) continue;
      if (f.reasons && !f.reasons.has(r[5])) continue;
      const u = r[6], a = r[7], k = r[2];
      const add = (g) => { g.ru += u; g.ra += a; };
      add(A.tot); add(A.month[m]); add(A.channel[r[1]]); add(A.zone[r[3]]); add(A.cat[skuCat[k]]); add(A.pri[skuPri[k]]);
      add(A.reason[r[5]]); add(A.rtype[r[4]]);
      if (A.sku) { add(A.sku[k]); add(A.mc[m][r[1]]); add(A.mt[m][r[4]]); A.skuReason[k * nr + r[5]] += u; }
      if (A.mReason) A.mReason[m][r[5]] += u;
    }
    return A;
  }

  // ---------------------------------------------------------------- chart helpers
  const tipLabels = {
    id: 'tipLabels',
    afterDatasetsDraw(chart, _args, opts) {
      if (!opts || !opts.fmt) return;
      const { ctx } = chart, horiz = chart.options.indexAxis === 'y';
      ctx.save();
      ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillStyle = css('--text-2');
      const meta = chart.getDatasetMeta(0);
      meta.data.forEach((el, i) => {
        const v = chart.data.datasets[0].data[i];
        if (v == null) return;
        const t = opts.fmt(v);
        if (horiz) { ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(t, el.x + 6, el.y); }
        else { ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(t, el.x, el.y - 4); }
      });
      ctx.restore();
    },
  };

  function chartDefaults() {
    const C = window.Chart;
    C.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';
    C.defaults.font.size = 11.5;
    C.defaults.color = css('--muted');
    C.defaults.borderColor = css('--grid');
    C.defaults.animation = false;
    C.defaults.maintainAspectRatio = false;
    const tt = C.defaults.plugins.tooltip;
    Object.assign(tt, {
      backgroundColor: css('--surface'), titleColor: css('--text'), bodyColor: css('--text-2'),
      footerColor: css('--muted'), borderColor: css('--border'), borderWidth: 1, padding: 10, cornerRadius: 8,
      boxPadding: 4, usePointStyle: true, titleFont: { weight: '600' }, caretSize: 0,
    });
    C.defaults.plugins.legend.labels.color = css('--text-2');
    C.defaults.plugins.legend.labels.usePointStyle = true;
    C.defaults.plugins.legend.labels.boxWidth = 8;
    C.defaults.plugins.legend.labels.boxHeight = 8;
  }

  function axes(horiz, valueFmt) {
    const val = {
      beginAtZero: true, grid: { color: css('--grid'), drawTicks: false }, border: { display: false },
      ticks: { color: css('--muted'), callback: (v) => valueFmt(v), maxTicksLimit: 6, padding: 6 },
    };
    const cat = {
      grid: { display: false }, border: { color: css('--axis') },
      ticks: { color: css('--text-2'), autoSkip: true, padding: 4 },
    };
    return horiz ? { x: val, y: cat } : { x: cat, y: val };
  }

  function setEmpty(canvas, isEmpty) {
    const wrap = canvas.parentElement;
    let e = $('.empty', wrap);
    if (isEmpty && !e) { e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No data for these filters'; wrap.appendChild(e); }
    if (!isEmpty && e) e.remove();
  }

  function mkChart(key, canvasId, config) {
    if (charts[key]) charts[key].destroy();
    const canvas = document.getElementById(canvasId);
    charts[key] = new window.Chart(canvas, config);
    return charts[key];
  }

  /** Single-series bar chart. items: [{label, v, a(agg)}] */
  function barChart(key, items, { horiz = true, denomU = null } = {}) {
    const M = MEASURE[S.measure];
    const canvas = document.getElementById(`c-${key}`);
    setEmpty(canvas, !items.length || items.every((x) => !x.v));
    const color = slot(0);
    mkChart(key, `c-${key}`, {
      type: 'bar',
      data: {
        labels: items.map((x) => x.label),
        datasets: [{
          data: items.map((x) => x.v), backgroundColor: color, hoverBackgroundColor: color,
          borderRadius: 4, borderSkipped: 'start', maxBarThickness: 24, categoryPercentage: 0.8, barPercentage: 0.9,
        }],
      },
      options: {
        indexAxis: horiz ? 'y' : 'x',
        layout: { padding: horiz ? { right: 56 } : { top: 18 } },
        scales: axes(horiz, M.axis),
        plugins: {
          legend: { display: false },
          tipLabels: { fmt: M.fmt },
          tooltip: {
            mode: 'index', intersect: false, axis: horiz ? 'y' : 'x',
            callbacks: {
              label: (c) => ` ${M.label}: ${M.fmt(c.raw)}`,
              afterLabel: (c) => detailLines(items[c.dataIndex].a, denomU),
            },
          },
        },
      },
    });
    tables[key] = {
      cols: ['', 'Units sold', 'Returned units', 'Return rate', 'Returns $'],
      rows: items.map((x) => {
        const u = denomU ?? x.a.u;
        return [x.label, denomU != null ? '–' : fmtInt(x.a.u), fmtInt(x.a.ru), pct(u ? x.a.ru / u : null), moneyFull(x.a.ra)];
      }),
    };
    renderTable(key);
  }

  function detailLines(a, denomU) {
    const lines = [];
    if (denomU == null) lines.push(`Sold ${fmtInt(a.u)} units · ${money(a.s)}`);
    lines.push(`Returned ${fmtInt(a.ru)} units · ${money(a.ra)}`);
    const u = denomU ?? a.u;
    if (S.measure !== 'rate' && u) lines.push(`Return rate ${pct(a.ru / u)}`);
    return lines;
  }

  function renderTable(key) {
    const wrap = document.getElementById(`t-${key}`);
    const cw = document.getElementById(`c-${key}`)?.parentElement;
    if (!wrap) return;
    const on = !!tableOn[key];
    wrap.hidden = !on;
    if (cw) cw.hidden = on;
    if (!on) return;
    const t = tables[key];
    wrap.innerHTML = `<table><thead><tr>${t.cols.map((c, i) => `<th class="${i ? 'n' : ''}">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${t.rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'n' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  // ---------------------------------------------------------------- render: KPIs
  function renderKpis(A) {
    const len = S.to - S.from + 1;
    const pFrom = S.from - len, pTo = S.from - 1;
    const P = pFrom >= 0 ? aggregate(pFrom, pTo).tot : null;
    const t = A.tot;
    const rate = t.u ? t.ru / t.u : null, rateD = t.s ? t.ra / t.s : null;
    const pr = P && P.u ? P.ru / P.u : null, prD = P && P.s ? P.ra / P.s : null;
    const chg = (cur, prev) => (prev ? (cur - prev) / prev : null);
    const tiles = [
      { l: 'Units sold', v: compact(t.u), d: P && chg(t.u, P.u), good: 'up', kind: 'rel' },
      { l: 'Sales', v: money(t.s), d: P && chg(t.s, P.s), good: 'up', kind: 'rel' },
      { l: 'Returned units', v: compact(t.ru), d: P && chg(t.ru, P.ru), good: 'down', kind: 'rel' },
      { l: 'Returns $', v: money(t.ra), d: P && chg(t.ra, P.ra), good: 'down', kind: 'rel' },
      { l: 'Return rate (units)', v: pct(rate), d: pr != null && rate != null ? rate - pr : null, good: 'down', kind: 'pp', hero: true },
      { l: 'Return rate ($)', v: pct(rateD), d: prD != null && rateD != null ? rateD - prD : null, good: 'down', kind: 'pp' },
    ];
    const prevLabel = P ? `vs ${fmtMonth(D.dims.months[pFrom])} – ${fmtMonth(D.dims.months[pTo])}` : '';
    $('#kpis').innerHTML = tiles.map((x) => {
      let dHtml = '<div class="d">&nbsp;</div>';
      if (x.d != null && isFinite(x.d)) {
        const up = x.d > 0, flat = Math.abs(x.d) < 1e-9;
        const cls = flat ? '' : (up ? (x.good === 'up' ? 'up-good' : 'up-bad') : (x.good === 'down' ? 'down-good' : 'down-bad'));
        const txt = x.kind === 'pp' ? `${up ? '+' : ''}${(x.d * 100).toFixed(1)} pts` : `${up ? '+' : ''}${(x.d * 100).toFixed(1)}%`;
        dHtml = `<div class="d" title="${esc(prevLabel)}"><span class="${cls}">${flat ? '●' : up ? '▲' : '▼'} ${txt}</span><span>prior period</span></div>`;
      }
      return `<div class="kpi${x.hero ? ' hero' : ''}"><div class="l">${esc(x.l)}</div><div class="v">${esc(x.v)}</div>${dHtml}</div>`;
    }).join('');
  }

  // ---------------------------------------------------------------- render: trend
  function renderTrend(A) {
    const M = MEASURE[S.measure], d = D.dims;
    const idx = []; for (let m = S.from; m <= S.to; m++) idx.push(m);
    const labels = idx.map((m) => fmtMonth(d.months[m]));
    let datasets, tcols, trows;
    const line = (label, data, color, fill) => ({
      label, data, borderColor: color, backgroundColor: fill ? css('--wash') : color, fill: !!fill,
      borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderWidth: 2,
      pointHoverBorderColor: css('--surface'), pointBackgroundColor: color, tension: 0.25, spanGaps: true,
    });
    if (S.split === 'channel') {
      const active = d.channels.map((_, c) => c).filter((c) => !S.f.channels || S.f.channels.has(c));
      datasets = active.map((c) => line(d.channels[c], idx.map((m) => mval(A.mc[m][c])), slot(c)));
      tcols = ['Month', ...active.map((c) => d.channels[c])];
      trows = idx.map((m, i) => [labels[i], ...active.map((c) => M.fmt(mval(A.mc[m][c]) ?? 0))]);
    } else if (S.split === 'rtype') {
      const active = d.rtypes.map((_, t) => t).filter((t) => !S.f.rtypes || S.f.rtypes.has(t));
      datasets = active.map((t) => line(d.rtypes[t], idx.map((m) => mval(A.mt[m][t], A.month[m].u)), RTYPE_COLOR(t)));
      tcols = ['Month', ...active.map((t) => d.rtypes[t])];
      trows = idx.map((m, i) => [labels[i], ...active.map((t) => M.fmt(mval(A.mt[m][t], A.month[m].u) ?? 0))]);
    } else {
      datasets = [line(M.label, idx.map((m) => mval(A.month[m])), slot(0), true)];
      tcols = ['Month', 'Units sold', 'Returned units', 'Return rate', 'Returns $'];
      trows = idx.map((m, i) => { const a = A.month[m]; return [labels[i], fmtInt(a.u), fmtInt(a.ru), pct(a.u ? a.ru / a.u : null), moneyFull(a.ra)]; });
    }
    const canvas = $('#c-trend');
    setEmpty(canvas, !datasets.some((ds) => ds.data.some((v) => v)));
    mkChart('trend', 'c-trend', {
      type: 'line',
      data: { labels, datasets },
      options: {
        interaction: { mode: 'index', intersect: false },
        scales: axes(false, M.axis),
        plugins: {
          legend: { display: datasets.length > 1, position: 'top', align: 'end' },
          tooltip: {
            itemSort: (a, b) => (b.raw ?? 0) - (a.raw ?? 0),
            callbacks: {
              label: (c) => ` ${c.dataset.label}: ${M.fmt(c.raw ?? 0)}`,
              afterBody: (items) => {
                if (S.split !== 'none' || !items.length) return [];
                const a = A.month[idx[items[0].dataIndex]];
                return detailLines(a);
              },
            },
          },
        },
      },
    });
    tables.trend = { cols: tcols, rows: trows };
    renderTable('trend');
  }

  // ---------------------------------------------------------------- render: return type figure
  function renderRtype(A) {
    const d = D.dims, tot = A.tot.ru || 0;
    const parts = d.rtypes.map((name, i) => ({ name, i, a: A.rtype[i] })).filter((p) => p.a.ru > 0);
    $('#rtypeFig').innerHTML = parts.map((p) => {
      const share = tot ? p.a.ru / tot : 0;
      const label = `${Math.round(share * 100)}%`;
      const show = share >= 0.09;
      return `<div class="part" style="flex:${p.a.ru} 1 0;background:${RTYPE_COLOR(p.i)}" title="${esc(p.name)}: ${fmtInt(p.a.ru)} units (${pct(share)})" tabindex="0" aria-label="${esc(p.name)} ${pct(share)}">${show ? label : ''}</div>`;
    }).join('') || '<div class="no-photos">No returns for these filters</div>';
    const u = A.tot.u;
    $('#rtypeList').innerHTML = parts.map((p) => `
      <div class="mini-row"><span class="sw" style="background:${RTYPE_COLOR(p.i)}"></span><span>${esc(p.name)}</span>
        <span class="n">${fmtInt(p.a.ru)} units · ${money(p.a.ra)}</span>
        <span class="n strong" title="Rate vs units sold">${pct(u ? p.a.ru / u : null)}</span></div>`).join('') +
      `<p class="rtype-note">Right column: returned units ÷ units sold. Wayfair splits incident vs buyer-remorse at source; other channels are classified from the return reason.</p>`;
  }

  // ---------------------------------------------------------------- render: breakdowns
  function renderBreakdowns(A) {
    const d = D.dims;
    const by = (arr, names) => arr.map((a, i) => ({ label: names[i], a, v: mval(a), i }));
    const sortV = (x) => x.sort((p, q) => (q.v ?? -1) - (p.v ?? -1));

    barChart('channel', sortV(by(A.channel, d.channels).filter((x) => x.a.u || x.a.ru)), { horiz: true });
    barChart('priority', by(A.pri, d.priorities).filter((x) => x.a.u || x.a.ru), { horiz: false });
    barChart('zone', sortV(by(A.zone, d.zones).filter((x) => x.a.u || x.a.ru)), { horiz: true });

    let cats = by(A.cat, d.categories).filter((x) => x.a.u || x.a.ru);
    if (S.measure === 'rate') cats = cats.filter((x) => x.a.u >= 100);
    barChart('category', sortV(cats).slice(0, 15), { horiz: true });

    const reasons = d.reasons.map((name, i) => ({ label: name, a: A.reason[i], v: mval(A.reason[i], A.tot.u), i }))
      .filter((x) => x.a.ru > 0);
    barChart('reason', sortV(reasons), { horiz: true, denomU: A.tot.u });

    const sub = { rate: 'Returned units ÷ units sold', units: 'Returned units', amount: 'Returns $' }[S.measure];
    $$('[data-sub="bar"]').forEach((el) => (el.textContent = sub));
    $('[data-sub="trend"]').textContent = sub + ' by PO month · recent months rise as late returns arrive';
    $('[data-sub="cat"]').textContent = S.measure === 'rate' ? 'Top 15 by return rate · categories with ≥100 units sold' : `Top 15 by ${sub.toLowerCase()}`;
    $('[data-sub="reason"]').textContent = S.measure === 'rate' ? 'Each reason’s share of units sold (sums to the return rate)' : sub + ' by grouped reason';
  }

  // ---------------------------------------------------------------- render: SKU table
  const SKU_COLS = [
    { k: 'sku', h: 'SKU' }, { k: 'name', h: 'Product' }, { k: 'cat', h: 'Category' }, { k: 'pri', h: 'Priority' },
    { k: 'ven', h: 'Vendor' },
    { k: 'u', h: 'Sold', n: true }, { k: 'ru', h: 'Returned', n: true }, { k: 'rate', h: 'Return rate', n: true },
    { k: 'ra', h: 'Returns $', n: true }, { k: 'reason', h: 'Top reason' }, { k: 'ph', h: 'Photos', n: true },
  ];
  function skuRows(A) {
    const d = D.dims, nr = d.reasons.length, q = S.sku.q.trim().toLowerCase();
    const rows = [];
    d.skus.forEach((meta, k) => {
      const a = A.sku[k];
      if (!a.u && !a.ru) return;
      if (a.u < S.sku.min) return;
      const cat = d.categories[meta[1]], pri = d.priorities[meta[2]], name = meta[3] || '', ven = d.vendors[meta[5]];
      if (q && !(`${meta[0]} ${name} ${cat} ${ven}`.toLowerCase().includes(q))) return;
      let best = -1, bv = 0;
      for (let r = 0; r < nr; r++) { const v = A.skuReason[k * nr + r]; if (v > bv) { bv = v; best = r; } }
      rows.push({ k, sku: meta[0], name, cat, pri, ven, u: a.u, s: a.s, ru: a.ru, ra: a.ra, rate: a.u ? a.ru / a.u : 0, reason: best >= 0 ? d.reasons[best] : '', ph: meta[4] });
    });
    const { sort, asc } = S.sku, dir = asc ? 1 : -1;
    rows.sort((p, q2) => {
      const a = p[sort], b = q2[sort];
      if (typeof a === 'string') return dir * a.localeCompare(b);
      return dir * (a - b) || (q2.ru - p.ru);
    });
    return rows;
  }

  function renderSkuTable(A) {
    const rows = skuRows(A);
    lastAgg = { A, rows };
    const maxRate = Math.max(0.0001, ...rows.slice(0, S.sku.limit).map((r) => r.rate));
    const head = `<thead><tr>${SKU_COLS.map((c) => `<th data-k="${c.k}" class="${c.n ? 'n' : ''} ${S.sku.sort === c.k ? 'sorted' + (S.sku.asc ? ' asc' : '') : ''}">${c.h}</th>`).join('')}</tr></thead>`;
    const body = rows.slice(0, S.sku.limit).map((r) => `<tr data-k="${r.k}" tabindex="0">
      <td class="sku">${esc(r.sku)}</td><td class="name" title="${esc(r.name)}">${esc(r.name)}</td>
      <td>${esc(r.cat)}</td><td><span class="pill">${esc(r.pri)}</span></td><td>${esc(r.ven)}</td>
      <td class="n">${fmtInt(r.u)}</td><td class="n">${fmtInt(r.ru)}</td>
      <td class="n"><span class="ratebar"><i style="width:${Math.round(48 * r.rate / maxRate)}px"></i>${pct(r.rate)}</span></td>
      <td class="n">${moneyFull(r.ra)}</td><td>${esc(r.reason)}</td><td class="n">${r.ph ? fmtInt(r.ph) : ''}</td></tr>`).join('');
    $('#skuTable').innerHTML = head + `<tbody>${body || `<tr><td colspan="${SKU_COLS.length}" class="no-photos">No SKUs match</td></tr>`}</tbody>`;
    $('#skuCount').textContent = `Showing ${Math.min(S.sku.limit, rows.length).toLocaleString()} of ${rows.length.toLocaleString()} SKUs`;
    $('#moreBtn').hidden = rows.length <= S.sku.limit;
  }

  function downloadCsv() {
    if (!lastAgg) return;
    const cols = ['SKU', 'Product', 'Category', 'Priority', 'Vendor', 'Units sold', 'Sales', 'Returned units', 'Returns $', 'Return rate', 'Top reason', 'Wayfair photos'];
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [cols.map(q).join(',')].concat(lastAgg.rows.map((r) => [r.sku, r.name, r.cat, r.pri, r.ven, r.u, r.s.toFixed(2), r.ru, r.ra.toFixed(2), (r.rate * 100).toFixed(2) + '%', r.reason, r.ph].map(q).join(',')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `MH_US_Returns_SKUs_${D.dims.months[S.from]}_to_${D.dims.months[S.to]}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- SKU dialog
  async function openSku(k) {
    const d = D.dims, meta = d.skus[k];
    const A = aggregate(S.from, S.to, { sku: k });
    const t = A.tot;
    $('#dlgTitle').textContent = meta[0];
    $('#dlgSub').textContent = [meta[3], d.categories[meta[1]], `Priority: ${d.priorities[meta[2]]}`, `Vendor: ${d.vendors[meta[5]]}`].filter(Boolean).join(' · ');
    $('#dlgKpis').innerHTML = [
      ['Units sold', fmtInt(t.u)], ['Returned units', fmtInt(t.ru)], ['Return rate', pct(t.u ? t.ru / t.u : null)], ['Returns $', moneyFull(t.ra)],
    ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');
    const dlg = $('#skuDialog');
    if (!dlg.open) dlg.showModal();

    const idx = []; for (let m = S.from; m <= S.to; m++) idx.push(m);
    const color = slot(0);
    mkChart('skuTrend', 'c-sku-trend', {
      type: 'bar',
      data: { labels: idx.map((m) => fmtMonth(d.months[m])), datasets: [{ data: idx.map((m) => A.month[m].ru), backgroundColor: color, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 24 }] },
      options: {
        scales: axes(false, (v) => compact(v)),
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` Returned ${fmtInt(c.raw)} units`, afterLabel: (c) => { const a = A.month[idx[c.dataIndex]]; return `Sold ${fmtInt(a.u)} · rate ${pct(a.u ? a.ru / a.u : null)}`; } } } },
      },
    });
    const reasons = d.reasons.map((n, i) => ({ n, v: A.reason[i].ru })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
    mkChart('skuReason', 'c-sku-reason', {
      type: 'bar',
      data: { labels: reasons.map((x) => x.n), datasets: [{ data: reasons.map((x) => x.v), backgroundColor: color, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 24 }] },
      options: {
        indexAxis: 'y', layout: { padding: { right: 40 } }, scales: axes(true, (v) => compact(v)),
        plugins: { legend: { display: false }, tipLabels: { fmt: fmtInt }, tooltip: { callbacks: { label: (c) => ` ${fmtInt(c.raw)} units (${pct(t.ru ? c.raw / t.ru : 0)})` } } },
      },
    });

    const box = $('#photos');
    box.innerHTML = '<p class="no-photos">Loading photos…</p>';
    try {
      if (!PH) PH = await (await fetch('data/photos.json')).json();
    } catch (e) { box.innerHTML = '<p class="no-photos">Could not load photos.</p>'; return; }
    const p = PH[meta[0]];
    $('#photoCount').textContent = p ? `· ${fmtInt(p.n)} on file${p.n > p.items.length ? `, latest ${p.items.length} shown` : ''}` : '';
    if (!p) { box.innerHTML = '<p class="no-photos">No Wayfair incident photos for this SKU.</p>'; return; }
    box.innerHTML = p.items.map((it) => `
      <figure class="photo" style="margin:0">
        <a href="${esc(it.u)}" target="_blank" rel="noopener noreferrer"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(it.u)}" alt="${esc(it.t)} – ${esc(it.d)}"></a>
        <figcaption class="meta"><b>${esc(it.t)}</b> · ${esc(it.d)}${it.c ? `<p>${esc(it.c)}</p>` : ''}</figcaption>
      </figure>`).join('');
    $$('img', box).forEach((img) => img.addEventListener('error', () => {
      const a = img.parentElement; a.innerHTML = '<span class="no-photos" style="display:grid;place-items:center;height:100%">Image unavailable – open link</span>';
    }, { once: true }));
  }

  // ---------------------------------------------------------------- filters UI
  function multiSelect(key, title, names, { search = false } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'ms';
    wrap.innerHTML = `<label class="fl">${esc(title)}</label>
      <button class="ms-btn" type="button" aria-haspopup="true" aria-expanded="false"></button>
      <div class="ms-pop" role="group" aria-label="${esc(title)}">
        ${search ? '<input type="search" placeholder="Search…">' : ''}
        <div class="ms-actions"><button type="button" data-a="all">Select all</button><button type="button" data-a="none">Clear</button></div>
        <div class="ms-list">${names.map((n, i) => `<label data-n="${esc(n.toLowerCase())}"><input type="checkbox" value="${i}" checked> ${esc(n)}</label>`).join('')}</div>
      </div>`;
    const btn = $('.ms-btn', wrap), boxes = $$('input[type=checkbox]', wrap);
    const plural = title.toLowerCase().endsWith('y') ? title.slice(0, -1).toLowerCase() + 'ies' : title.toLowerCase() + 's';
    const sync = () => {
      const sel = boxes.filter((b) => b.checked).map((b) => +b.value);
      S.f[key] = sel.length === names.length ? null : new Set(sel);
      btn.textContent = !S.f[key] ? `All ${plural}` : sel.length === 1 ? names[sel[0]] : sel.length === 0 ? 'None' : `${sel.length} ${plural}`;
      btn.classList.toggle('active', !!S.f[key]);
    };
    wrap._reset = () => { boxes.forEach((b) => (b.checked = true)); sync(); };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = !wrap.classList.contains('open');
      $$('.ms.open').forEach((m) => m.classList.remove('open'));
      wrap.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open);
      if (open && search) $('input[type=search]', wrap).focus();
    });
    $('.ms-pop', wrap).addEventListener('click', (e) => e.stopPropagation());
    boxes.forEach((b) => b.addEventListener('change', () => { sync(); render(); }));
    $$('.ms-actions button', wrap).forEach((b) => b.addEventListener('click', () => {
      const all = b.dataset.a === 'all';
      boxes.forEach((x) => { if (x.parentElement.style.display !== 'none') x.checked = all; });
      sync(); render();
    }));
    if (search) $('input[type=search]', wrap).addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      $$('.ms-list label', wrap).forEach((l) => (l.style.display = l.dataset.n.includes(q) ? '' : 'none'));
    });
    sync();
    return wrap;
  }

  function buildFilters() {
    const d = D.dims;
    $('#fromMonth').addEventListener('change', (e) => { S.from = +e.target.value; if (S.from > S.to) S.to = S.from; render(); });
    $('#toMonth').addEventListener('change', (e) => { S.to = +e.target.value; if (S.to < S.from) S.from = S.to; render(); });

    // Year chips lock the month dropdowns to that year; "All time" / "Last 12 mo" open them to every month.
    const last = d.months.length - 1, lastYear = d.months[last].slice(0, 4);
    const years = [...new Set(d.months.map((m) => m.slice(0, 4)))].reverse();
    const presets = [
      { l: 'All time', a: 0, b: last },
      { l: 'Last 12 mo', a: Math.max(0, last - 11), b: last },
      ...years.slice(0, 5).map((y) => ({ l: y === lastYear ? `${y} YTD` : y, y, a: yearRange(y)[0], b: yearRange(y)[1] })),
    ];
    $('#presets').innerHTML = presets.map((p) => `<button class="chip" data-a="${p.a}" data-b="${p.b}"${p.y ? ` data-y="${p.y}"` : ''}>${p.l}</button>`).join('');
    $$('#presets .chip').forEach((c) => c.addEventListener('click', () => {
      S.year = c.dataset.y || null; S.from = +c.dataset.a; S.to = +c.dataset.b; render();
    }));

    const dims = $('#dimFilters');
    dims.append(
      multiSelect('channels', 'Channel', d.channels),
      multiSelect('categories', 'Category', d.categories, { search: true }),
      multiSelect('priorities', 'Priority', d.priorities),
      multiSelect('vendors', 'Vendor', d.vendors, { search: true }),
      multiSelect('rtypes', 'Return type', d.rtypes),
    );
    document.addEventListener('click', () => $$('.ms.open').forEach((m) => m.classList.remove('open')));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $$('.ms.open').forEach((m) => m.classList.remove('open')); });

    $$('#measureSeg button').forEach((b) => b.addEventListener('click', () => {
      S.measure = b.dataset.m;
      $$('#measureSeg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
      render();
    }));
    $$('#splitSeg button').forEach((b) => b.addEventListener('click', () => {
      S.split = b.dataset.s;
      $$('#splitSeg button').forEach((x) => x.classList.toggle('on', x === b));
      render();
    }));
    $$('.tbl-toggle').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.chart; tableOn[k] = !tableOn[k]; b.classList.toggle('on', tableOn[k]); renderTable(k);
    }));
    $('#resetBtn').addEventListener('click', () => {
      $$('.ms', dims).forEach((m) => m._reset());
      S.year = null; S.from = Math.max(0, last - 11); S.to = last; render();
    });

    // SKU table events
    $('#skuSearch').addEventListener('input', (e) => { S.sku.q = e.target.value; S.sku.limit = 25; renderSkuTable(lastAgg.A); });
    $('#minSold').addEventListener('change', (e) => { S.sku.min = +e.target.value; S.sku.limit = 25; renderSkuTable(lastAgg.A); });
    $('#moreBtn').addEventListener('click', () => { S.sku.limit += 50; renderSkuTable(lastAgg.A); });
    $('#csvBtn').addEventListener('click', downloadCsv);
    $('#skuTable').addEventListener('click', (e) => {
      const th = e.target.closest('th');
      if (th) {
        const k = th.dataset.k;
        if (S.sku.sort === k) S.sku.asc = !S.sku.asc; else { S.sku.sort = k; S.sku.asc = ['sku', 'name', 'cat', 'pri', 'ven', 'reason'].includes(k); }
        renderSkuTable(lastAgg.A); return;
      }
      const tr = e.target.closest('tbody tr[data-k]');
      if (tr) openSku(+tr.dataset.k);
    });
    $('#skuTable').addEventListener('keydown', (e) => {
      const tr = e.target.closest('tbody tr[data-k]');
      if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openSku(+tr.dataset.k); }
    });
    $('#dlgClose').addEventListener('click', () => $('#skuDialog').close());
    $('#skuDialog').addEventListener('click', (e) => { if (e.target.id === 'skuDialog') e.target.close(); });
  }

  // ---------------------------------------------------------------- theme
  function initTheme() {
    let pref = null;
    try { pref = localStorage.getItem('mh-theme'); } catch (e) { /* storage blocked */ }
    if (pref) document.documentElement.dataset.theme = pref;
    $('#themeBtn').addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme;
      const sysDark = matchMedia('(prefers-color-scheme: dark)').matches;
      const next = (cur || (sysDark ? 'dark' : 'light')) === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('mh-theme', next); } catch (e) { /* ignore */ }
      render();
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => render());
  }

  // ---------------------------------------------------------------- main render
  function yearRange(y) {
    const m = D.dims.months;
    return [m.findIndex((x) => x.startsWith(y)), m.map((x) => x.slice(0, 4)).lastIndexOf(y)];
  }

  /** Month dropdowns list only the selected year's months (or every month when no year is chosen). */
  function syncPeriodControls() {
    const key = S.year || 'all';
    if (S._monthOpts !== key) {
      const opts = D.dims.months.map((m, i) => [m, i]).filter(([m]) => !S.year || m.startsWith(S.year))
        .map(([m, i]) => `<option value="${i}">${fmtMonth(m)}</option>`).join('');
      $('#fromMonth').innerHTML = opts; $('#toMonth').innerHTML = opts;
      S._monthOpts = key;
    }
    $('#fromMonth').value = S.from; $('#toMonth').value = S.to;
    $$('#presets .chip').forEach((c) => c.classList.toggle('on', c.dataset.y
      ? c.dataset.y === S.year
      : !S.year && +c.dataset.a === S.from && +c.dataset.b === S.to));
  }

  function render() {
    syncPeriodControls();
    chartDefaults();
    const A = aggregate(S.from, S.to, { full: true });
    renderKpis(A);
    renderTrend(A);
    renderRtype(A);
    renderBreakdowns(A);
    renderSkuTable(A);
  }

  async function init() {
    window.Chart.register(tipLabels);
    initTheme();
    try {
      D = await (await fetch('data/dashboard.json', { cache: 'no-cache' })).json();
    } catch (e) {
      $('#dataInfo').textContent = 'Could not load data/dashboard.json – run scripts/build_data.py first.';
      return;
    }
    const n = D.dims.skus.length;
    skuCat = new Int16Array(n); skuPri = new Int16Array(n); skuVen = new Int16Array(n);
    D.dims.skus.forEach((s, i) => { skuCat[i] = s[1]; skuPri[i] = s[2]; skuVen[i] = s[5]; });
    $('#dataInfo').textContent = `PO dates ${fmtMonth(D.meta.first_month)} – ${fmtMonth(D.meta.last_month)} · ${D.dims.channels.length} channels · refreshed ${D.generated}`;
    const last = D.dims.months.length - 1;
    S.year = null; S.from = Math.max(0, last - 11); S.to = last;
    buildFilters();
    render();
  }
  init();
})();
