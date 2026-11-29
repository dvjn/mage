import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "src/server/app/schema.ts",
  out: "src/server/platform/db/migrations",
});
