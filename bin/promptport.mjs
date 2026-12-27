#!/usr/bin/env node
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// An installed command should work from any project without trusting that
// project's config or leaving credentials in its working tree.
const home = resolve(process.env.PROMPTPORT_HOME || join(homedir(), ".promptport"));
process.env.PROMPTPORT_HOME = home;
const config = join(home, "bridge.json");
process.env.BRIDGE_CONFIG ||= existsSync(config)
  ? config
  : fileURLToPath(new URL("../bridge.json", import.meta.url));

await import("../dist/main.js");
