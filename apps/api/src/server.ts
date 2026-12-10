import { createApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { startWorker, stopWorker } from "./ingest/worker.js";

const server = createApp().listen(config.PORT, () => {
  console.log(`api listening on :${config.PORT}`);
  startWorker();
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  stopWorker();
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
