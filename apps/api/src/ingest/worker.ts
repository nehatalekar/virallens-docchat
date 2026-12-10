import type pg from "pg";
import { pool, tx } from "../db.js";
import { embed } from "../openai.js";
import { MIME_BY_KIND } from "../documents/files.js";
import { pack } from "./chunk.js";
import { extractDocx } from "./docx.js";
import { extractPdf } from "./pdf.js";
import { repairTables } from "./tables.js";
import { extractText } from "./text.js";
import { type ExtractedPage, UnreadableFileError } from "./types.js";

// The queue is the document_versions table itself: no extra infrastructure,
// and a job can't be lost between "file saved" and "job enqueued".
const CONCURRENCY = 2;
const POLL_MS = 5_000;
const MAX_ATTEMPTS = 3;
const STALE_AFTER = "15 minutes";

const CHUNK_CHARS = 1500;
const CHUNK_OVERLAP = 250;
const INSERT_BATCH = 200;

interface Job {
  id: string;
  document_id: string;
  user_id: string;
  mime_type: string;
  attempts: number;
  doc_name: string;
}

interface Chunk {
  page: number;
  content: string;
}

let active = 0;
let timer: NodeJS.Timeout | undefined;

export function startWorker() {
  timer = setInterval(() => {
    void requeueStale().catch((err) => console.error("requeue failed", err));
    wakeWorker();
  }, POLL_MS);
  wakeWorker();
}

export function stopWorker() {
  clearInterval(timer);
  timer = undefined;
}

/** Called after an upload so the file starts processing straight away. */
export function wakeWorker() {
  void drain().catch((err) => console.error("worker error", err));
}

async function drain() {
  while (timer && active < CONCURRENCY) {
    active++; // reserve the slot before awaiting, so parallel drains can't overshoot
    const job = await claim().catch((err) => {
      active--;
      throw err;
    });
    if (!job) {
      active--;
      return;
    }
    void run(job).finally(() => {
      active--;
      wakeWorker();
    });
  }
}

async function claim(): Promise<Job | undefined> {
  // Retries back off by a minute per attempt so a flaky upstream isn't hammered.
  const { rows } = await pool.query<Job>(
    `update document_versions v
        set status = 'processing', attempts = attempts + 1, claimed_at = now()
      where v.id = (
        select id from document_versions
         where status = 'queued'
           and (claimed_at is null or claimed_at < now() - interval '1 minute' * attempts)
         order by created_at
         limit 1
         for update skip locked)
     returning v.id, v.document_id, v.user_id, v.mime_type, v.attempts,
               (select name from documents where id = v.document_id) as doc_name`,
  );
  return rows[0];
}

/** A worker that died mid-job leaves its version in 'processing'; put it back. */
async function requeueStale() {
  await pool.query(
    `update document_versions
        set status = case when attempts >= $1 then 'failed'::version_status else 'queued' end,
            error = case when attempts >= $1 then 'Processing failed. Try uploading the file again' end
      where status = 'processing' and claimed_at < now() - $2::interval`,
    [MAX_ATTEMPTS, STALE_AFTER],
  );
}

async function run(job: Job) {
  const started = Date.now();
  try {
    const { rows } = await pool.query<{ data: Buffer }>("select data from upload_blobs where version_id = $1", [
      job.id,
    ]);
    if (!rows[0]) return; // deleted while queued

    const pages = await extract(job.mime_type, rows[0].data);
    const chunks = pages.flatMap((p) => pack(p.text, CHUNK_CHARS, CHUNK_OVERLAP).map((content) => ({ page: p.number, content })));
    if (chunks.length === 0) throw new UnreadableFileError("No text could be extracted from this file");

    // The document name and location go into what's embedded (not what's
    // stored), so "the lease, page 3" style questions match the right chunk.
    const unit = job.mime_type === MIME_BY_KIND.pdf ? "page" : "section";
    const vectors = await embed(chunks.map((c) => `${job.doc_name}, ${unit} ${c.page}\n\n${c.content}`));

    await finalize(job, pages, chunks, vectors);
    console.log(`ingested version ${job.id}: ${pages.length} ${unit}s, ${chunks.length} chunks in ${Date.now() - started}ms`);
  } catch (err) {
    await handleFailure(job, err);
  }
}

async function extract(mime: string, data: Buffer): Promise<ExtractedPage[]> {
  if (mime === MIME_BY_KIND.pdf) {
    const pages = await extractPdf(data);
    const out: ExtractedPage[] = [];
    // Only pages whose tables came out misaligned go to the model.
    for (const page of pages) out.push(await repairTables(page));
    return out;
  }
  if (mime === MIME_BY_KIND.docx) return extractDocx(data);
  return extractText(data);
}

async function finalize(job: Job, pages: ExtractedPage[], chunks: Chunk[], vectors: number[][]) {
  await tx(async (db) => {
    const { rows } = await db.query<{ version: number; current_id: string | null; current_version: number | null }>(
      `select v.version, d.current_version_id as current_id, cv.version as current_version
         from document_versions v
         join documents d on d.id = v.document_id
         left join document_versions cv on cv.id = d.current_version_id
        where v.id = $1
        for update of v, d`,
      [job.id],
    );
    const state = rows[0];
    if (!state) return; // the document was deleted mid-ingest

    // Uploads can finish out of order (v3 is small, v2 is a 900-page PDF).
    // Only a version newer than the current one may take over.
    if (state.current_version !== null && state.version < state.current_version) {
      await db.query(
        `update document_versions set status = 'superseded', page_count = $2, processed_at = now() where id = $1`,
        [job.id, pages.length],
      );
    } else {
      await insertPages(db, job.id, pages);
      await insertChunks(db, job, chunks, vectors);
      await db.query(
        `update document_versions set status = 'ready', page_count = $2, error = null, processed_at = now() where id = $1`,
        [job.id, pages.length],
      );
      if (state.current_id) await supersede(db, state.current_id);
      await db.query("update documents set current_version_id = $2, updated_at = now() where id = $1", [
        job.document_id,
        job.id,
      ]);
    }
    await db.query("delete from upload_blobs where version_id = $1", [job.id]);
  });
}

/** An old version keeps its metadata row only; its text leaves search for good. */
async function supersede(db: pg.PoolClient, versionId: string) {
  await db.query("update document_versions set status = 'superseded' where id = $1", [versionId]);
  await db.query("delete from chunks where version_id = $1", [versionId]);
  await db.query("delete from pages where version_id = $1", [versionId]);
}

async function insertPages(db: pg.PoolClient, versionId: string, pages: ExtractedPage[]) {
  await db.query(
    `insert into pages (version_id, page_number, content)
     select $1, n, c from unnest($2::int[], $3::text[]) as t(n, c)`,
    [versionId, pages.map((p) => p.number), pages.map((p) => p.text)],
  );
}

async function insertChunks(db: pg.PoolClient, job: Job, chunks: Chunk[], vectors: number[][]) {
  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    const batch = chunks.slice(i, i + INSERT_BATCH);
    await db.query(
      `insert into chunks (user_id, version_id, chunk_index, page_start, page_end, content, embedding)
       select $1, $2, idx, page, page, content, emb::vector
         from unnest($3::int[], $4::int[], $5::text[], $6::text[]) as t(idx, page, content, emb)`,
      [
        job.user_id,
        job.id,
        batch.map((_, k) => i + k),
        batch.map((c) => c.page),
        batch.map((c) => c.content),
        batch.map((_, k) => `[${vectors[i + k]!.join(",")}]`),
      ],
    );
  }
}

async function handleFailure(job: Job, err: unknown) {
  const permanent = err instanceof UnreadableFileError;
  if (!permanent && job.attempts < MAX_ATTEMPTS) {
    console.warn(`ingest attempt ${job.attempts} failed for ${job.id}, will retry`, err);
    await pool.query("update document_versions set status = 'queued' where id = $1 and status = 'processing'", [
      job.id,
    ]);
    return;
  }

  if (!permanent) console.error(`ingest failed for ${job.id}`, err);
  const message = permanent ? err.message : "Processing failed. Try uploading the file again";
  // The bytes are only kept to be processed; a failed file doesn't keep them either.
  await tx(async (db) => {
    await db.query(
      `update document_versions set status = 'failed', error = $2, processed_at = now() where id = $1`,
      [job.id, message],
    );
    await db.query("delete from upload_blobs where version_id = $1", [job.id]);
  });
}
