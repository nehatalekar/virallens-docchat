import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireUser, userIdOf } from "../auth/sessions.js";
import { config } from "../config.js";
import { pool, tx } from "../db.js";
import { HttpError } from "../http.js";
import { wakeWorker } from "../ingest/worker.js";
import { decodeUploadName, detectKind, MIME_BY_KIND, nameKey } from "./files.js";

export const REDACTED_ANSWER = "[Removed: this answer used a document that has since been deleted.]";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const uuid = z.string().uuid("Not found");
const uploadBody = z.object({ documentId: uuid.optional() });

export const documentsRouter = Router();
documentsRouter.use(requireUser);

documentsRouter.get("/", async (req, res) => {
  // The current version is what answers use; the latest version is what the
  // user last uploaded, which may still be processing (or have failed).
  const { rows } = await pool.query(
    `select d.id, d.name, d.created_at, d.updated_at,
            cv.id as current_version_id, cv.version as current_version,
            cv.page_count, cv.mime_type,
            lv.id as latest_version_id, lv.version as latest_version,
            lv.status as latest_status, lv.error as latest_error
       from documents d
       left join document_versions cv on cv.id = d.current_version_id
       left join lateral (
         select id, version, status, error from document_versions
          where document_id = d.id order by version desc limit 1
       ) lv on true
      where d.user_id = $1
      order by d.updated_at desc`,
    [userIdOf(req)],
  );
  res.json({ documents: rows });
});

documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const { documentId } = uploadBody.parse(req.body ?? {});
  const result = await acceptUpload(userIdOf(req), req.file, documentId);
  res.status(result.duplicate ? 200 : 202).json(result);
});

// Hosted, the web app's proxy can't carry large files (Vercel caps request
// bodies at 4.5 MB). The browser asks for a ticket through the proxy, then
// sends the file straight to the API with it: see `directUploadRouter`.
documentsRouter.post("/upload-ticket", async (req, res) => {
  const userId = userIdOf(req);
  const { documentId } = uploadBody.parse(req.body ?? {});
  if (!config.PUBLIC_API_URL) {
    res.json({ url: null });
    return;
  }
  if (documentId) {
    const { rowCount } = await pool.query("select 1 from documents where id = $1 and user_id = $2", [documentId, userId]);
    if (!rowCount) throw new HttpError(404, "Not found");
  }
  const ticket = randomBytes(32).toString("base64url");
  await pool.query("delete from upload_tickets where expires_at < now()");
  await pool.query(
    `insert into upload_tickets (token_hash, user_id, document_id, expires_at)
     values ($1, $2, $3, now() + interval '${TICKET_MINUTES} minutes')`,
    [hashTicket(ticket), userId, documentId ?? null],
  );
  res.json({ url: new URL("/uploads", config.PUBLIC_API_URL).toString(), ticket });
});

type UploadResult = { documentId: string; versionId: string; version: number; duplicate: boolean };

/** Stores an uploaded file as a new document or a new version of one, and queues it. */
async function acceptUpload(
  userId: string,
  file: Express.Multer.File | undefined,
  documentId: string | undefined,
): Promise<UploadResult> {
  if (!file) throw new HttpError(400, "Choose a file to upload");
  const filename = decodeUploadName(file.originalname);
  const data = file.buffer;
  if (data.length === 0) throw new HttpError(400, "That file is empty");
  const kind = detectKind(filename, data);
  const sha256 = createHash("sha256").update(data).digest("hex");

  const result = await tx(async (db) => {
    // Either an explicit "new version of X" or a match on the file name. Both
    // paths lock the document row (on conflict ... do update locks it too), so
    // two concurrent uploads can't take the same version number.
    let docId: string;
    if (documentId) {
      const { rows } = await db.query<{ id: string }>(
        "select id from documents where id = $1 and user_id = $2 for update",
        [documentId, userId],
      );
      if (!rows[0]) throw new HttpError(404, "Not found");
      docId = rows[0].id;
    } else {
      const { rows } = await db.query<{ id: string }>(
        `insert into documents (user_id, name, name_key) values ($1, $2, $3)
         on conflict (user_id, name_key) do update set updated_at = now()
         returning id`,
        [userId, filename, nameKey(filename)],
      );
      docId = rows[0]!.id;
    }

    const { rows: latest } = await db.query<{ id: string; version: number; sha256: string; status: string }>(
      `select id, version, sha256, status from document_versions
        where document_id = $1 order by version desc limit 1`,
      [docId],
    );
    const prev = latest[0];
    // Re-uploading the identical file is a no-op, not a new version.
    if (prev && prev.sha256 === sha256 && prev.status !== "failed") {
      return { documentId: docId, versionId: prev.id, version: prev.version, duplicate: true };
    }

    const version = (prev?.version ?? 0) + 1;
    const { rows: created } = await db.query<{ id: string }>(
      `insert into document_versions
         (document_id, user_id, version, filename, mime_type, size_bytes, sha256)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [docId, userId, version, filename, MIME_BY_KIND[kind], data.length, sha256],
    );
    const versionId = created[0]!.id;
    await db.query("insert into upload_blobs (version_id, data) values ($1, $2)", [versionId, data]);
    await db.query("update documents set name = $2, updated_at = now() where id = $1", [docId, filename]);
    return { documentId: docId, versionId, version, duplicate: false };
  });

  if (!result.duplicate) wakeWorker();
  return result;
}

const TICKET_MINUTES = 5;
const hashTicket = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

/**
 * POST /uploads with `Authorization: Bearer <ticket>`. No cookie: the browser
 * calls this cross-origin, and the ticket is the only credential. It is used
 * up before the file is read, so it works exactly once.
 */
export const directUploadRouter = Router();

directUploadRouter.use((req, res, next) => {
  const origin = req.get("origin");
  if (config.WEB_ORIGIN && origin === config.WEB_ORIGIN) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Authorization");
    res.set("Access-Control-Max-Age", "600");
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

directUploadRouter.post(
  "/",
  async (req, res, next) => {
    const ticket = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "")?.[1];
    if (!ticket) return next(new HttpError(401, "Upload link missing. Try again"));
    const { rows } = await pool.query<{ user_id: string; document_id: string | null }>(
      "delete from upload_tickets where token_hash = $1 and expires_at > now() returning user_id, document_id",
      [hashTicket(ticket)],
    );
    if (!rows[0]) return next(new HttpError(401, "Upload link expired. Try again"));
    req.userId = rows[0].user_id;
    res.locals.documentId = rows[0].document_id ?? undefined;
    next();
  },
  upload.single("file"),
  async (req, res) => {
    const result = await acceptUpload(userIdOf(req), req.file, res.locals.documentId as string | undefined);
    res.status(result.duplicate ? 200 : 202).json(result);
  },
);

documentsRouter.get("/versions/:versionId/pages/:page", async (req, res) => {
  const versionId = uuid.parse(req.params.versionId);
  const page = z.coerce.number().int().positive().parse(req.params.page);

  const { rows } = await pool.query<{ content: string; filename: string; status: string }>(
    `select p.content, v.filename, v.status
       from document_versions v
       left join pages p on p.version_id = v.id and p.page_number = $3
      where v.id = $1 and v.user_id = $2`,
    [versionId, userIdOf(req), page],
  );
  const row = rows[0];
  if (!row) throw new HttpError(404, "Not found");
  if (row.status === "superseded") throw new HttpError(410, "This version has been replaced by a newer upload");
  if (row.content == null) throw new HttpError(404, "Not found");
  res.json({ filename: row.filename, page, content: row.content });
});

documentsRouter.delete("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.parse(req.params.id);

  await tx(async (db) => {
    const { rows } = await db.query("select id from documents where id = $1 and user_id = $2 for update", [
      id,
      userId,
    ]);
    if (!rows[0]) throw new HttpError(404, "Not found");

    // An answer built from this document still contains its content, so the
    // whole answer goes, along with every citation it carried.
    const { rows: redacted } = await db.query<{ id: string }>(
      `update messages set content = $3
        where user_id = $2 and id in (
          select c.message_id from message_citations c
            join document_versions v on v.id = c.version_id
           where v.document_id = $1)
       returning id`,
      [id, userId, REDACTED_ANSWER],
    );
    if (redacted.length > 0) {
      await db.query("delete from message_citations where message_id = any($1::uuid[])", [
        redacted.map((m) => m.id),
      ]);
    }

    // Versions, upload bytes, pages and chunks all cascade from here.
    await db.query("delete from documents where id = $1", [id]);
  });

  res.status(204).end();
});
