/**
 * What a failed send may leave in the server log: the mail library's error code and
 * the mail server's response code, for example "EENVELOPE/550" (planning#5012).
 *
 * Never log the error itself. Its message, `response`, `rejected` and `rejectedErrors`
 * quote the mail server, and the mail server quotes the visitor's address and
 * sometimes the message.
 */
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]*$/;

export function mailErrorCodes(error: unknown): string {
  if (typeof error !== "object" || error === null) return "unknown";

  const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
  const parts: string[] = [];
  if (typeof code === "string" && ERROR_CODE_RE.test(code)) parts.push(code);
  if (typeof responseCode === "number") parts.push(String(responseCode));
  return parts.join("/") || "unknown";
}
