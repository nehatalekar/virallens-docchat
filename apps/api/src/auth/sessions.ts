import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions, Request, RequestHandler, Response } from "express";
import { config } from "../config.js";
import { pool } from "../db.js";
import { HttpError } from "../http.js";

export const SESSION_COOKIE = "sid";
const SESSION_DAYS = 14;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  secure: config.COOKIE_SECURE,
  path: "/",
});

export async function startSession(res: Response, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await pool.query("insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)", [
    hashToken(token),
    userId,
    expiresAt,
  ]);
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
}

export async function endSession(req: Request, res: Response) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") {
    await pool.query("delete from sessions where token_hash = $1", [hashToken(token)]);
  }
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** Rejects the request with 401 unless it carries a live session. */
export const requireUser: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string") return next(new HttpError(401, "Please sign in"));

  const { rows } = await pool.query<{ user_id: string }>(
    "select user_id from sessions where token_hash = $1 and expires_at > now()",
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return next(new HttpError(401, "Your session has expired. Please sign in again"));

  req.userId = row.user_id;
  next();
};

/** The signed-in user's id. Only valid behind `requireUser`. */
export function userIdOf(req: Request): string {
  if (!req.userId) throw new HttpError(401, "Please sign in");
  return req.userId;
}
