import { createClient } from "redis";
import { env } from "./env.js";

export const redisClient = createClient({
    disableOfflineQueue: true,
    socket: {
        host: env.redis.host,
        port: env.redis.port,
        connectTimeout: 5000,
        reconnectStrategy: (retries) => {
            if (retries >= 5) {
                return new Error("Redis reconnection limit reached");
            }

            return Math.min(retries * 200, 2000);
        }
    }
});

redisClient.on("error", (error) => {
    console.error("Redis error:", error.message);
});

export async function connectRedis() {
    await redisClient.connect();

    console.log("Redis connected successfully");
}