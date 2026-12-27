import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, resolve } from "node:path";

function ownerOnly(stat: Stats) {
  return stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
}

export function checkDirectory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || !ownerOnly(stat))
    throw new Error("Use a private directory owned by your account (mode 700).");
}

export function privateDirectory() {
  const dir = resolve(process.env.PROMPTPORT_HOME || ".local");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  checkDirectory(dir);
  return dir;
}

function checkFile(path: string, stat: Stats) {
  if (!stat.isFile() || stat.nlink !== 1 || !ownerOnly(stat))
    throw new Error(
      `Use a private ${basename(path)} file owned by your account, with no links (mode 600).`,
    );
}

export function privateFileExists(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  checkFile(path, stat);
  return true;
}

// Only the creator writes. A second process may have created the file first.
export function ensurePrivateFile(path: string, initial: string) {
  try {
    writeFileSync(path, initial, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!privateFileExists(path)) throw error;
  }
}

// Recheck the descriptor so we validate the actual file we read.
export function readPrivateText(path: string, maxBytes: number) {
  if (!privateFileExists(path)) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    checkFile(path, stat);
    if (stat.size > maxBytes) throw new Error(`${basename(path)} is too large.`);
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}
