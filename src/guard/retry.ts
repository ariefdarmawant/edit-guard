import { ForgeKvsAPIError } from '@forge/kvs';
import { ConfluenceError } from '../confluence/client';

export type Sleep = (ms: number) => Promise<void>;
/**
 * Runs `fn`, retrying transient Confluence and KVS failures (or, with `retryIf`, only those it accepts).
 * One retrier shares one wait budget.
 */
export type Retry = <T>(fn: () => Promise<T>, retryIf?: (e: unknown) => boolean) => Promise<T>;

export const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 500;
/**
 * Total time one handled event may spend waiting between attempts. Trigger functions cannot set
 * `timeoutSeconds` (forge lint: only consumer and scheduledTrigger functions can), so this stays well
 * inside the platform's default invocation limit and leaves room for the calls themselves.
 */
export const WAIT_BUDGET_MS = 10_000;

export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const transientStatus = (status: number | undefined) => status !== undefined && (status === 429 || status >= 500);

/**
 * 429 and 5xx from Confluence or from KVS are worth another try. Confluence's 401, 403, 404 and malformed
 * responses are not, and neither are KVS's 4xx answers (validation errors such as a bad key or value, or
 * a FAIL_IF_EXISTS key that exists) nor errors the KVS client raises before sending anything.
 */
export const isTransient = (e: unknown): boolean =>
  e instanceof ConfluenceError
    ? transientStatus(e.status)
    : e instanceof ForgeKvsAPIError && transientStatus(e.responseDetails?.status);

export function retrier(sleep: Sleep, budgetMs = WAIT_BUDGET_MS): Retry {
  let left = budgetMs;
  return async <T>(fn: () => Promise<T>, retryIf: (e: unknown) => boolean = isTransient): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (!isTransient(e) || !retryIf(e) || attempt >= MAX_ATTEMPTS) throw e;
        // Retry-After wins when present; otherwise exponential backoff with jitter so parallel
        // handlers hitting the same rate limit do not retry in lockstep.
        const delay =
          (e instanceof ConfluenceError ? e.retryAfterMs : undefined) ??
          BASE_DELAY_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * (BASE_DELAY_MS / 2));
        if (delay > left) throw e;
        left -= delay;
        await sleep(delay);
      }
    }
  };
}
