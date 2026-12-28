'use strict';

// GET /sensors?days=180&expectedDays=14
// Start, end, duration and code of the recent CGM sensors.
// - days: how far back to look for sensor starts (default 180, 1..1095)
// - expectedDays: how long a sensor should last (default 14, 1..30)

const history = require('../../server/sensor-history');

const DAY = 24 * 3600000;

function bounded (value, fallback, max) {
  const number = parseInt(value, 10);
  return Number.isFinite(number) ? Math.max(1, Math.min(number, max)) : fallback;
}

module.exports = function create (app, wares, ctx) {
  const express = require('express');
  const router = express.Router();

  function query (from, to) {
    return { type: 'sgv', date: { $gte: from, $lt: to }, isValid: { $ne: false } };
  }

  async function edge (from, to, direction) {
    const found = await ctx.entries().find(query(from, to), { projection: { _id: 0, date: 1 } })
      .sort({ date: direction }).limit(1).toArray();
    return found.length ? found[0].date : null;
  }

  const readings = {
    firstIn: (from, to) => edge(from, to, 1)
    , lastIn: (from, to) => edge(from, to, -1)
    , gapsIn: async function gapsIn (from, to, minimum) {
      const gaps = [];
      let previous = null;
      const cursor = ctx.entries().find(query(from, to), { projection: { _id: 0, date: 1 } }).sort({ date: 1 });
      for await (const entry of cursor) {
        if (previous !== null && entry.date - previous >= minimum) gaps.push({ from: previous, to: entry.date });
        previous = entry.date;
      }
      return gaps;
    }
  };

  function sensorEvents (from) {
    return new Promise((resolve, reject) => {
      ctx.treatments.list({
        find: {
          eventType: { $in: history.START_EVENTS.concat(history.STOP_EVENTS) }
          , created_at: { $gte: new Date(from).toISOString() }
        }
        , sort: { created_at: 1 }
      }, (err, docs) => err ? reject(err) : resolve(docs || []));
    });
  }

  router.get('/'
    , ctx.authorization.isPermitted('api:treatments:read')
    , ctx.authorization.isPermitted('api:entries:read')
    , async function getSensors (req, res) {
      const now = Date.now();
      const days = bounded(req.query.days, 180, 1095);
      const expectedDays = bounded(req.query.expectedDays, 14, 30);
      try {
        const events = await sensorEvents(now - days * DAY);
        const sensors = await history.build(events, readings, { now, expectedDays });
        res.setHeader('Cache-Control', 'no-store');
        res.json({ days, expectedDays, sensors });
      } catch (err) {
        console.error('Unable to build the sensor history', err);
        res.status(500).json({ status: 500, message: 'Unable to build the sensor history' });
      }
    });

  return router;
};
