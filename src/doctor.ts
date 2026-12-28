import { isolated } from "./core/isolated.ts";
import type { Settings } from "./core/types.ts";
import { providers } from "./providers/index.ts";
import { executable, probe } from "./core/process.ts";
import { BridgeError, safeError } from "./core/errors.ts";

export async function doctor(config: Settings) {
  console.log("Local CLI checks only. No generation requests.");
  for (const id of new Set([...config.models.values()].map((t) => t.provider))) {
    const provider = providers.get(id)!;
    let version = "";
    try {
      await isolated(async (cwd) => {
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new BridgeError(504, "timeout", "CLI did not respond.")),
          10000,
        );
        try {
          const check = probe({
            provider,
            cwd,
            file: executable(provider),
            signal: controller.signal,
          });
          version =
            (await check(["--version"]))
              .match(/\d+\.\d+\.\d+[-.a-zA-Z0-9]*/)?.[0]
              ?.replace(/\.$/, "") ?? "unknown";
          await provider.check?.(check);
        } finally {
          clearTimeout(timer);
        }
      });
      console.log(id, version, provider.statusHint ?? "available");
    } catch (error) {
      const safe = safeError(error);
      console.log(
        id,
        version || "—",
        safe.code,
        safe.code === "provider_auth_required"
          ? (provider.signInHint ?? safe.message)
          : safe.message,
      );
      process.exitCode = 1;
    }
  }
}
