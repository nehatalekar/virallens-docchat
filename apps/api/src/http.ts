import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

/** Errors that are safe to show the client verbatim. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, "Not found"));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request" });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // multer reports size limits this way
  if (err?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File is too large" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
};
