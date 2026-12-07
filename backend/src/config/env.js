import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

dotenv.config({
    path: fileURLToPath(new URL("../../../.env", import.meta.url))
});

export const env = {
    port: Number(process.env.PORT || 3000),

    frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
    osrmUrl: process.env.OSRM_URL || "https://router.project-osrm.org",
    quoteSecret: process.env.QUOTE_SECRET,

    postgres: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DB
    },

    redis: {
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT || 6379)
    }
};