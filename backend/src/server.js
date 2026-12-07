import { randomBytes } from 'node:crypto';
import { env } from './config/env.js';
import { pool, connectPostgres } from './config/postgres.js';
import { redisClient, connectRedis } from './config/redis.js';
import { createApp } from './app.js';
import { initializeRides } from './rides.js';

try {
    await connectPostgres();
    await initializeRides(pool);
    connectRedis().catch(error => console.warn('Starting without route caching:', error.message));

    const secret = env.quoteSecret || randomBytes(32);
    if (!env.quoteSecret) console.warn('QUOTE_SECRET is unset. Quotes expire when the server restarts.');
    const { server, io, tick } = createApp({ env, secret, pool, redis: redisClient });
    const timer = setInterval(tick, 1000);
    server.on('error', error => {
        console.error('HTTP server failed:', error.message);
        process.exit(1);
    });
    server.listen(env.port, () => console.log('Mini Uber server listening on port ' + env.port));

    async function shutdown() {
        clearInterval(timer);
        await io.close();
        if (redisClient.isOpen) redisClient.destroy();
        await pool.end();
    }

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
} catch (error) {
    console.error('Server startup failed:', error.message);
    process.exit(1);
}
