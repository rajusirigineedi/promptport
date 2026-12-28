export interface Message {
  role: "system" | "developer" | "user" | "assistant";
  content: string;
}

export type Route = "chat" | "responses";

// The API resolves aliases before dispatch. Only the configured target can
// determine which CLI to run or which model to pass as a command argument.
export interface Generation {
  model: string;
  target: Target;
  noStore: boolean;
  messages: Message[];
  stream: boolean;
  includeUsage: boolean;
  json: boolean;
}

export interface Usage {
  input: number;
  output: number;
  cached?: number;
  reasoning?: number;
}

export interface Result {
  upstream?: string;
  text: string;
  usage?: Usage;
  finish: "stop" | "length";
}

export interface Target {
  provider: string;
  model?: string;
}

// Providers own their flags and wire format. The bridge owns process creation,
// deadlines, output limits, client cancellation, and the public HTTP schema.
export interface Launch {
  args: string[];
  input: string;
}

export interface Probe {
  (args: string[]): Promise<string>;
}

export interface Decoder {
  // Return only newly generated, user-visible assistant text.
  push(event: unknown): string | undefined;
  // Must fail if the provider did not emit an explicit success marker.
  finish(): Omit<Result, "text">;
}

// Some CLIs need a request/response handshake over stdin before generating.
// The owner of a session is always a single request. No subprocess is shared.
export interface JsonChannel {
  send(message: object): void;
  end(): void;
}

export interface StreamSession extends Decoder {
  args: string[];
  start(channel: JsonChannel): void;
}

export interface Provider {
  id: string;
  binary: string;
  signInHint?: string;
  statusHint?: string;
  // Defaults to JSON Lines. Other formats are buffered until a clean exit.
  wire?: "jsonl" | "json" | "text";
  check?(probe: Probe): Promise<void>;
  // Only adapter-defined settings, never values supplied in a request.
  environment?(cwd: string): Record<string, string>;
  prepare?(cwd: string, probe: Probe): Promise<void>;
  launch(prompt: string, model?: string): Launch;
  streamSession?(prompt: string, model?: string): StreamSession;
  // The optional directory holds per-request artifacts, e.g. a CLI usage report.
  decoder(cwd?: string): Decoder;
}

export type HistoryMode = "off" | "metrics" | "full";
export interface HistoryOptions {
  mode: HistoryMode;
  retentionDays: number;
  maxEntries: number;
}

export interface Settings {
  history: HistoryOptions;
  port: number;
  timeoutMs: number;
  maxConcurrent: number;
  maxQueued: number;
  maxRequestBytes: number;
  maxOutputBytes: number;
  models: ReadonlyMap<string, Target>;
}

export type SendText = (text: string) => Promise<void>;
export type Generate = (
  request: Generation,
  signal: AbortSignal,
  onText: SendText,
  onStart?: (queueMs: number) => void,
) => Promise<Result>;
