import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import { createApp } from '../src/app.js';
import { initializeRides } from '../src/rides.js';

test('HTTP booking, PostgreSQL transitions, Redis cache and Socket.IO room isolation', {
    skip: process.env.RUN_INTEGRATION !== '1',
    timeout: 20000
}, async t => {
    const { pool } = await import('../src/config/postgres.js');
    const { redisClient: redis } = await import('../src/config/redis.js');
    t.after(async () => {
        if (redis.isOpen) redis.destroy();
        await pool.end();
    });
    await initializeRides(pool);
    await redis.connect();
    assert.equal(await redis.ping(), 'PONG');
    const marker = randomUUID();
    const pickup = [12.9716, 77.5946];
    const destination = [12.9784, 77.6412];
    let routeRequests = 0;
    const { server, io, tick } = createApp({
        env: { frontendUrl: 'http://localhost:5173', osrmUrl: 'https://example.test/' + marker },
        secret: 'integration-secret', pool, redis,
        request: async () => {
            routeRequests++;
            return Response.json({ code: 'Ok', routes: [{
                distance: 5000, duration: 600,
                geometry: { type: 'LineString', coordinates: [[77.59, 12.97], [77.64, 12.98]] }
            }] });
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const socket = connect(base, { transports: ['websocket'] });
    const observer = connect(base, { transports: ['websocket'] });
    const updates = [];
    const leaked = [];
    socket.on('ride:update', ride => updates.push(ride.status));
    observer.on('ride:update', ride => leaked.push(ride));
    const requestIds = [];
    try {
        await Promise.all([once(socket, 'connect'), once(observer, 'connect')]);
        const post = (path, body) => fetch(base + path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        assert.equal((await fetch(base + '/api/health')).status, 200);
        const routeResponse = await post('/api/routes', { pickup, destination });
        assert.equal(routeResponse.status, 200);
        const { routes: [route] } = await routeResponse.json();
        assert.equal(route.farePaise, 12000);
        assert.equal((await post('/api/routes', { pickup, destination })).status, 200);
        assert.equal(routeRequests, 1);
        const requestId = randomUUID();
        requestIds.push(requestId);
        const [first, second] = await Promise.all([
            post('/api/rides', { requestId, quote: route.quote }),
            post('/api/rides', { requestId, quote: route.quote })
        ]);
        assert.deepEqual([first.status, second.status].sort(), [200, 201]);
        const { ride } = await first.json();
        assert.equal((await second.json()).ride.id, ride.id);
        assert.equal(ride.status, 'requested');
        assert.equal((await post('/api/rides', { requestId, quote: route.quote + 'x' })).status, 400);
        const otherRequest = randomUUID();
        requestIds.push(otherRequest);
        const { ride: otherRide } = await (await post('/api/rides', { requestId: otherRequest, quote: route.quote })).json();
        // Hold the second ride in its own room for the isolation assertion.
        await pool.query("UPDATE rides SET next_at = clock_timestamp() + interval '1 hour' WHERE id = $1", [otherRide.id]);
        assert.equal((await observer.timeout(1000).emitWithAck('ride:subscribe', otherRide.id)).ride.id, otherRide.id);
        assert.equal((await socket.timeout(1000).emitWithAck('ride:subscribe', ride.id)).ride.status, 'requested');
        for (const [index, status] of ['assigned', 'in_progress', 'completed'].entries()) {
            await pool.query("UPDATE rides SET next_at = clock_timestamp() WHERE id = $1", [ride.id]);
            const event = once(socket, 'ride:update');
            await tick();
            const [updated] = await event;
            assert.equal(updated.status, status);
            assert.equal(updated.version, index + 1);
            assert.ok(updated.driver.name);
        }
        assert.deepEqual(updates, ['assigned', 'in_progress', 'completed']);
        assert.deepEqual(leaked, []);
        socket.disconnect();
        const reconnected = connect(base, { transports: ['websocket'], autoConnect: false });
        try {
            const connected = once(reconnected, 'connect');
            reconnected.connect();
            await connected;
            assert.equal((await reconnected.timeout(1000).emitWithAck('ride:subscribe', ride.id)).ride.version, 3);
        } finally {
            reconnected.disconnect();
        }
        const { ride: persisted } = await (await fetch(base + '/api/rides/' + ride.id)).json();
        assert.equal(persisted.status, 'completed');
        assert.equal((await fetch(base + '/api/rides/' + randomUUID())).status, 404);
    } finally {
        await pool.query('DELETE FROM rides WHERE request_id = ANY($1::uuid[])', [requestIds]);
        socket.disconnect();
        observer.disconnect();
        await io.close();
    }
});
