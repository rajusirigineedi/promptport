import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Give each CLI a fresh working directory, including during login checks.
export async function isolated<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "promptport-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 });
  }
}
