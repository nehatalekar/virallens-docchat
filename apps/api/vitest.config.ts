import { defineConfig } from "vitest/config";

// Unit tests need nothing. The API tests need a Postgres with pgvector and
// run only when TEST_DATABASE_URL is set (see README); OpenAI is never called.
export default defineConfig({
  test: {
    globalSetup: "./test/global-setup.ts",
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://unused@localhost:5432/unused",
      OPENAI_API_KEY: "sk-test-not-used",
      PUBLIC_API_URL: "http://api.example.test",
      WEB_ORIGIN: "http://web.example.test",
      PROXY_SECRET: "test-proxy-secret-0123456789",
    },
  },
});
