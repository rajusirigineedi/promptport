export interface Message {
  role: "system" | "developer" | "user" | "assistant";
  content: string;
}

export interface Generation {
  model: string;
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
  finish(): Pick<Result, "usage" | "finish">;
}

export interface Provider {
  id: string;
  binary: string;
  signInHint?: string;
  statusHint?: string;
  // Defaults to JSON Lines. Other formats are buffered until a clean exit.
  wire?: "jsonl" | "json" | "text";
  check?(probe: Probe): Promise<void>;
  prepare?(cwd: string): Promise<void>;
  launch(prompt: string, model?: string): Launch;
  decoder(): Decoder;
}

export interface Settings {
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
) => Promise<Result>;
