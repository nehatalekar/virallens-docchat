import { tx } from "../db.js";
import { embed } from "../openai.js";

export interface Source {
  chunkId: string;
  versionId: string;
  documentName: string;
  unit: "page" | "section";
  pageStart: number;
  pageEnd: number;
  content: string;
  similarity: number;
  /** Also matched the question's words exactly, not just its meaning. */
  keywordMatch: boolean;
}

const CANDIDATES = 40;
const RRF_K = 60;

/**
 * Hybrid search over the user's current document versions: vector similarity
 * finds paraphrases, full-text search finds exact terms (invoice numbers,
 * names, clause ids) that embeddings blur. The two rankings are merged with
 * reciprocal rank fusion, which needs no score calibration between them.
 */
export async function retrieve(userId: string, question: string, limit: number): Promise<Source[]> {
  const [vector] = await embed([question]);
  return tx(async (db) => {
    // The HNSW scan filters by user after walking the graph; iterative scan
    // keeps going until enough of *this* user's rows are found.
    await db.query("set local hnsw.ef_search = 100");
    await db.query("set local hnsw.iterative_scan = relaxed_order");

    const { rows } = await db.query<{
      id: string;
      version_id: string;
      name: string;
      mime_type: string;
      page_start: number;
      page_end: number;
      content: string;
      similarity: number | null;
      keyword_match: boolean;
    }>(
      `with vec as (
         select c.id, c.embedding <=> $2::vector as distance
           from chunks c
           join documents d on d.current_version_id = c.version_id and d.user_id = $1
          where c.user_id = $1
          order by c.embedding <=> $2::vector
          limit $4
       ),
       vec_ranked as (
         select id, 1 - distance as similarity, row_number() over (order by distance) as rank from vec
       ),
       kw as (
         select c.id, row_number() over (order by ts_rank_cd(c.tsv, q) desc) as rank
           from chunks c
           join documents d on d.current_version_id = c.version_id and d.user_id = $1,
                websearch_to_tsquery('english', $3) q
          where c.user_id = $1 and c.tsv @@ q
          order by ts_rank_cd(c.tsv, q) desc
          limit $4
       ),
       fused as (
         select id,
                max(similarity) as similarity,
                bool_or(from_kw) as keyword_match,
                sum(1.0 / ($6 + rank)) as score
           from (select id, similarity, rank, false as from_kw from vec_ranked
                 union all
                 select id, null, rank, true from kw) r
          group by id
       )
       select c.id, c.version_id, d.name, v.mime_type, c.page_start, c.page_end, c.content, f.similarity, f.keyword_match
         from fused f
         join chunks c on c.id = f.id
         join document_versions v on v.id = c.version_id
         join documents d on d.id = v.document_id
        order by f.score desc
        limit $5`,
      [userId, `[${vector!.join(",")}]`, question, CANDIDATES, limit, RRF_K],
    );

    return rows.map((r) => ({
      chunkId: r.id,
      versionId: r.version_id,
      documentName: r.name,
      unit: r.mime_type === "application/pdf" ? "page" : "section",
      pageStart: r.page_start,
      pageEnd: r.page_end,
      content: r.content,
      similarity: r.similarity ?? 0,
      keywordMatch: r.keyword_match,
    }));
  });
}
