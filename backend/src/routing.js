import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

export function point(value) {
    if (!Array.isArray(value) || value.length !== 2 ||
        !value.every(Number.isFinite) || Math.abs(value[0]) > 85 ||
        Math.abs(value[1]) > 180) {
        throw new RequestError(400, 'Use coordinates in [latitude, longitude] order within ±85° latitude.');
    }
    return value.map(number => Number(number.toFixed(5)));
}

export function farePaise(meters, seconds) {
    return Math.max(6500, Math.round(4500 + meters * 1.2 + seconds * 2.5));
}

export function quoteCodec(secret, clock = Date.now) {
    const sign = payload => createHmac('sha256', secret).update(payload).digest();
    return {
        issue(trip) {
            const payload = Buffer.from(JSON.stringify({
                ...trip,
                expiresAt: clock() + 10 * 60_000
            })).toString('base64url');
            return payload + '.' + sign(payload).toString('base64url');
        },
        verify(token) {
            if (typeof token !== 'string' || token.length > 2048 ||
                !/^[\w-]+\.[\w-]+$/.test(token)) {
                throw new RequestError(400, 'A valid route quote is required.');
            }
            const [payload, signature] = token.split('.');
            const received = Buffer.from(signature, 'base64url');
            const expected = sign(payload);
            if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
                throw new RequestError(400, 'Invalid route quote.');
            }
            return JSON.parse(Buffer.from(payload, 'base64url').toString());
        },
        ensureFresh(trip) {
            if (clock() >= trip.expiresAt) {
                throw new RequestError(409, 'This quote expired. Compare routes again.');
            }
        }
    };
}

export function createRouting({ redis, osrmUrl, quotes, request = fetch }) {
    const pending = new Map();

    async function getRoutes(key, coordinates) {
        try {
            if (redis.isReady) {
                const cached = await redis.get(key);
                if (cached) return JSON.parse(cached);
            }
        } catch (error) {
            console.warn('Route cache read failed:', error.message);
        }

        const url = new URL('route/v1/driving/' + coordinates, osrmUrl.replace(/\/?$/, '/'));
        url.search = 'alternatives=3&geometries=geojson&overview=full&steps=false';
        let payload;
        try {
            const response = await request(url, { signal: AbortSignal.timeout(7000) });
            payload = await response.json();
            if (!response.ok && payload.code !== 'NoRoute' && payload.code !== 'NoSegment') {
                throw new Error('OSRM HTTP ' + response.status);
            }
        } catch {
            throw new RequestError(502, 'The routing service is unavailable. Try again shortly.');
        }
        if (['NoRoute', 'NoSegment'].includes(payload?.code)) {
            throw new RequestError(422, 'No drivable route found. Try moving the pins closer to roads.');
        }
        if (payload?.code !== 'Ok' || !Array.isArray(payload.routes) || !payload.routes.length) {
            throw new RequestError(502, 'The routing service returned an invalid result.');
        }

        const routes = payload.routes.map(({ distance, duration, geometry }) => {
            if (!Number.isFinite(distance) || distance < 0 ||
                !Number.isFinite(duration) || duration < 0 ||
                geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) ||
                geometry.coordinates.length < 2 ||
                !geometry.coordinates.every(pair => Array.isArray(pair) &&
                    pair.length === 2 && pair.every(Number.isFinite) &&
                    Math.abs(pair[0]) <= 180 && Math.abs(pair[1]) <= 90)) {
                throw new RequestError(502, 'The routing service returned an invalid route.');
            }
            return {
                distanceMeters: Math.round(distance),
                durationSeconds: Math.round(duration),
                geometry
            };
        }).sort((a, b) => a.durationSeconds - b.durationSeconds);

        try {
            if (redis.isReady) await redis.set(key, JSON.stringify(routes), { EX: 300 });
        } catch (error) {
            console.warn('Route cache write failed:', error.message);
        }
        return routes;
    }

    return async function compare(body) {
        const pickup = point(body?.pickup);
        const destination = point(body?.destination);
        if (pickup.every((value, index) => value === destination[index])) {
            throw new RequestError(400, 'Pickup and destination must differ.');
        }

        const coordinates = [pickup, destination].map(([lat, lon]) => lon + ',' + lat).join(';');
        const key = 'mini-uber:routes:v1:' + createHash('sha256')
            .update(osrmUrl + '|' + coordinates).digest('hex');
        if (!pending.has(key)) {
            pending.set(key, getRoutes(key, coordinates).finally(() => pending.delete(key)));
        }
        const routes = await pending.get(key);
        return routes.map(({ distanceMeters, durationSeconds, geometry }, index) => {
            const trip = {
                pickup, destination, distanceMeters, durationSeconds,
                farePaise: farePaise(distanceMeters, durationSeconds)
            };
            return { ...trip, id: index + 1, geometry, quote: quotes.issue(trip) };
        });
    };
}
