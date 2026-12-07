import { randomUUID } from 'node:crypto';
import { RequestError } from './routing.js';

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const drivers = [
    { name: 'Kiran', vehicle: 'Silver hatchback', plate: 'DEMO 014' },
    { name: 'Meera', vehicle: 'White sedan', plate: 'DEMO 027' },
    { name: 'Arjun', vehicle: 'Blue compact', plate: 'DEMO 031' }
];

export async function initializeRides(pool) {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS rides (
            id uuid PRIMARY KEY,
            request_id uuid NOT NULL UNIQUE,
            quote text NOT NULL,
            trip jsonb NOT NULL,
            status text NOT NULL DEFAULT 'requested'
                CHECK (status IN ('requested', 'assigned', 'in_progress', 'completed')),
            driver jsonb,
            version integer NOT NULL DEFAULT 0,
            next_at timestamptz DEFAULT clock_timestamp() + interval '3 seconds',
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE INDEX IF NOT EXISTS rides_due_idx ON rides (next_at)
            WHERE next_at IS NOT NULL;
    `);
}

function present(row) {
    return {
        id: row.id, trip: row.trip, status: row.status, driver: row.driver,
        version: row.version, updatedAt: row.updated_at
    };
}

export function createRides(pool, quotes) {
    return {
        async get(id) {
            if (!uuidPattern.test(id)) return null;
            const { rows } = await pool.query('SELECT * FROM rides WHERE id = $1', [id]);
            return rows[0] ? present(rows[0]) : null;
        },
        async book(body) {
            const { requestId, quote } = body ?? {};
            if (typeof requestId !== 'string' || !uuidPattern.test(requestId)) {
                throw new RequestError(400, 'A UUID v4 requestId is required.');
            }
            const { expiresAt, ...trip } = quotes.verify(quote);
            const existing = await pool.query('SELECT * FROM rides WHERE request_id = $1', [requestId]);
            if (existing.rows[0]) {
                if (existing.rows[0].quote !== quote) {
                    throw new RequestError(409, 'This booking request ID was used for a different quote.');
                }
                return { created: false, ride: present(existing.rows[0]) };
            }
            quotes.ensureFresh({ expiresAt });

            const inserted = await pool.query(`
                INSERT INTO rides (id, request_id, quote, trip)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (request_id) DO NOTHING RETURNING *
            `, [randomUUID(), requestId, quote, trip]);
            if (inserted.rows[0]) return { created: true, ride: present(inserted.rows[0]) };

            const { rows } = await pool.query('SELECT * FROM rides WHERE request_id = $1', [requestId]);
            if (rows[0].quote !== quote) {
                throw new RequestError(409, 'This booking request ID was used for a different quote.');
            }
            return { created: false, ride: present(rows[0]) };
        },
        async advance() {
            const { rows } = await pool.query(`
                WITH due AS (
                    SELECT id FROM rides WHERE next_at <= clock_timestamp()
                    ORDER BY next_at LIMIT 100 FOR UPDATE SKIP LOCKED
                )
                UPDATE rides AS ride SET
                    status = CASE status WHEN 'requested' THEN 'assigned'
                        WHEN 'assigned' THEN 'in_progress' ELSE 'completed' END,
                    driver = COALESCE(driver, $1::jsonb),
                    next_at = CASE status WHEN 'requested' THEN clock_timestamp() + interval '5 seconds'
                        WHEN 'assigned' THEN clock_timestamp() + interval '12 seconds' END,
                    version = version + 1,
                    updated_at = clock_timestamp()
                FROM due WHERE ride.id = due.id RETURNING ride.*
            `, [JSON.stringify(drivers[Math.floor(Math.random() * drivers.length)])]);
            return rows.map(present);
        }
    };
}
