// Models their own vendor has retired, dated for retirement or replaced.
// Single source of truth for the Model Lifecycle auditor; checked against the
// vendor pages below on 2026-12-31. List only what a vendor page states: an
// unlisted model is "unknown", never "fine" or "bad".
//
// Old ids stay in model-costs.ts on purpose: people still have them configured.

export type ModelVendor = "openai" | "anthropic" | "google";
export type ModelLifecycleStatus = "retired" | "ending" | "replaced";

export interface ModelLifecycleEntry {
  provider: ModelVendor;
  id: string; // exact model id, no provider prefix
  // Status when the table was last checked. "ending" turns into "retired" by
  // itself once `date` has passed; use lookupModelLifecycle() for the live value.
  status: ModelLifecycleStatus;
  // YYYY-MM-DD: last day of service for retired/ending; for replaced, the day
  // the vendor started answering with `replacement` instead.
  date: string;
  replacement?: string; // bare id; absent when the vendor's suggestion is not known
  source: string;
}

const OPENAI = "https://developers.openai.com/api/docs/deprecations";
const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/model-deprecations";
const GOOGLE = "https://ai.google.dev/gemini-api/docs/deprecations";

function entries(
  provider: ModelVendor,
  source: string,
  status: ModelLifecycleStatus,
  date: string,
  replacement: string | undefined,
  ids: string[]
): ModelLifecycleEntry[] {
  return ids.map((id) => ({ provider, id, status, date, ...(replacement ? { replacement } : {}), source }));
}

export const MODEL_LIFECYCLE: readonly ModelLifecycleEntry[] = [
  ...entries("openai", OPENAI, "ending", "2027-01-14", "gpt-6-luna", [
    "gpt-4o",
    "gpt-4o-2024-08-06",
    "gpt-4o-2024-11-20",
    "gpt-4o-mini",
    "gpt-4o-mini-2024-07-18",
    "gpt-4.1",
    "gpt-4.1-2025-04-14",
    "gpt-4.1-mini",
    "gpt-4.1-mini-2025-04-14",
  ]),
  ...entries("openai", OPENAI, "ending", "2027-04-01", "gpt-6.2-sol", ["gpt-5.3-codex", "gpt-5.1"]),
  ...entries("openai", OPENAI, "ending", "2027-04-01", "gpt-6-luna", ["gpt-5.4-nano"]),
  // Replacements for these were not captured, so none is suggested.
  ...entries("openai", OPENAI, "retired", "2026-12-11", undefined, [
    "gpt-5",
    "gpt-5-mini",
    "gpt-5-nano",
    "gpt-5-pro",
    "o3",
    "o3-pro",
  ]),
  ...entries("openai", OPENAI, "retired", "2026-10-23", undefined, ["gpt-4.1-nano"]),

  // Opus is absent because its rows were not checked.
  ...entries("anthropic", ANTHROPIC, "retired", "2026-11-30", "claude-sonnet-5-6", [
    "claude-sonnet-4-5",
    "claude-sonnet-4-5-20250929",
  ]),
  ...entries("anthropic", ANTHROPIC, "retired", "2026-06-15", "claude-sonnet-5-5", ["claude-sonnet-4-20250514"]),
  ...entries("anthropic", ANTHROPIC, "retired", "2026-02-19", "claude-sonnet-5-5", ["claude-3-7-sonnet-20250219"]),
  ...entries("anthropic", ANTHROPIC, "retired", "2026-02-19", "claude-haiku-5-5", ["claude-3-5-haiku-20241022"]),
  ...entries("anthropic", ANTHROPIC, "retired", "2026-04-20", "claude-haiku-5-5", ["claude-3-haiku-20240307"]),

  ...entries("google", GOOGLE, "retired", "2026-06-01", "gemini-3.6-flash", ["gemini-2.0-flash"]),
  // Still answers: Google routes requests to the replacement.
  ...entries("google", GOOGLE, "replaced", "2026-12-01", "gemini-3.5-flash-lite", ["gemini-2.5-flash"]),
];

// Provider halves that reach the vendor's own API. Everything else stays silent:
// aggregators and local runtimes keep their own catalogues, and openai-codex/ and
// codex/ are ChatGPT-login routes with their own model list.
const VENDOR_ROUTES: ReadonlyMap<string, ModelVendor> = new Map<string, ModelVendor>([
  ["openai", "openai"],
  ["anthropic", "anthropic"],
  ["claude-cli", "anthropic"],
  ["google", "google"],
  ["google-ai", "google"],
  ["gemini", "google"],
]);

const BY_VENDOR_AND_ID: ReadonlyMap<string, ModelLifecycleEntry> = new Map(
  MODEL_LIFECYCLE.map((e) => [`${e.provider}/${e.id}`, e])
);

/**
 * Lifecycle entry for a "provider/model" ref, with `status` as of `now`, or null
 * when the ref is not a vendor route or the model is not listed.
 *
 * The ref is split on the first "/" (as OpenClaw does) and the model half must
 * match exactly: gpt-4.1-mini is not gpt-4.1. A dated model works through its
 * date (UTC) and is retired from the next day.
 */
export function lookupModelLifecycle(ref: string, now: Date = new Date()): ModelLifecycleEntry | null {
  const slash = ref.indexOf("/");
  const vendor = VENDOR_ROUTES.get(ref.slice(0, Math.max(slash, 0)));
  const entry = vendor && BY_VENDOR_AND_ID.get(`${vendor}/${ref.slice(slash + 1)}`);
  if (!entry) return null;
  if (entry.status === "replaced") return entry;
  return { ...entry, status: now.toISOString().slice(0, 10) > entry.date ? "retired" : "ending" };
}
