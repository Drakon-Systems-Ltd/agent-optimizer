import type { AuditResult, OpenClawConfig } from "../../types.js";
import { configuredAgents } from "./legacy-config-keys.js";
import { lookupModelLifecycle, type ModelLifecycleEntry, type ModelVendor } from "../../utils/model-lifecycle.js";

const VENDOR_NAMES: Record<ModelVendor, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
};

// Model choices under agents.defaults. Left out on purpose: `models` (an
// allow-list, not a choice) and the image, music, video and voice generation models.
const DEFAULTS_MODEL_KEYS = [
  "model",
  "imageModel",
  "pdfModel",
  "utilityModel",
  "heartbeat.model",
  "subagents.model",
  "compaction.model",
];

interface ConfiguredRef {
  ref: string;
  path: string; // where it sits; may contain an agent id
  check: string; // the same path without the agent id
}

function field(value: unknown, dotPath: string): unknown {
  return dotPath
    .split(".")
    .reduce<unknown>((v, key) => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined), value);
}

/** Every model ref in the places this auditor covers. Tolerates malformed values. */
function configuredRefs(config: OpenClawConfig): ConfiguredRef[] {
  const found: ConfiguredRef[] = [];
  const add = (path: string, check: string, ref: unknown) => {
    if (typeof ref === "string") found.push({ path, check, ref });
  };
  // A choice is a plain ref, or an object with primary and fallbacks.
  const addChoice = (path: string, check: string, value: unknown) => {
    add(path, check, value);
    add(`${path}.primary`, `${check}.primary`, field(value, "primary"));
    const fallbacks = field(value, "fallbacks");
    if (Array.isArray(fallbacks)) for (const f of fallbacks) add(`${path}.fallbacks`, `${check}.fallbacks`, f);
  };

  for (const key of DEFAULTS_MODEL_KEYS) {
    const path = `agents.defaults.${key}`;
    addChoice(path, path, field(config, path));
  }
  for (const { path, genericPath, agent } of configuredAgents(config)) {
    addChoice(`${path}.model`, `${genericPath}.model`, field(agent, "model"));
  }

  const imageModels = field(config, "tools.media.image.models");
  if (Array.isArray(imageModels)) {
    for (const entry of imageModels) {
      if (typeof entry?.model !== "string") continue;
      // With a provider set, `model` is that provider's id even if it contains a
      // "/" (openrouter + "openai/gpt-4o" is an OpenRouter model).
      const provider = typeof entry.provider === "string" ? entry.provider : "";
      const path = "tools.media.image.models";
      add(path, path, provider ? `${provider}/${entry.model}` : entry.model);
    }
  }
  return found;
}

function describe(ref: string, path: string, entry: ModelLifecycleEntry, replacement: string): string {
  const vendor = VENDOR_NAMES[entry.provider];
  const subject = `${ref} (${path})`;
  switch (entry.status) {
    case "retired":
      return `${subject} was retired by ${vendor} on ${entry.date} — requests to it fail`;
    case "ending":
      return `${subject} is being retired by ${vendor} on ${entry.date} — requests will fail after that`;
    case "replaced":
      return `${subject} was replaced by ${vendor}: ${entry.date ? `since ${entry.date} ` : ""}requests are answered by ${replacement}`;
  }
}

/**
 * Flags configured models their own vendor has retired, dated for retirement or
 * replaced. Covers the model choices in agents.defaults (DEFAULTS_MODEL_KEYS),
 * each agent's own model and tools.media.image.models. Never auto-fixable: changing someone's model is their choice.
 */
export function auditModelLifecycle(config: OpenClawConfig, now: Date = new Date()): AuditResult[] {
  const results: AuditResult[] = [];
  const seen = new Set<string>();

  for (const { path, check, ref } of configuredRefs(config)) {
    const key = `${path} ${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const entry = lookupModelLifecycle(ref, now);
    if (!entry) continue;

    // Keep the user's own route: claude-cli/... is replaced by claude-cli/...
    const replacement = `${ref.slice(0, ref.indexOf("/"))}/${entry.replacement}`;
    results.push({
      category: "Model Lifecycle",
      // Path only, no agent id: `monitor run` uploads `check`, and promises no config values.
      check,
      status: entry.status === "retired" ? "fail" : "warn",
      message: describe(ref, path, entry, replacement),
      fix: `Replace it with "${replacement}" (${entry.source})`,
    });
  }
  return results;
}
