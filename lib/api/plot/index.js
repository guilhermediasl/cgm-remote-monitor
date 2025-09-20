'use strict';
// Generates a simple SVG line chart of recent glucose (SGV) values.
// Auth: requires api:entries:read permission (same as entries).
// Query params:
//   minutes (default 180)
//   width (default 800)
//   height (default 480)
//   points (max points to plot, default 72)
//   theme=dark (optional)
//   style=full|simple (default full) for Nightscout-like panel

module.exports = function create (app, wares, ctx) {
  const express = require('express');
  const router = express.Router();
  const needRead = ctx.authorization.isPermitted('api:entries:read');
  // Nightscout IOB plugin for accurate IOB math
  const iob = require('../../plugins/iob')(ctx);

  function fetchRecent (minutes, limit) {
    const cutoff = Date.now() - minutes * 60 * 1000;
    return new Promise((resolve, reject) => {
      ctx.entries.list({
        find: { date: { $gte: cutoff } },
        sort: { date: 1 },
        limit
      }, function (err, docs) {
        if (err) return reject(err);
        resolve(docs.filter(d => typeof d.sgv === 'number'));
      });
    });
  }

  function scalePoints (data, width, height, padding, domain) {
    if (!data.length) return [];
    const minX = data[0].date;
    const maxX = data[data.length - 1].date;
    const minY = domain && typeof domain.min === 'number' ? domain.min : Math.min.apply(null, data.map(d => d.sgv));
    const maxY = domain && typeof domain.max === 'number' ? domain.max : Math.max.apply(null, data.map(d => d.sgv));
    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;
    return data.map(d => {
      const x = padding + ((d.date - minX) / spanX) * (width - padding * 2);
      const y = padding + (1 - (d.sgv - minY) / spanY) * (height - padding * 2);
      return { x, y, sgv: d.sgv, date: d.date };
    });
  }

  function calcDeltaAndArrow(points) {
    if (points.length < 2) return { delta: 0, arrow: '→' };
    const last = points[points.length-1];
    const prev = points[points.length-2];
    const delta = last.sgv - prev.sgv;
    // slope per 5 minutes using last up to 3 points
    const recent = points.slice(-3);
    const times = recent.map(p=>p.date);
    const values = recent.map(p=>p.sgv);
    let arrow = '→';
    const dt = (times[times.length-1]-times[0]) / 60000; // minutes
    if (dt > 0) {
      const slope = (values[values.length-1]-values[0]) / dt; // mg/dL per min
      if (slope >= 3) arrow = '↑↑';
      else if (slope >= 2) arrow = '↑';
      else if (slope >= 1) arrow = '↗';
      else if (slope <= -3) arrow = '↓↓';
      else if (slope <= -2) arrow = '↓';
      else if (slope <= -1) arrow = '↘';
    }
    return { delta, arrow };
  }

  function predict(points, minutesForward = 30, step = 5) {
    if (points.length < 2) return [];
    const recent = points.slice(-3);
    const t0 = recent[0].date;
    const t1 = recent[recent.length-1].date;
    const v0 = recent[0].sgv;
    const v1 = recent[recent.length-1].sgv;
    const slopePerMs = (v1 - v0) / (t1 - t0 || 1); // mg/dL per ms
    const last = points[points.length-1];
    const preds = [];
    for (let m=step; m<=minutesForward; m+=step) {
      const ts = last.date + m*60000;
      const val = last.sgv + slopePerMs * (ts - last.date);
      preds.push({ date: ts, sgv: Math.round(val) });
    }
    return preds;
  }

  function colorFor(value, low, targetLow, targetHigh, high) {
    if (value < low) return '#FF6B6B'; // red
    if (value < targetLow) return '#F4F749'; // amber
    if (value <= targetHigh) return '#36BB8A'; // green
    if (value <= high) return '#F4F749'; // amber high edge
    return '#FF6B6B'; // dark red
  }

  function fetchTreatments (minutes) {
    const cutoffISO = new Date(Date.now() - minutes * 60 * 1000).toISOString();
    return new Promise((resolve, reject) => {
      ctx.treatments.list({
        find: { created_at: { $gte: cutoffISO } },
        sort: { created_at: 1 },
        limit: 500
      }, function (err, docs) {
        if (err) return reject(err);
        resolve(docs || []);
      });
    });
  }

  // Sample IOB over time using insulin treatments only
  function sampleIOBOverTime (treatments, startMs, endMs, stepMinutes = 5) {
    const ins = (treatments||[])
      .filter(t => typeof t.insulin === 'number' && t.insulin > 0 && t.created_at)
      .map(t => ({ insulin: Number(t.insulin), mills: Date.parse(t.created_at) }))
      .filter(t => !isNaN(t.mills) && t.mills <= endMs);
    if (!ins.length) return [];
    const out = [];
    const step = stepMinutes * 60000;
    for (let ts = startMs; ts <= endMs; ts += step) {
      const res = iob.calcTotal(ins, [], undefined, ts);
      if (res && typeof res.iob === 'number') {
        out.push({ date: ts, iob: Math.max(0, res.iob) });
      }
    }
    return out;
  }

  // Build a small IOB strip at the bottom of the plot
  function buildIOBStrip (treatments, minTime, maxTime, width, baseY, dark) {
    const samples = sampleIOBOverTime(treatments, minTime, maxTime, 5);
    if (!samples.length) return '';
    const panelH = 60; // px height for IOB graph
    const xFor = (ts) => 10 + ((ts - minTime) / (maxTime - minTime || 1)) * (width - 20);
    const iobMax = Math.max.apply(null, samples.map(s => s.iob)) || 1;
    const yFor = (val) => baseY - Math.max(0, Math.min(panelH, (val / iobMax) * panelH));
    let d = '';
    samples.forEach((s, idx) => {
      const x = xFor(s.date).toFixed(1);
      const y = yFor(s.iob).toFixed(1);
      d += (idx ? ' L' : 'M') + x + ' ' + y;
    });
    const stroke = dark ? '#9cf' : '#007ea8';
    const axis = dark ? '#444' : '#ccc';
    const label = dark ? '#9cf' : '#0366d6';
    let g = '';
    // baseline and top line
    g += `<line x1='10' y1='${baseY}' x2='${width-10}' y2='${baseY}' stroke='${axis}' stroke-dasharray='2 6' opacity='0.5'/>`;
    g += `<line x1='10' y1='${(baseY-panelH)}' x2='${width-10}' y2='${(baseY-panelH)}' stroke='${axis}' stroke-dasharray='2 6' opacity='0.2'/>`;
    // label at left
    g += `<text x='14' y='${(baseY-panelH-6)}' font-size='12' fill='${label}'>IOB</text>`;
    // polyline path
    g += `<path d='${d}' fill='none' stroke='${stroke}' stroke-width='2'/>`;
    // last value marker
    const last = samples[samples.length-1];
    g += `<circle cx='${xFor(last.date).toFixed(1)}' cy='${yFor(last.iob).toFixed(1)}' r='3' fill='${stroke}'/>`;
    g += `<text x='${(xFor(last.date)+6).toFixed(1)}' y='${(yFor(last.iob)-4).toFixed(1)}' font-size='11' fill='${label}'>${last.iob.toFixed(2)}U</text>`;
    return g;
  }

  // Build vertical bars for carbs/insulin at treatment times; bar height ~ amount
  function buildTreatmentTracks (tx, minTime, maxTime, width, baseY, dark) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const xFor = (ts) => 10 + ((ts - minTime) / (maxTime - minTime || 1)) * (width - 20);
    const carbsColor = '#ffb300';
    const insulinColor = '#00b3ff';
    const maxBarHeight = 70; // px into the plot area
    const barWidth = 8;

    const carbs = (tx||[]).filter(t => t && typeof t.carbs === 'number' && t.carbs > 0);
    const insulins = (tx||[]).filter(t => t && typeof t.insulin === 'number' && t.insulin > 0);
    const maxCarbs = carbs.length ? Math.max.apply(null, carbs.map(t=>t.carbs)) : 0;
    const maxInsulin = insulins.length ? Math.max.apply(null, insulins.map(t=>t.insulin)) : 0;
    const pxPerGram = maxCarbs ? Math.min(6, Math.max(1.5, maxBarHeight / maxCarbs)) : 3;
    const pxPerUnit = maxInsulin ? Math.min(10, Math.max(3, maxBarHeight / maxInsulin)) : 6;

    let g = '';
    carbs.forEach(t => {
      const ts = Date.parse(t.created_at);
      if (isNaN(ts)) return;
      const x = clamp(xFor(ts) + 5, 10, width-10);
      const h = Math.min(maxBarHeight, t.carbs * pxPerGram);
      const y = baseY - h;
      g += `<g>`;
      g += `<rect x='${(x - barWidth/2).toFixed(1)}' y='${y.toFixed(1)}' width='${barWidth}' height='${h.toFixed(1)}' fill='${carbsColor}' opacity='0.85' stroke='${dark?'#000':'#fff'}' stroke-width='1'/>`;
      g += `<text x='${x.toFixed(1)}' y='${(y-4).toFixed(1)}' font-size='11' text-anchor='middle' fill='${dark?'#eee':'#111'}' style='paint-order: stroke; stroke: ${dark?'#000':'#fff'}; stroke-width: 2px;'>${t.carbs}g</text>`;
      g += `<title>Carbs ${t.carbs}g</title>`;
      g += `</g>`;
    });
    insulins.forEach(t => {
      const ts = Date.parse(t.created_at);
      if (isNaN(ts)) return;
      const x = clamp(xFor(ts) - 5, 10, width-10);
      const h = Math.min(maxBarHeight, t.insulin * pxPerUnit);
      const y = baseY - h;
      g += `<g>`;
      g += `<rect x='${(x - barWidth/2).toFixed(1)}' y='${y.toFixed(1)}' width='${barWidth}' height='${h.toFixed(1)}' fill='${insulinColor}' opacity='0.85' stroke='${dark?'#000':'#fff'}' stroke-width='1'/>`;
      g += `<text x='${x.toFixed(1)}' y='${(y-4).toFixed(1)}' font-size='11' text-anchor='middle' fill='${dark?'#eee':'#111'}' style='paint-order: stroke; stroke: ${dark?'#000':'#fff'}; stroke-width: 2px;'>${t.insulin}U</text>`;
      g += `<title>Insulin ${t.insulin}U</title>`;
      g += `</g>`;
    });
    return g;
  }

  function buildSVG (points, tx, width, height, dark, minTime, maxTime, style, thresholds, domain) {
    const bg = dark ? '#111' : '#fff';
    const stroke = dark ? '#9cf' : '#0366d6';
    const axis = dark ? '#555' : '#ccc';
    const text = dark ? '#eee' : '#222'; // Removed unused defaults parameter
  // Header height (extra space for delta under BG number)
  const headerH = style === 'full' ? 90 : 0;
    if (!points.length) {
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${bg}"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="${text}" font-family="sans-serif" font-size="14">No data</text></svg>`;
    }
  // Segment coloring
    let pathSegments = '';
      let pointDots = '';
      for (let i=1;i<points.length;i++) {
        const a = points[i-1];
        const b = points[i];
        const col = style==='full' ? colorFor(b.sgv, thresholds.low, thresholds.targetLow, thresholds.targetHigh, thresholds.high) : stroke;
        pathSegments += `<path d="M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}" stroke="${col}" fill="none" stroke-width="2" stroke-linecap="round"/>`;
      }
      points.forEach(p => {
        const col = style==='full' ? colorFor(p.sgv, thresholds.low, thresholds.targetLow, thresholds.targetHigh, thresholds.high) : stroke;
        pointDots += `<circle cx='${p.x.toFixed(1)}' cy='${p.y.toFixed(1)}' r='3' fill='${col}'/>`;
      });
    const latest = points[points.length -1];
    const label = `${latest.sgv}`;
    // Time axis ticks (hourly)
    const ticks = [];
    const startHour = new Date(minTime);
    startHour.setMinutes(0,0,0);
    for (let t = startHour.getTime(); t <= maxTime; t += 3600000) {
      const rel = (t - minTime) / (maxTime - minTime || 1);
      const x = 10 + rel * (width - 20);
      const hour = new Date(t).getHours();
      ticks.push(`<line x1='${x.toFixed(1)}' y1='${height-28}' x2='${x.toFixed(1)}' y2='${height-20}' stroke='${axis}' stroke-width='1'/>`);
      ticks.push(`<text x='${x.toFixed(1)}' y='${height-6}' font-family='sans-serif' font-size='12' text-anchor='middle' fill='${text}'>${hour}</text>`);
    }
  // Treatment duration visualization lanes near X-axis
  const baseY = height-30-headerH;
  const treatmentViz = buildTreatmentTracks(tx, minTime, maxTime, width, baseY, dark);
  const iobStrip = buildIOBStrip(tx, minTime, maxTime, width, baseY-4, dark);
    // Prediction dots (simple linear)
  const preds = style==='full' ? predict(points) : [];
    let predDots = '';
    if (preds.length) {
      const baseMin = points[0].date;
      const baseSpan = (points[points.length-1].date - baseMin) || 1;
      const minY = domain && typeof domain.min==='number' ? domain.min : Math.min.apply(null, points.map(p=>p.sgv));
      const maxY = domain && typeof domain.max==='number' ? domain.max : Math.max.apply(null, points.map(p=>p.sgv));
      const spanY = maxY - minY || 1;
      preds.forEach(p => {
        const relX = (p.date - baseMin)/baseSpan;
        const x = 10 + relX * (width - 20);
        const y = 10 + (1 - (p.sgv - minY)/spanY) * (height-40 - 20);
        predDots += `<circle cx='${x.toFixed(1)}' cy='${y.toFixed(1)}' r='3' fill='${dark ? '#0ff' : '#008b8b'}' opacity='0.7'/>`;
      });
    }
    const { delta, arrow } = calcDeltaAndArrow(points);
    const deltaStr = (delta>0?'+':'') + delta + ' mg/dL';
    // Target band + threshold lines and y-grid (only full style)
    let overlay = '';
    if (style==='full') {
      // use domain if provided to align with scaling
      const minY = domain && typeof domain.min==='number' ? domain.min : Math.min.apply(null, points.map(p=>p.sgv));
      const maxY = domain && typeof domain.max==='number' ? domain.max : Math.max.apply(null, points.map(p=>p.sgv));
      const spanY = maxY - minY || 1;
  const yFor = (v) => (10 + (1 - (v - minY)/spanY) * (height-40 - 20));
      const yTargetTop = yFor(thresholds.targetHigh);
      const yTargetBottom = yFor(thresholds.targetLow);
      const yLow = yFor(thresholds.low);
      const yHigh = yFor(thresholds.high);
  // no background band shading; use dashed lines only
  const lineStyle = `stroke-dasharray='4 4' stroke-width='1' stroke='${dark ? '#777':'#888'}'`;
  overlay += `<line x1='0' x2='${width}' y1='${yLow.toFixed(1)}' y2='${yLow.toFixed(1)}' ${lineStyle}/>`;
  overlay += `<line x1='0' x2='${width}' y1='${yHigh.toFixed(1)}' y2='${yHigh.toFixed(1)}' ${lineStyle}/>`;
  overlay += `<line x1='0' x2='${width}' y1='${yTargetTop.toFixed(1)}' y2='${yTargetTop.toFixed(1)}' ${lineStyle}/>`;
  overlay += `<line x1='0' x2='${width}' y1='${yTargetBottom.toFixed(1)}' y2='${yTargetBottom.toFixed(1)}' ${lineStyle}/>`;
      // y-grid and labels on right side
      const labelCandidates = [maxY, 400, 220, 180, 120, 70, 40, minY];
      const labels = Array.from(new Set(labelCandidates.filter(v=>v>=minY && v<=maxY))).sort((a,b)=>b-a);
      labels.forEach(v => {
        const y = yFor(v);
        overlay += `<line x1='0' x2='${width}' y1='${y.toFixed(1)}' y2='${y.toFixed(1)}' stroke='${axis}' stroke-dasharray='2 6' opacity='0.5'/>`;
        overlay += `<text x='${width-6}' y='${(y-2).toFixed(1)}' fill='${text}' font-size='12' text-anchor='end' font-family='sans-serif'>${Math.round(v)}</text>`;
      });
    }
    // BG pill color
    const latestColor = style==='full' ? colorFor(latest.sgv, thresholds.low, thresholds.targetLow, thresholds.targetHigh, thresholds.high) : stroke;
    const ageMin = Math.max(0, Math.round((Date.now() - latest.date)/60000));
    const header = style==='full' ? `<g font-family='sans-serif'>
      <rect x='0' y='0' width='${width}' height='${headerH}' fill='${bg}'/>
      <text x='20' y='64' font-size='72' fill='${text}'>${new Date(latest.date).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'}).replace(/^0/,'')}</text>
      <g>
        <rect x='${width-510}' y='14' rx='6' ry='6' width='120' height='28' fill='${dark?'#333':'#ddd'}' stroke='${dark?'#666':'#aaa'}'/>
        <text x='${width-450}' y='34' font-size='16' text-anchor='middle' fill='${text}'>${ageMin} min ago</text>
      </g>
  <!-- Big glucose number in threshold color (no pill) -->
  <text x='${width-240}' y='62' font-size='72' text-anchor='middle' fill='${latestColor}'>${latest.sgv} ${arrow}</text>
  <!-- Glucose diff below (neutral color) -->
  <text x='${width-240}' y='84' font-size='22' text-anchor='middle' fill='${text}'>${deltaStr}</text>
    </g>` : '';

    // Vertical 'now' line at latest reading
  const nowLine = `<line x1='${latest.x.toFixed(1)}' x2='${latest.x.toFixed(1)}' y1='0' y2='${(height-30-headerH).toFixed(1)}' stroke='${axis}' stroke-dasharray='4 6' opacity='0.6'/>`;
    // Peak annotation
    let peakAnno = '';
    const peak = points.reduce((m,p)=> p.sgv>m.sgv? p : m, points[0]);
    if (peak) {
      peakAnno = `<g><line x1='${peak.x.toFixed(1)}' y1='${(peak.y-10).toFixed(1)}' x2='${peak.x.toFixed(1)}' y2='${(peak.y-20).toFixed(1)}' stroke='${text}' opacity='0.5'/><text x='${peak.x.toFixed(1)}' y='${(peak.y-24).toFixed(1)}' font-size='10' text-anchor='middle' fill='${text}'>${peak.sgv}</text></g>`;
    }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Glucose plot"><title>Recent Glucose</title><rect width="100%" height="100%" fill="${bg}"/>${header}<g transform='translate(0,${headerH})'>${overlay}${nowLine}${pathSegments}${pointDots}${iobStrip}${treatmentViz}${peakAnno}\n<text x="${(latest.x+8).toFixed(1)}" y="${(latest.y-8).toFixed(1)}" font-family="sans-serif" font-size="12" fill="${text}">${label}</text>${predDots}\n${ticks.join('')}<line x1="0" y1="${height-30-headerH}" x2="${width}" y2="${height-30-headerH}" stroke="${axis}" stroke-width="1"/></g>\n</svg>`;
  }

  router.get('/', needRead, async (req, res) => {
  const defaultMinutes = parseInt(process.env.PLOT_DEFAULT_MINUTES||'180',10);
  const minutes = Math.min(parseInt(req.query.minutes,10)||defaultMinutes, 1440);
  const width = Math.min(parseInt(req.query.width,10)||800, 2000);
  const height = Math.min(parseInt(req.query.height,10)||480, 1200);
    const style = (req.query.style||'full');
    const thresholds = {
      low: parseInt(process.env.BG_LOW||'70',10),
      targetLow: parseInt(process.env.BG_TARGET_BOTTOM||'80',10),
      targetHigh: parseInt(process.env.BG_TARGET_TOP||'180',10),
      high: parseInt(process.env.BG_HIGH||'220',10)
    };
    const maxPoints = Math.min(parseInt(req.query.points,10)||72, 500);
  const dark = req.query.theme === 'light' ? false : true; // dark default
    try {
  const [docs, tx] = await Promise.all([fetchRecent(minutes, maxPoints), fetchTreatments(minutes)]);
  // Dynamic Y-domain: default floor at 40; ceiling at 220+margin unless high values present
  const hardMin = parseInt(process.env.PLOT_Y_MIN||'40',10);
  const hardMax = parseInt(process.env.PLOT_Y_MAX||'400',10);
  const dataMax = docs.length ? Math.max.apply(null, docs.map(d=>d.sgv)) : (thresholds.high);
  let yMax;
  if (dataMax <= thresholds.high) {
    yMax = Math.min(thresholds.high + 20, hardMax);
  } else {
    yMax = Math.min(Math.ceil((dataMax + 10)/20)*20, hardMax);
  }
  const domain = { min: hardMin, max: yMax };
  const points = scalePoints(docs, width, height-40, 10, domain);
  const minTime = docs.length ? docs[0].date : Date.now() - minutes*60000;
  const maxTime = docs.length ? docs[docs.length-1].date : Date.now();
  const svg = buildSVG(points, tx, width, height, dark, minTime, maxTime, style, thresholds, domain);
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'no-store');
      res.send(svg);
    } catch (e) {
      res.status(500).json({ status:'error', error:e.message });
    }
  });

  return router;
};
