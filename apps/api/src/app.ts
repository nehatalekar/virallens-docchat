import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { pool } from "./db.js";
import { errorHandler, notFound } from "./http.js";

export function createApp() {
  const app = express();

  // The web app proxies /api/* to us, so we sit behind exactly one hop.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/health", async (_req, res) => {
    await pool.query("select 1");
    res.json({ ok: true });
  });

  // Feature routers (auth, documents, chat) are mounted here.

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
