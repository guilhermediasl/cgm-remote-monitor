'use strict';

const request = require('supertest');
require('should');
const language = require('../lib/language')();
const history = require('../lib/server/sensor-history');
const { sacText } = require('../lib/report_plugins/sensors')();

const HOUR = 3600000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-06-01T00:00:00Z');
const at = days => NOW - days * DAY;
const start = (days, extra) => Object.assign({ eventType: 'CGM Sensor Start', created_at: new Date(at(days)).toISOString() }, extra);

function readingsFrom (times) {
  const inside = (from, to) => times.filter(t => t >= from && t < to).sort((a, b) => a - b);
  return {
    firstIn: async (from, to) => inside(from, to)[0] || null
    , lastIn: async (from, to) => inside(from, to).pop() || null
    , gapsIn: async (from, to, minimum) => {
      const list = inside(from, to);
      return list.slice(1).map((t, i) => ({ from: list[i], to: t })).filter(g => g.to - g.from >= minimum);
    }
  };
}

function hourly (from, to) {
  const times = [];
  for (let t = from; t <= to; t += HOUR / 2) times.push(t);
  return times;
}

describe('sensor history', function() {
  this.timeout(15000);

  it('reads the code from the field or from the notes', function() {
    history.sensorCode({ sensorCode: ' ABC123 ', notes: 'New sensor MH01AAAAA1' }).should.equal('ABC123');
    history.sensorCode({ notes: 'New sensor MH01AAAAA1' }).should.equal('MH01AAAAA1');
    history.sensorCode({ notes: 'LibreLinkUp sensor start (SN MH01AAAAA2)' }).should.equal('MH01AAAAA2');
    (history.sensorCode({ notes: 'new sensor installed' }) === null).should.equal(true);
    (history.sensorCode({}) === null).should.equal(true);
  });

  it('ends a sensor at its last reading and flags one that ended early', async function() {
    const times = hourly(at(20) + HOUR, at(10.5)).concat(hourly(at(10) + HOUR, NOW));
    const result = await history.build([start(20, { notes: 'New sensor MH01AAAAA1' }), start(10, { notes: 'New sensor MH01AAAAA2' })]
      , readingsFrom(times), { now: NOW, expectedDays: 14 });
    result.map(s => s.code).should.eql(['MH01AAAAA2', 'MH01AAAAA1']);
    result[0].status.should.equal('active');
    (result[0].endedAt === null).should.equal(true);
    result[1].status.should.equal('ended');
    result[1].durationHours.should.equal(9.5 * 24);
    result[1].endedEarly.should.equal(true);
    sacText(result[1], 14).should.match(/MH01AAAAA1[\s\S]*9 dias e 12 h[\s\S]*faltaram 4 dias e 12 h/);
  });

  it('does not flag a sensor that lasted as long as expected', async function() {
    const result = await history.build([start(20), start(6)], readingsFrom(hourly(at(20), at(6) - HOUR)), { now: NOW, expectedDays: 14 });
    result[1].endedEarly.should.equal(false);
    result[0].status.should.equal('no-readings');
  });

  it('gives no end when the next sensor was not recorded', async function() {
    const times = hourly(at(30), at(20)).concat(hourly(at(19), NOW));
    const [sensor] = await history.build([start(30)], readingsFrom(times), { now: NOW, expectedDays: 14 });
    sensor.status.should.equal('uncertain');
    (sensor.endedAt === null).should.equal(true);
    (sensor.durationHours === null).should.equal(true);
    sensor.endedEarly.should.equal(false);
    sensor.possibleChanges.should.have.length(1);
  });

  it('joins one sensor recorded twice, and keeps two codes apart', async function() {
    const none = readingsFrom([]);
    const options = { now: NOW, expectedDays: 14 };
    (await history.build([start(5), start(5 - 1 / 24, { sensorCode: 'A1' })], none, options)).map(s => s.code).should.eql(['A1']);
    (await history.build([start(5, { sensorCode: 'A1' }), start(5 - 1 / 24, { sensorCode: 'B2' })], none, options)).should.have.length(2);
  });

  it('uses a recorded stop', async function() {
    const [sensor] = await history.build([start(9), { eventType: 'Sensor Stop', created_at: new Date(at(4)).toISOString() }]
      , readingsFrom(hourly(at(9), NOW)), { now: NOW, expectedDays: 14 });
    sensor.status.should.equal('ended');
    sensor.durationHours.should.equal(120);
  });

  describe('API', function() {
    let app, ctx;
    const base = Date.now() - 8 * DAY;

    function boot (roles, done) {
      process.env.API_SECRET = 'this is my long pass phrase';
      const env = require('../lib/server/env')();
      env.settings.authDefaultRoles = roles;
      env.settings.enable = ['careportal', 'api'];
      const server = require('express')();
      server.enable('api');
      require('../lib/server/bootevent')(env, language).boot(function booted (booted) {
        booted.ddata = require('../lib/data/ddata')();
        server.use('/api', require('../lib/api/')(env, booted));
        done(server, booted);
      });
    }

    before(function(done) {
      boot('readable', async function ready (server, booted) {
        app = server;
        ctx = booted;
        await ctx.treatments().deleteMany({});
        await ctx.entries().deleteMany({});
        await ctx.treatments().insertMany([
          { eventType: 'CGM Sensor Start', created_at: new Date(base).toISOString(), notes: 'New sensor MH01AAAAA1' }
          , { eventType: 'Sensor Change', created_at: new Date(base + 5 * DAY).toISOString(), notes: 'New sensor MH01AAAAA2' }
          , { eventType: 'Note', created_at: new Date(base).toISOString(), notes: 'New sensor MH01ZZZZZ9' }
        ]);
        await ctx.entries().insertMany(hourly(base + HOUR, base + 4 * DAY).concat(hourly(base + 5 * DAY + HOUR, Date.now()))
          .map(date => ({ type: 'sgv', sgv: 100, date, dateString: new Date(date).toISOString() })));
        done();
      });
    });

    after(async function() {
      await ctx.treatments().deleteMany({});
      await ctx.entries().deleteMany({});
    });

    it('lists the sensors', async function() {
      const { body } = await request(app).get('/api/sensors?days=30').expect(200);
      body.expectedDays.should.equal(14);
      body.sensors.map(s => [s.code, s.status]).should.eql([['MH01AAAAA2', 'active'], ['MH01AAAAA1', 'ended']]);
      body.sensors[1].durationHours.should.equal(96);
    });

    it('refuses a visitor without permission', function(done) {
      boot('denied', function ready (server) {
        request(server).get('/api/sensors').expect(401, done);
      });
    });
  });
});
