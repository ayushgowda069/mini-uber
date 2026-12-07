import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouting, farePaise, quoteCodec } from '../src/routing.js';

const trip = { pickup: [12.971601, 77.5946], destination: [12.9784, 77.6412] };
const geometry = { type: 'LineString', coordinates: [[77.59, 12.97], [77.64, 12.98]] };
const response = (code, routes) => Response.json({ code, routes });

test('fare floor, per-distance rate and per-minute rate use integer paise', () => {
    assert.equal(farePaise(0, 0), 6500);
    assert.equal(farePaise(5000, 600), 12000);
});

test('signed quotes reject tampering and expire at the ten-minute boundary', () => {
    let now = 100;
    const quotes = quoteCodec('test-secret', () => now);
    const quote = quotes.issue(trip);
    const decoded = quotes.verify(quote);
    assert.deepEqual(decoded.pickup, trip.pickup);
    assert.throws(() => quotes.verify((quote[0] === 'A' ? 'B' : 'A') + quote.slice(1)), { status: 400 });
    now = decoded.expiresAt;
    assert.throws(() => quotes.ensureFresh(decoded), { status: 409 });
});

test('comparison normalizes coordinates, sorts routes and coalesces concurrent cache misses', async () => {
    const memory = new Map();
    const redis = {
        isReady: true,
        get: async key => memory.get(key),
        set: async (key, value, options) => {
            assert.equal(options.EX, 300);
            memory.set(key, value);
        }
    };
    let calls = 0;
    const quotes = quoteCodec('test-secret');
    const compare = createRouting({
        redis, quotes, osrmUrl: 'https://example.test/',
        request: async url => {
            calls++;
            assert.equal(url.pathname, '/route/v1/driving/77.5946,12.9716;77.6412,12.9784');
            assert.equal(url.searchParams.get('geometries'), 'geojson');
            return response('Ok', [
                { distance: 4000, duration: 600, geometry },
                { distance: 5000, duration: 450, geometry }
            ]);
        }
    });
    const [routes, parallel] = await Promise.all([compare(trip), compare(trip)]);
    assert.equal(parallel[0].distanceMeters, 5000);
    assert.equal(routes.length, 2);
    assert.equal(routes[0].durationSeconds, 450);
    assert.equal(quotes.verify(routes[0].quote).farePaise, routes[0].farePaise);
    await compare(trip);
    assert.equal(calls, 1);
});

test('comparison validates input before calling OSRM and maps error responses', async () => {
    const compare = createRouting({
        redis: { isReady: false }, quotes: quoteCodec('test-secret'),
        osrmUrl: 'https://example.test/',
        request: async () => response('NoRoute')
    });
    await assert.rejects(compare({ ...trip, destination: [91, 80] }), { status: 400 });
    await assert.rejects(compare({ ...trip, destination: trip.pickup }), { status: 400 });
    await assert.rejects(compare(trip), { status: 422 });
    const unavailable = createRouting({
        redis: { isReady: false }, quotes: quoteCodec('test-secret'),
        osrmUrl: 'https://example.test/',
        request: async () => { throw new Error('timeout'); }
    });
    await assert.rejects(unavailable(trip), { status: 502 });
});
