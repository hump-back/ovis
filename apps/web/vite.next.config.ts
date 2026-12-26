import { defineConfig, mergeConfig } from "vite";
import client from "../../next/client/vite.config.ts";
import { NEXT_CHUNKS } from "../../scripts/next-shell-build.ts";

/** The new client as a PC serves it at /next: beside what it is by itself, it reaches the PCs of the browser it is opened in (src/next/served.ts). */
export default mergeConfig(client, defineConfig({
  build: { rolldownOptions: { output: { codeSplitting: NEXT_CHUNKS } } },
  // before all else of the client, which reads its way as it loads
  plugins: [{ name: "next-served", enforce: "pre", transform: { filter: { id: /\/next\/client\/main\.tsx$/ }, handler: (code) => `import "../../apps/web/src/next/served.ts";${code}` } }],
}));
