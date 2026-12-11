import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { pool } from "../src/db.js";
import { REDACTED_ANSWER } from "../src/documents/routes.js";

const app = createApp();
const email = () => `${randomUUID()}@example.test`;
const PASSWORD = "correct horse battery";

async function signedInAgent() {
  const agent = request.agent(app);
  await agent.post("/auth/signup").send({ email: email(), password: PASSWORD }).expect(201);
  return agent;
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("API against a real database", () => {
  let alice: ReturnType<typeof request.agent>;
  let bob: ReturnType<typeof request.agent>;

  beforeAll(async () => {
    alice = await signedInAgent();
    bob = await signedInAgent();
  });
  afterAll(() => pool.end());

  describe("auth", () => {
    it("rejects a duplicate signup and a wrong password the same way regardless of email", async () => {
      const address = email();
      await request(app).post("/auth/signup").send({ email: address, password: PASSWORD }).expect(201);
      await request(app).post("/auth/signup").send({ email: address.toUpperCase(), password: PASSWORD }).expect(409);

      const wrong = await request(app).post("/auth/login").send({ email: address, password: "nope nope nope" });
      const unknown = await request(app).post("/auth/login").send({ email: email(), password: PASSWORD });
      expect(wrong.status).toBe(401);
      expect(unknown.body).toEqual(wrong.body);
    });

    it("ends the session on logout", async () => {
      const agent = await signedInAgent();
      await agent.get("/auth/me").expect(200);
      await agent.post("/auth/logout").expect(204);
      await agent.get("/auth/me").expect(401);
    });

    it("requires a session for documents", async () => {
      await request(app).get("/documents").expect(401);
    });
  });

  describe("documents", () => {
    let documentId: string;
    let firstVersionId: string;

    it("groups uploads with the same name into versions and ignores identical re-uploads", async () => {
      const first = await alice.post("/documents").attach("file", Buffer.from("Rent is 1200 per month."), "Lease.txt");
      expect(first.status).toBe(202);
      expect(first.body.version).toBe(1);
      documentId = first.body.documentId;
      firstVersionId = first.body.versionId;

      const again = await alice.post("/documents").attach("file", Buffer.from("Rent is 1200 per month."), "lease.txt");
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ duplicate: true, versionId: firstVersionId });

      const second = await alice.post("/documents").attach("file", Buffer.from("Rent is 1300 per month."), "LEASE.md");
      expect(second.status).toBe(202);
      expect(second.body).toMatchObject({ documentId, version: 2 });
    });

    it("rejects files whose contents don't match their extension", async () => {
      const res = await alice.post("/documents").attach("file", Buffer.from("not really a pdf"), "fake.pdf");
      expect(res.status).toBe(415);
    });

    it("never shows or touches another user's documents", async () => {
      await pool.query("insert into pages (version_id, page_number, content) values ($1, 1, 'secret page')", [
        firstVersionId,
      ]);

      const list = await bob.get("/documents").expect(200);
      expect(list.body.documents).toEqual([]);
      await bob.get(`/documents/versions/${firstVersionId}/pages/1`).expect(404);
      await bob.delete(`/documents/${documentId}`).expect(404);
      await bob
        .post("/documents")
        .field("documentId", documentId)
        .attach("file", Buffer.from("hijack"), "x.txt")
        .expect(404);

      const own = await alice.get(`/documents/versions/${firstVersionId}/pages/1`).expect(200);
      expect(own.body.content).toBe("secret page");
    });

    it("accepts a direct upload once per ticket, and only from the web app's origin", async () => {
      const issued = await alice.post("/documents/upload-ticket").send({}).expect(200);
      expect(issued.body.url).toBe("http://api.example.test/uploads");

      const preflight = await request(app).options("/uploads").set("Origin", "http://web.example.test").expect(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe("http://web.example.test");
      const foreign = await request(app).options("/uploads").set("Origin", "http://evil.example.test").expect(204);
      expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();

      const send = () =>
        request(app)
          .post("/uploads")
          .set("Authorization", `Bearer ${issued.body.ticket}`)
          .attach("file", Buffer.from("Parking is 120 per month."), "Direct.txt");
      const first = await send().expect(202);
      await send().expect(401);
      await request(app).post("/uploads").attach("file", Buffer.from("x"), "x.txt").expect(401);

      const docs = await alice.get("/documents").expect(200);
      expect(docs.body.documents.map((d: { id: string }) => d.id)).toContain(first.body.documentId);
    });

    it("won't issue a ticket for another user's document", async () => {
      const mine = await alice.post("/documents").attach("file", Buffer.from("Only mine."), "Private.txt").expect(202);
      await bob.post("/documents/upload-ticket").send({ documentId: mine.body.documentId }).expect(404);
    });

    it("deletes everything and redacts answers that cited the document", async () => {
      const { rows: userRows } = await pool.query("select user_id from documents where id = $1", [documentId]);
      const userId = userRows[0].user_id;
      const { rows: chunkRows } = await pool.query(
        `insert into chunks (user_id, version_id, chunk_index, page_start, page_end, content, embedding)
         values ($1, $2, 0, 1, 1, 'secret page', array_fill(0, array[1536])::vector) returning id`,
        [userId, firstVersionId],
      );
      const { rows: convRows } = await pool.query("insert into conversations (user_id) values ($1) returning id", [userId]);
      const { rows: msgRows } = await pool.query(
        `insert into messages (conversation_id, user_id, role, content)
         values ($1, $2, 'assistant', 'The rent is 1200 [1].') returning id`,
        [convRows[0].id, userId],
      );
      await pool.query(
        `insert into message_citations (message_id, marker, version_id, chunk_id, page_start, page_end, quote)
         values ($1, 1, $2, $3, 1, 1, 'Rent is 1200')`,
        [msgRows[0].id, firstVersionId, chunkRows[0].id],
      );

      await alice.delete(`/documents/${documentId}`).expect(204);

      const { rows: msg } = await pool.query("select content from messages where id = $1", [msgRows[0].id]);
      expect(msg[0].content).toBe(REDACTED_ANSWER);
      const counts = await pool.query(
        `select
           (select count(*) from document_versions where document_id = $1)::int as versions,
           (select count(*) from chunks where version_id = $2)::int as chunks,
           (select count(*) from pages where version_id = $2)::int as pages,
           (select count(*) from upload_blobs where version_id = $2)::int as blobs,
           (select count(*) from message_citations where message_id = $3)::int as citations`,
        [documentId, firstVersionId, msgRows[0].id],
      );
      expect(counts.rows[0]).toEqual({ versions: 0, chunks: 0, pages: 0, blobs: 0, citations: 0 });
    });
  });
});
