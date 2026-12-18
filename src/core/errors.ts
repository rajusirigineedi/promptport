export class BridgeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly param: string | null;

  constructor(status: number, code: string, message: string, param: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.param = param;
  }

  payload() {
    const type =
      this.status === 401
        ? "authentication_error"
        : this.status === 429
          ? "rate_limit_error"
          : this.status >= 500
            ? "server_error"
            : "invalid_request_error";
    return { message: this.message, type, code: this.code, param: this.param };
  }
}

export function safeError(error: unknown) {
  return error instanceof BridgeError
    ? error
    : new BridgeError(500, "internal_error", "Internal bridge error.");
}

export function bad(param: string, message: string): never {
  throw new BridgeError(400, "invalid_request", message, param);
}

export function malformed(): never {
  throw new BridgeError(
    502,
    "invalid_cli_output",
    "CLI output was invalid or incomplete. Check the CLI version and authentication.",
  );
}

export function toolError(): never {
  throw new BridgeError(
    502,
    "unexpected_tool",
    "The client requested an agent tool. This bridge only accepts text generation.",
  );
}

export function authError(provider: string): BridgeError {
  return new BridgeError(
    503,
    "provider_auth_required",
    "Check the " +
      provider +
      " CLI sign-in and account type in a terminal. Run npm run doctor for details.",
  );
}

// CLI diagnostics can include prompts, credentials, paths, and account details.
// Classify them privately. Never echo a raw diagnostic into HTTP or the log.
export function providerError(provider: string, diagnostic: string): BridgeError {
  if (
    /rate.?limit|too many requests|exhausted|quota|usage limit|\b429\b|out of credits|hit your limit/i.test(
      diagnostic,
    )
  )
    return new BridgeError(
      429,
      "provider_rate_limit",
      provider + " has reached a usage or rate limit.",
    );
  if (
    /unauthorized|forbidden|authenticat|auth method|not logged|log ?in|sign.?in|api.?key|\b40[13]\b|token expired|credential|oauth/i.test(
      diagnostic,
    )
  )
    return authError(provider);
  if (
    /unknown option|unexpected argument|unknown flag|unrecognized (option|argument)|invalid option|unknown feature/i.test(
      diagnostic,
    )
  )
    return new BridgeError(
      502,
      "unsupported_cli_version",
      "Check your " + provider + " CLI version and supported flags.",
    );
  if (
    /model.{0,60}(?:unavailable|unknown|invalid|unsupported|not supported|not found|does not exist)/i.test(
      diagnostic,
    )
  )
    return new BridgeError(
      502,
      "provider_model_unavailable",
      "Check the configured model and your account's access.",
    );
  return new BridgeError(
    502,
    "provider_error",
    provider + " could not complete the request. Check the client in a terminal.",
  );
}
