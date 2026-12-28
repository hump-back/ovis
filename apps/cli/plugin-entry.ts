export async function runPluginEntry(): Promise<void> {
  await (await import("./plugin.ts")).runPlugin();
}
