'use strict';

// Works out when each CGM sensor started and ended, from the sensor events in
// treatments and the times of the glucose readings.

const HOUR = 3600000;
const DAY = 24 * HOUR;

const START_EVENTS = ['Sensor Start', 'CGM Sensor Start', 'Sensor Change'];
const STOP_EVENTS = ['Sensor Stop'];

// Two start events this close are the same sensor recorded twice, unless each
// carries a different code.
const SAME_SENSOR_WINDOW = 2 * HOUR;
// A new Libre gives no readings during its 60 minute warm-up.
const POSSIBLE_CHANGE_GAP = 55 * 60000;
// Beyond the expected life plus this, a later sensor was not recorded.
const EXPECTED_GRACE = DAY;
// Shorter than expected by more than this counts as an early end.
const EARLY_TOLERANCE = 12 * HOUR;
const SILENT_AFTER = DAY;

function sensorCode (treatment) {
  if (treatment.sensorCode) return String(treatment.sensorCode).trim();
  const match = String(treatment.notes || '').match(/\b(?:new sensor|SN)[\s:]+([A-Z0-9]{8,16})\b/i);
  return match && /\d/.test(match[1]) ? match[1].toUpperCase() : null;
}

function findStarts (treatments) {
  const starts = [];
  treatments
    .filter(t => START_EVENTS.includes(t.eventType))
    .map(t => ({ start: Date.parse(t.created_at), code: sensorCode(t) }))
    .filter(s => Number.isFinite(s.start))
    .sort((a, b) => a.start - b.start)
    .forEach(function add (sensor) {
      const previous = starts[starts.length - 1];
      if (previous) {
        const sameCode = previous.code && previous.code === sensor.code;
        const oneCodeMissing = !previous.code || !sensor.code;
        if (sameCode || (oneCodeMissing && sensor.start - previous.start < SAME_SENSOR_WINDOW)) {
          previous.code = previous.code || sensor.code;
          return;
        }
      }
      starts.push(sensor);
    });
  return starts;
}

function iso (mills) {
  return mills === null ? null : new Date(mills).toISOString();
}

/**
 * @param {Object[]} treatments sensor events
 * @param {Object} readings firstIn(from, to), lastIn(from, to): time of a
 *   reading or null; gapsIn(from, to, minimum): [{ from, to }]
 * @param {Object} options now (ms), expectedDays
 * @returns {Promise<Object[]>} sensors, newest first
 */
async function build (treatments, readings, options) {
  const now = options.now;
  const expected = options.expectedDays * DAY;
  const starts = findStarts(treatments).filter(s => s.start <= now);
  const stops = treatments
    .filter(t => STOP_EVENTS.includes(t.eventType))
    .map(t => Date.parse(t.created_at))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const sensors = await Promise.all(starts.map(async function describe (sensor, i) {
    const next = i + 1 < starts.length ? starts[i + 1].start : null;
    const limit = next === null ? now + 1 : next;
    const stop = stops.find(s => s > sensor.start && s < limit);
    const to = stop === undefined ? limit : stop + 1;

    const [first, last] = await Promise.all([
      readings.firstIn(sensor.start, to)
      , readings.lastIn(sensor.start, to)
    ]);

    let status = 'ended';
    if (last === null) {
      status = 'no-readings';
    } else if (last - sensor.start > expected + EXPECTED_GRACE) {
      status = 'uncertain';
    } else if (next === null && stop === undefined && now - last < SILENT_AFTER) {
      status = 'active';
    }

    const duration = status === 'ended' || status === 'active' ? last - sensor.start : null;
    const gaps = status === 'uncertain' ? await readings.gapsIn(sensor.start, to, POSSIBLE_CHANGE_GAP) : [];

    return {
      code: sensor.code
      , status: status
      , startedAt: iso(sensor.start)
      , firstReadingAt: iso(first)
      , lastReadingAt: iso(last)
      , endedAt: status === 'ended' ? iso(last) : null
      , durationHours: duration === null ? null : Math.round(duration / HOUR * 10) / 10
      , endedEarly: status === 'ended' && expected - duration > EARLY_TOLERANCE
      , possibleChanges: gaps.map(g => ({ from: iso(g.from), to: iso(g.to) }))
    };
  }));

  return sensors.reverse();
}

module.exports = { build, sensorCode, START_EVENTS, STOP_EVENTS };
