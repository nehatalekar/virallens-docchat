import { z } from "zod";

// Compose passes unset optional variables through as "", which means "not set".
const optional = <T extends z.ZodTypeAny>(type: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), type.optional());

const schema = z.object({
  DATABASE_URL: z.string().url(),
  OPENAI_API_KEY: z.string().min(1, "OPENAI_API_KEY is required"),
  OPENAI_CHAT_MODEL: z.string().default("gpt-4.1-mini"),
  OPENAI_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  PORT: z.coerce.number().int().default(4000),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  // Hosted setup only (see README, "Deploy"). The web app's proxy can't carry
  // large uploads on Vercel, so the browser sends files straight here.
  PUBLIC_API_URL: optional(z.string().url()),
  WEB_ORIGIN: optional(z.string().url()),
  // Shared with the web app. A request carrying it came through the proxy, so
  // its X-Forwarded-For (the visitor's address) can be trusted.
  PROXY_SECRET: optional(z.string().min(16, "PROXY_SECRET must be at least 16 characters")),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    console.error(`Invalid environment:\n${issues}`);
    process.exit(1);
  }
  return parsed.data;
}

export const config = load();
