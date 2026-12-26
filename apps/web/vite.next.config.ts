import { defineConfig, mergeConfig } from "vite";
import client from "../../next/client/vite.config.ts";

/** The new client as a PC serves it at /next: beside what it is by itself, it reaches the PCs of the browser it is opened in (src/next/served.ts). */
export default mergeConfig(client, defineConfig({
  // What the page starts with stays in one file. What is loaded later shares parts of it, which would else be files of their own:
  // more to load, and run before the way is handed in that they read. The signs that several later parts draw are one file and
  // not one each: a browser asks for six at a time, and a chat would have needed ten more
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: "index", tags: ["$initial"] }, { name: "signs", test: /lucide-react\/dist\/esm\/icons\//, minShareCount: 2 }] } } } },
  // before all else of the client, which reads its way as it loads
  plugins: [{ name: "next-served", enforce: "pre", transform: { filter: { id: /\/next\/client\/main\.tsx$/ }, handler: (code) => `import "../../apps/web/src/next/served.ts";${code}` } }],
}));
