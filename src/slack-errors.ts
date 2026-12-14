import { ErrorCode } from "@slack/web-api";

export interface SlackFailure {
  error: string;
  retryAfter?: number;
}

// with rejectRateLimitedCalls the client throws instead of sleeping, so
// retry timing stays under our control and inside the function time limit
export function slackFailure(e: unknown): SlackFailure | null {
  const err = e as {
    code?: string;
    retryAfter?: number;
    data?: { error?: string };
  };
  if (err?.code === ErrorCode.RateLimitedError) {
    return { error: "ratelimited", retryAfter: err.retryAfter };
  }
  if (err?.code === ErrorCode.PlatformError) {
    return { error: err.data?.error ?? "unknown_error" };
  }
  return null;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
