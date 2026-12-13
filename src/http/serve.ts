import { existsSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { catchUpWindowSeconds } from "../domain/defaults.ts";
import { tenancyMode } from "../domain/tenant.ts";
import { loadProfiles } from "../profiles/load.ts";
import { publishDue } from "../publisher/publish.ts";
import { systemNow } from "../signers/batch.ts";
import { publishToRelay } from "../test-relay/client.ts";
import { billingFromEnv } from "../billing/config.ts";
import { processDataDir } from "../tenancy/data-dir.ts";
import { createApp } from "./app.ts";
import { assertPublicHostEnv } from "./public-host.ts";

const publicHost = assertPublicHostEnv();
const root = process.env.NOSTR_SCHEDULER_DATA ?? join(process.cwd(), "data");
const tenancy = tenancyMode();
const dataDir = processDataDir({ tenancy, root, tenantId: process.env.NOSTR_SCHEDULER_TENANT_ID });
const port = Number(process.env.PORT ?? 4173);
const profilesPath = join(dataDir, "profiles.yaml");
const { app, store, close } = createApp({
  dataDir,
  dataRoot: root,
  staticDir: join(process.cwd(), "web/dist"),
  tenancy,
  billing: billingFromEnv(),
});

let timer: ReturnType<typeof setInterval> | undefined;
if (process.env.NOSTR_SCHEDULER_PUBLISH_WATCH === "1") {
  let publishing = false;
  timer = setInterval(() => {
    if (publishing) return;
    publishing = true;
    void (async () => {
      try {
        const profiles = existsSync(profilesPath) ? loadProfiles(profilesPath) : [];
        await publishDue({
          store,
          profiles,
          transport: { publish: publishToRelay },
          now: systemNow,
          windowSeconds: catchUpWindowSeconds(),
        });
      } catch (error: unknown) {
        console.error(error instanceof Error ? error.message : "publish failed");
      } finally {
        publishing = false;
      }
    })();
  }, 1000);
}

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  if (timer) clearInterval(timer);
  close();
  process.exit(0);
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => {
  console.log(`ui http://127.0.0.1:${info.port}`);
  if (publicHost) console.log(`public https://${publicHost}`);
});
