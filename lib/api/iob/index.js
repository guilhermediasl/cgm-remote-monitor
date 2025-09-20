'use strict';

// Returns IOB samples over time computed from insulin treatments using Nightscout's IOB plugin.
// GET /iob?step=5&amount=32&end=<ms_or_iso>
// - step: minutes between samples (default 5, 1..60)
// - amount: number of samples (default 32, max 500)
// - end: optional end time (ms or ISO). Defaults to now.

module.exports = function create (app, wares, ctx) {
  const express = require('express');
  const router = express.Router();
  const needTreatmentsRead = ctx.authorization.isPermitted('api:treatments:read');
  const iob = require('../../plugins/iob')(ctx);

  router.get('/', needTreatmentsRead, async (req, res) => {
    const stepMin = Math.max(1, Math.min(parseInt(req.query.step, 10) || 5, 60));
    const amount = Math.max(1, Math.min(parseInt(req.query.amount, 10) || 32, 500));
    const endParam = req.query.end;
    const endMs = endParam ? (isNaN(endParam) ? Date.parse(endParam) : Number(endParam)) : Date.now();
    const endTime = isNaN(endMs) ? Date.now() : endMs;
    const spanMs = (amount - 1) * stepMin * 60000;
    const startTime = endTime - spanMs;

    // Determine DIA horizon for fetching treatments (fallback 300 minutes)
    const profile = ctx.sbx && ctx.sbx.data && ctx.sbx.data.profile ? ctx.sbx.data.profile : undefined;
    let diaMin = 300;
    try {
      if (profile && typeof profile.getDIA === 'function') {
        const d = profile.getDIA(endTime);
        if (typeof d === 'number' && d > 0) diaMin = Math.round(d * 60);
      }
  } catch (_) { /* ignore profile DIA errors, fallback used */ }
    const horizonMs = Math.max(diaMin, 300) * 60000;
    const fetchFromISO = new Date(startTime - horizonMs).toISOString();

    function fetchTreatmentsSince(iso) {
      return new Promise((resolve, reject) => {
        ctx.treatments.list({
          find: { created_at: { $gte: iso } },
          sort: { created_at: 1 },
          limit: 2000
        }, (err, docs) => {
          if (err) return reject(err);
          resolve(docs || []);
        });
      });
    }

    try {
      const docs = await fetchTreatmentsSince(fetchFromISO);
      // Transform to only insulin boluses with mills for plugin
      const insulinTx = docs
        .filter(t => typeof t.insulin === 'number' && t.insulin > 0 && t.created_at)
        .map(t => ({ insulin: Number(t.insulin), mills: Date.parse(t.created_at) }))
        .filter(t => !isNaN(t.mills) && t.mills <= endTime);

      // Build sample times oldest -> newest
      const times = Array.from({ length: amount }, (_, i) => startTime + i * stepMin * 60000);
      const out = times.map(ts => {
        const resIOB = iob.calcTotal(insulinTx, [], profile, ts);
        const iobVal = resIOB && typeof resIOB.iob === 'number' ? resIOB.iob : 0;
        return { date: ts, iob: +Number(iobVal).toFixed(3), iso: new Date(ts).toISOString() };
      });
      res.json({ step: stepMin, amount, end: endTime, start: startTime, data: out });
    } catch (e) {
      res.status(500).json({ status: 'error', error: e.message });
    }
  });

  return router;
};
