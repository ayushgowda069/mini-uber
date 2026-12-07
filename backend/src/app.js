import { createServer } from 'node:http';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { RequestError, createRouting, quoteCodec } from './routing.js';
import { createRides, uuidPattern } from './rides.js';

export function createApp({ env, secret, pool, redis, request }) {
    const app = express();
    const server = createServer(app);
    const origin = env.frontendUrl;
    const io = new Server(server, { cors: { origin } });
    const quotes = quoteCodec(secret);
    const compare = createRouting({ redis, osrmUrl: env.osrmUrl, quotes, request });
    const rides = createRides(pool, quotes);

    app.disable('x-powered-by');
    app.use(cors({ origin }));
    app.use(express.json({ limit: '16kb' }));
    app.get('/api/health', async (_req, res) => {
        const services = { postgres: 'disconnected', redis: 'disconnected' };
        await Promise.allSettled([
            pool.query('SELECT 1').then(() => { services.postgres = 'connected'; }),
            redis.isReady && redis.ping().then(() => { services.redis = 'connected'; })
        ]);
        const status = Object.values(services).every(value => value === 'connected')
            ? 'success' : 'degraded';
        res.status(status === 'success' ? 200 : 503).json({
            status, message: 'Mini Uber backend is running', services
        });
    });

    app.post('/api/routes', async (req, res) => {
        res.json({ routes: await compare(req.body) });
    });
    app.post('/api/rides', async (req, res) => {
        const { ride, created } = await rides.book(req.body);
        res.status(created ? 201 : 200).json({ ride });
    });
    app.get('/api/rides/:id', async (req, res) => {
        const ride = await rides.get(req.params.id);
        if (!ride) throw new RequestError(404, 'Ride not found.');
        res.json({ ride });
    });
    app.use((_req, _res, next) => next(new RequestError(404, 'Endpoint not found.')));
    app.use((error, _req, res, next) => {
        if (res.headersSent) return next(error);
        if (error instanceof RequestError) return res.status(error.status).json({ error: error.message });
        if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON.' });
        if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
        console.error(error);
        res.status(500).json({ error: 'The server could not complete the request.' });
    });

    io.on('connection', socket => {
        let currentRoom;
        let subscribing = false;
        socket.on('ride:subscribe', async (id, ack) => {
            if (typeof ack !== 'function') return;
            if (typeof id !== 'string' || !uuidPattern.test(id)) return ack({ error: 'Ride not found.' });
            if (subscribing) return ack({ error: 'A subscription is already pending.' });
            subscribing = true;
            const room = 'ride:' + id.toLowerCase();
            try {
                if (currentRoom && currentRoom !== room) await socket.leave(currentRoom);
                currentRoom = room;
                await socket.join(room);
                const ride = await rides.get(id);
                if (ride) return ack({ ride });
                await socket.leave(room);
                currentRoom = undefined;
                ack({ error: 'Ride not found.' });
            } catch {
                await socket.leave(room);
                currentRoom = undefined;
                ack({ error: 'Ride subscription failed.' });
            } finally {
                subscribing = false;
            }
        });
    });

    let advancing = false;
    async function tick() {
        if (advancing) return;
        advancing = true;
        try {
            for (const ride of await rides.advance()) {
                io.to('ride:' + ride.id).emit('ride:update', ride);
            }
        } catch (error) {
            console.error('Ride simulation failed:', error.message);
        } finally {
            advancing = false;
        }
    }

    return { server, io, tick };
}
