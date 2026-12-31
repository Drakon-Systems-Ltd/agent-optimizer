import type { AuditResult, OpenClawConfig } from "../../types.js";
import { lookupModelLifecycle, type ModelLifecycleEntry, type ModelVendor } from "../../utils/model-lifecycle.js";

const VENDOR_NAMES: Record<ModelVendor, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
};

/** Every configured model ref with the config path it sits at. Tolerates malformed values. */
function configuredRefs(config: OpenClawConfig): Array<{ path: string; ref: string }> {
  const found: Array<{ path: string; ref: string }> = [];
  const add = (path: string, ref: unknown) => {
    if (typeof ref === "string") found.push({ path, ref });
  };

  const defaults = config.agents?.defaults;
  for (const key of ["model", "imageModel"] as const) {
    const path = `agents.defaults.${key}`;
    const value: unknown = defaults?.[key];
    add(path, value);
    if (value && typeof value === "object") {
      const { primary, fallbacks } = value as { primary?: unknown; fallbacks?: unknown };
      add(`${path}.primary`, primary);
      if (Array.isArray(fallbacks)) for (const f of fallbacks) add(`${path}.fallbacks`, f);
    }
  }

  const imageModels: unknown = config.tools?.media?.image?.models;
  if (Array.isArray(imageModels)) {
    for (const entry of imageModels) {
      if (typeof entry?.model !== "string") continue;
      // With a provider set, `model` is that provider's id even if it contains a
      // "/" (openrouter + "openai/gpt-4o" is an OpenRouter model).
      const provider = typeof entry.provider === "string" ? entry.provider : "";
      add("tools.media.image.models", provider ? `${provider}/${entry.model}` : entry.model);
    }
  }
  return found;
}

function describe(ref: string, path: string, entry: ModelLifecycleEntry, replacement: string | null): string {
  const vendor = VENDOR_NAMES[entry.provider];
  const subject = `${ref} (${path})`;
  switch (entry.status) {
    case "retired":
      return `${subject} was retired by ${vendor} on ${entry.date} — requests to it fail`;
    case "ending":
      return `${subject} is being retired by ${vendor} on ${entry.date} — requests will fail after that`;
    case "replaced":
      return `${subject} was replaced by ${vendor}: since ${entry.date} requests are answered by ${replacement ?? "another model"}`;
  }
}

/**
 * Flags configured models their own vendor has retired, dated for retirement or
 * replaced. Never auto-fixable: changing someone's model is their choice.
 */
export function auditModelLifecycle(config: OpenClawConfig, now: Date = new Date()): AuditResult[] {
  const results: AuditResult[] = [];
  const seen = new Set<string>();

  for (const { path, ref } of configuredRefs(config)) {
    const key = `${path} ${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const entry = lookupModelLifecycle(ref, now);
    if (!entry) continue;

    // Keep the user's own route: claude-cli/... is replaced by claude-cli/...
    const replacement = entry.replacement ? `${ref.slice(0, ref.indexOf("/"))}/${entry.replacement}` : null;
    results.push({
      category: "Model Lifecycle",
      // Path only: `monitor run` uploads `check`, and promises no config values.
      check: path,
      status: entry.status === "retired" ? "fail" : "warn",
      message: describe(ref, path, entry, replacement),
      fix: replacement
        ? `Replace it with "${replacement}" (${entry.source})`
        : `Replace it with a model ${VENDOR_NAMES[entry.provider]} lists as active (${entry.source})`,
    });
  }
  return results;
}
