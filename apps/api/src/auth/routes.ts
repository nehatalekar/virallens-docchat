import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { clientIp } from "../client-ip.js";
import { pool } from "../db.js";
import { HttpError } from "../http.js";
import { DUMMY_HASH, hashPassword, verifyPassword } from "./password.js";
import { endSession, requireUser, startSession, userIdOf } from "./sessions.js";

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

// Slows down password guessing; per IP, counted only on failed attempts.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: clientIp,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again in a few minutes" },
});

export const authRouter = Router();

authRouter.post("/signup", authLimiter, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const passwordHash = await hashPassword(password);

  const { rows } = await pool.query<{ id: string }>(
    `insert into users (email, password_hash) values ($1, $2)
     on conflict ((lower(email))) do nothing
     returning id`,
    [email, passwordHash],
  );
  const user = rows[0];
  if (!user) throw new HttpError(409, "An account with this email already exists");

  await startSession(res, user.id);
  res.status(201).json({ user: { id: user.id, email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    "select id, password_hash from users where lower(email) = $1",
    [email],
  );
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect");

  await startSession(res, user.id);
  res.json({ user: { id: user.id, email } });
});

authRouter.post("/logout", async (req, res) => {
  await endSession(req, res);
  res.status(204).end();
});

authRouter.get("/me", requireUser, async (req, res) => {
  const { rows } = await pool.query<{ id: string; email: string }>(
    "select id, email from users where id = $1",
    [userIdOf(req)],
  );
  if (!rows[0]) throw new HttpError(401, "Please sign in");
  res.json({ user: rows[0] });
});
