import express from "express";
import cors from "cors";

import { env } from "./config/env.js";

import {
    pool,
    connectPostgres
} from "./config/postgres.js";

import {
    redisClient,
    connectRedis
} from "./config/redis.js";

const app = express();

// Middleware
app.use(cors({
    origin: env.frontendUrl
}));

app.use(express.json());

// Health check endpoint
app.get("/api/health", async (req, res) => {
    const services = {
        postgres: "disconnected",
        redis: "disconnected"
    };

    try {
        await pool.query("SELECT 1");
        services.postgres = "connected";
    } catch (error) {
        console.error("PostgreSQL health check failed:", error.message);
    }

    try {
        if (redisClient.isReady) {
            await redisClient.ping();
            services.redis = "connected";
        }
    } catch (error) {
        console.error("Redis health check failed:", error.message);
    }

    const healthy =
        services.postgres === "connected" &&
        services.redis === "connected";

    res.status(healthy ? 200 : 503).json({
        status: healthy ? "success" : "degraded",
        message: "Mini Uber backend is running",
        services
    });
});

// Application startup
async function startServer() {
    try {
        await connectPostgres();
        await connectRedis();

        app.listen(env.port, () => {
            console.log(
                `Mini Uber server running on port ${env.port}`
            );
        });

    } catch (error) {
        console.error("Server startup failed:", error.message);
        process.exit(1);
    }
}

startServer();