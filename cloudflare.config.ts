import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "moviefinder",
    entrypoint,
    compatibilityDate: "2026-12-20",
    triggers: [triggers.scheduled({ schedule: "15 0 * * *" })],
    env: {
      DB: bindings.d1({
        id: "0b9ce691-5c24-4ada-b5cf-e7283e9f58c9",
        name: "moviefinder-db",
      }),
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/health"],
    },
  },
});
