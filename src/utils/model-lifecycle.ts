// Models their own vendor has retired, dated for retirement or replaced.
// Single source of truth for the Model Lifecycle auditor; read from the vendor
// pages below on 2026-12-31. List only what a vendor page states, except
// where OpenClaw rewrites the id (see the Google rows): an unlisted
// model is "unknown", never "fine" or "bad". Image, audio, realtime, embedding,
// fine-tuned and completions-only models are left out on purpose.
//
// Old ids stay in model-costs.ts on purpose: people still have them configured.

export type ModelVendor = "openai" | "anthropic" | "google";

export type ModelLifecycleEntry = {
  provider: ModelVendor;
  id: string; // exact model id, no provider prefix
  replacement: string; // bare id
  source: string;
} & (
  | {
      // Status when the table was last checked. "ending" turns into "retired" by
      // itself once `date` has passed; use lookupModelLifecycle() for the live value.
      status: "retired" | "ending";
      date: string; // YYYY-MM-DD, last day of service
    }
  | {
      status: "replaced"; // still answers: the vendor routes requests to `replacement`
      date?: string; // YYYY-MM-DD the routing started; absent when the vendor gives none
    }
);

const SOURCES: Record<ModelVendor, string> = {
  openai: "https://developers.openai.com/api/docs/deprecations",
  anthropic: "https://platform.claude.com/docs/en/about-claude/model-deprecations",
  google: "https://ai.google.dev/gemini-api/docs/deprecations",
};

function dated(
  provider: ModelVendor,
  status: "retired" | "ending",
  date: string,
  replacement: string,
  ids: string[]
): ModelLifecycleEntry[] {
  return ids.map((id) => ({ provider, id, status, date, replacement, source: SOURCES[provider] }));
}

function replaced(provider: ModelVendor, id: string, replacement: string, date?: string): ModelLifecycleEntry {
  return { provider, id, status: "replaced", replacement, source: SOURCES[provider], ...(date ? { date } : {}) };
}

export const MODEL_LIFECYCLE: readonly ModelLifecycleEntry[] = [
  ...dated("openai", "ending", "2027-01-14", "gpt-6-luna", [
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
  ...dated("openai", "ending", "2027-04-01", "gpt-6.2-sol", ["gpt-5.3-codex", "gpt-5.1", "gpt-5.1-2025-11-13"]),
  ...dated("openai", "ending", "2027-04-01", "gpt-6-luna", ["gpt-5.4-nano", "gpt-5.4-nano-2026-03-17"]),
  ...dated("openai", "retired", "2026-12-11", "gpt-6.2-sol", [
    "gpt-5",
    "gpt-5-2025-08-07",
    "gpt-5-pro",
    "gpt-5-pro-2025-10-06",
    "o3",
    "o3-2025-04-16",
    "o3-pro",
    "o3-pro-2025-06-10",
  ]),
  ...dated("openai", "retired", "2026-12-11", "gpt-6.1-terra", ["gpt-5-mini", "gpt-5-mini-2025-08-07"]),
  ...dated("openai", "retired", "2026-12-11", "gpt-6-luna", ["gpt-5-nano", "gpt-5-nano-2025-08-07"]),
  ...dated("openai", "retired", "2026-10-23", "gpt-5.6-luna", ["gpt-4.1-nano", "gpt-4.1-nano-2025-04-14"]),
  ...dated("openai", "retired", "2026-10-23", "gpt-5.6-sol", [
    "gpt-4o-2024-05-13",
    "gpt-4-turbo",
    "gpt-4-turbo-2024-04-09",
    "gpt-4-1106-preview",
    "gpt-4",
    "gpt-4-0613",
    "o1",
    "o1-2024-12-17",
    "o1-pro",
    "o1-pro-2025-03-19",
    "o3-mini",
    "o3-mini-2025-01-31",
  ]),
  ...dated("openai", "retired", "2026-10-23", "gpt-5.6-terra", [
    "o4-mini",
    "o4-mini-2025-04-16",
    "gpt-3.5-turbo",
    "gpt-3.5-turbo-0125",
  ]),
  ...dated("openai", "retired", "2026-09-28", "gpt-5.6-terra", ["gpt-3.5-turbo-1106"]),

  ...dated("anthropic", "ending", "2027-01-22", "claude-opus-5-6", ["claude-opus-4-5", "claude-opus-4-5-20251101"]),
  ...dated("anthropic", "retired", "2026-08-05", "claude-opus-4-8", ["claude-opus-4-1-20250805"]),
  ...dated("anthropic", "retired", "2026-06-15", "claude-opus-4-8", ["claude-opus-4-20250514"]),
  ...dated("anthropic", "retired", "2026-01-05", "claude-opus-4-8", ["claude-3-opus-20240229"]),
  ...dated("anthropic", "retired", "2026-11-30", "claude-sonnet-5-6", [
    "claude-sonnet-4-5",
    "claude-sonnet-4-5-20250929",
  ]),
  ...dated("anthropic", "retired", "2026-06-15", "claude-sonnet-5-5", ["claude-sonnet-4-20250514"]),
  ...dated("anthropic", "retired", "2026-02-19", "claude-sonnet-5-5", ["claude-3-7-sonnet-20250219"]),
  ...dated("anthropic", "retired", "2025-10-28", "claude-sonnet-5-5", [
    "claude-3-5-sonnet-20240620",
    "claude-3-5-sonnet-20241022",
  ]),
  ...dated("anthropic", "retired", "2025-07-21", "claude-sonnet-5-5", ["claude-3-sonnet-20240229"]),
  // Anthropic names claude-haiku-4-5-20251001 for these, but its own earliest retirement date (2026-10-15) has gone by.
  ...dated("anthropic", "retired", "2026-02-19", "claude-haiku-5-5", ["claude-3-5-haiku-20241022"]),
  ...dated("anthropic", "retired", "2026-04-20", "claude-haiku-5-5", ["claude-3-haiku-20240307"]),

  ...dated("google", "retired", "2026-06-01", "gemini-3.6-flash", ["gemini-2.0-flash", "gemini-2.0-flash-001"]),
  // Google names gemini-3.1-flash-lite for some of these; it ends too, so suggest its successor.
  ...dated("google", "retired", "2026-06-01", "gemini-3.5-flash-lite", [
    "gemini-2.0-flash-lite",
    "gemini-2.0-flash-lite-001",
  ]),
  // OpenClaw sends this preview as gemini-3.1-flash-lite, and gemini-3-pro-preview (so not listed) as gemini-3.1-pro-preview: modelIdNormalization in its dist/extensions/google/openclaw.plugin.json.
  ...dated("google", "ending", "2027-05-07", "gemini-3.5-flash-lite", [
    "gemini-3.1-flash-lite",
    "gemini-3.1-flash-lite-preview",
  ]),
  ...dated("google", "retired", "2026-02-17", "gemini-3.5-flash-lite", ["gemini-2.5-flash-preview-09-2025"]),
  ...dated("google", "retired", "2026-03-31", "gemini-3.5-flash-lite", ["gemini-2.5-flash-lite-preview-09-2025"]),
  replaced("google", "gemini-2.5-flash", "gemini-3.5-flash-lite", "2026-12-01"),
  replaced("google", "gemini-2.5-pro", "gemini-3.8-flash", "2026-12-01"),
  replaced("google", "gemini-3.7-flash", "gemini-3.8-flash"),
  replaced("google", "gemini-3.5-flash", "gemini-3.6-flash"),
];

// Provider ids that stand for the vendor itself, judged by the vendor's API dates.
// Everything else stays silent: aggregators and local runtimes keep their own
// catalogues, and openai-codex/ and codex/ are legacy names for the ChatGPT login,
// which has its own model list. openai/ can be a ChatGPT login too; a ref doesn't
// tell which. An address set in models.providers is the auditor's concern.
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
 * Splits a "provider/model@profile" ref on the first "/", trimming the parts. As
 * in OpenClaw's splitTrailingAuthProfile, "@" after the last "/" starts an auth
 * profile, unless a date (@20240513) or quantisation tag (@q4_k_m, @8bit) follows.
 */
export function splitModelRef(ref: string): { provider: string; model: string; profile?: string } {
  const slash = ref.indexOf("/");
  const provider = ref.slice(0, Math.max(slash, 0)).trim();
  const model = ref.slice(slash + 1).trim();
  let at = model.indexOf("@", model.lastIndexOf("/") + 1);
  for (const partOfModel of [/^\d{8}(?:@|$)/, /^(?:i?q\d+(?:_[a-z0-9]+)*|\d+bit)(?:@|$)/i]) {
    if (at > 0 && partOfModel.test(model.slice(at + 1))) at = model.indexOf("@", at + 1);
  }
  const profile = at > 0 ? model.slice(at + 1).trim() : "";
  return profile ? { provider, model: model.slice(0, at).trim(), profile } : { provider, model };
}

/**
 * Lifecycle entry for a "provider/model" ref, with `status` as of `now`, or null
 * when the provider is not a vendor's or the model is not listed.
 *
 * Read as OpenClaw reads it: any case for the provider, auth profile ignored. The
 * model must match exactly, case included: gpt-4.1-mini is not gpt-4.1. A dated
 * model works through its date (UTC) and is retired from the next day.
 */
export function lookupModelLifecycle(ref: string, now: Date = new Date()): ModelLifecycleEntry | null {
  const { provider, model } = splitModelRef(ref);
  const vendor = VENDOR_ROUTES.get(provider.toLowerCase());
  const entry = vendor && BY_VENDOR_AND_ID.get(`${vendor}/${model}`);
  if (!entry) return null;
  if (entry.status === "replaced") return entry;
  return { ...entry, status: now.toISOString().slice(0, 10) > entry.date ? "retired" : "ending" };
}
