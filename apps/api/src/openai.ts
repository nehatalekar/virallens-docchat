import OpenAI from "openai";
import { config } from "./config.js";

export const openai = new OpenAI({ apiKey: config.OPENAI_API_KEY, maxRetries: 3, timeout: 60_000 });

const EMBED_BATCH = 96;

/** Embeds texts in batches, preserving order. */
export async function embed(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const res = await openai.embeddings.create({
      model: config.OPENAI_EMBEDDING_MODEL,
      input: texts.slice(i, i + EMBED_BATCH),
    });
    for (const item of res.data.sort((a, b) => a.index - b.index)) out.push(item.embedding);
  }
  return out;
}
