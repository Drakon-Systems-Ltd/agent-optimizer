import type { AuditResult, OpenClawConfig } from "../../types.js";
import { configuredAgents } from "./legacy-config-keys.js";
import {
  lookupModelLifecycle,
  splitModelRef,
  type ModelLifecycleEntry,
  type ModelVendor,
} from "../../utils/model-lifecycle.js";

const VENDOR_NAMES: Record<ModelVendor, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
};

const API_HOSTS: Record<ModelVendor, string> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  google: "generativelanguage.googleapis.com",
};

// Model choices under agents.defaults. Left out on purpose: `models` (an
// allow-list, not a choice), the image, music, video and voice generation models,
// and two retired keys OpenClaw no longer takes a model from: the heartbeat block,
// which the Legacy Config auditor reports, and compaction.model.
const DEFAULTS_MODEL_KEYS = [
  "model",
  "imageModel",
  "pdfModel",
  "utilityModel",
  "subagents.model",
];

// Model choices of a single agent.
const AGENT_MODEL_KEYS = ["model", "utilityModel", "subagents.model"];

// OpenClaw reads the first; doctor moves matching entries of the second into it. The
// old audio and video lists are not read.
const MEDIA_MODEL_LISTS = ["tools.media.models", "tools.media.image.models"];

interface ConfiguredRef {
  ref: string;
  path: string; // where it sits; may contain an agent id
  check: string; // the same path without the agent id
  baseUrls?: unknown[]; // addresses a media entry's requests may go to
}

function field(value: unknown, dotPath: string): unknown {
  return dotPath
    .split(".")
    .reduce<unknown>((v, key) => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined), value);
}

/** Every model ref in the places this auditor covers. Tolerates malformed values. */
function configuredRefs(config: OpenClawConfig): ConfiguredRef[] {
  const found: ConfiguredRef[] = [];
  const add = (path: string, check: string, ref: unknown, baseUrls?: unknown[]) => {
    if (typeof ref === "string") found.push({ path, check, ref: ref.trim(), baseUrls });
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
    for (const key of AGENT_MODEL_KEYS) addChoice(`${path}.${key}`, `${genericPath}.${key}`, field(agent, key));
  }

  // Used by a media entry without its own baseUrl.
  const kindBaseUrls = ["image", "audio", "video"].map((kind) => field(config, `tools.media.${kind}.baseUrl`));
  for (const path of MEDIA_MODEL_LISTS) {
    const entries = field(config, path);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry?.model !== "string") continue;
      // A CLI entry runs a local command; its model is not sent to a provider.
      if ((entry.type ?? (entry.command ? "cli" : "provider")) === "cli") continue;
      // OpenClaw sends nothing for an entry without a provider.
      if (typeof entry.provider !== "string" || !entry.provider.trim()) continue;
      // `model` is that provider's id even if it contains a "/" (openrouter +
      // "openai/gpt-4o" is an OpenRouter model).
      add(path, path, `${entry.provider}/${entry.model}`, entry.baseUrl === undefined ? kindBaseUrls : [entry.baseUrl]);
    }
  }
  return found;
}

/** True for a baseUrl that is set and isn't on the vendor's own API host. */
function isOtherAddress(baseUrl: unknown, vendor: ModelVendor): boolean {
  if (baseUrl === undefined) return false;
  if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) return true;
  const host = new URL(baseUrl).hostname;
  return host !== API_HOSTS[vendor] && !host.endsWith(`.${API_HOSTS[vendor]}`);
}

/** Provider id for the address lookup. OpenClaw reads a media entry's `gemini` as `google`. */
function addressId(provider: string): string {
  const id = provider.trim().toLowerCase();
  return id === "gemini" ? "google" : id;
}

/**
 * True when models.providers sends this provider's requests, or those of any of
 * its models, somewhere other than the vendor's own API host. Such an address
 * keeps its own catalogue. Only openclaw.json is seen, not an agent's models.json.
 */
function hasOtherAddress(config: OpenClawConfig, provider: string, vendor: ModelVendor): boolean {
  return Object.entries(field(config, "models.providers") ?? {}).some(([id, entry]) => {
    if (addressId(id) !== addressId(provider)) return false;
    const models = field(entry, "models");
    return [entry, ...(Array.isArray(models) ? models : [])].some((v) => isOtherAddress(field(v, "baseUrl"), vendor));
  });
}

function describe(ref: string, path: string, entry: ModelLifecycleEntry, replacement: string): string {
  const vendor = VENDOR_NAMES[entry.provider];
  const subject = `${ref} (${path})`;
  switch (entry.status) {
    case "retired":
      return `${subject} was retired by ${vendor} on ${entry.date} — API requests to it fail`;
    case "ending":
      return `${subject} is being retired by ${vendor} on ${entry.date} — API requests will fail after that`;
    case "replaced":
      return `${subject} was replaced by ${vendor}: ${entry.date ? `since ${entry.date} ` : ""}API requests are answered by ${replacement}`;
  }
}

/**
 * Flags configured models their own vendor has retired, dated for retirement or
 * replaced, by the vendor's API dates. Covers DEFAULTS_MODEL_KEYS in
 * agents.defaults, AGENT_MODEL_KEYS of each agent and MEDIA_MODEL_LISTS. Other
 * places a model can be set, such as hooks, channel overrides, the exec reviewer
 * and decisionModel, are not read.
 * Never auto-fixable: changing someone's model is their choice.
 */
export function auditModelLifecycle(config: OpenClawConfig, now: Date = new Date()): AuditResult[] {
  const results: AuditResult[] = [];
  const seen = new Set<string>();

  for (const { path, check, ref, baseUrls } of configuredRefs(config)) {
    const key = `${path} ${ref}`;
    if (seen.has(key)) continue;

    const entry = lookupModelLifecycle(ref, now);
    if (!entry) continue;
    const { provider, profile } = splitModelRef(ref);
    if (hasOtherAddress(config, provider, entry.provider)) continue;
    if (baseUrls?.some((baseUrl) => isOtherAddress(baseUrl, entry.provider))) continue;
    seen.add(key); // only now: the same model may also be listed with another address

    // Keep the user's own provider and profile: claude-cli/... is replaced by claude-cli/...
    const replacement = `${provider}/${entry.replacement}${profile ? `@${profile}` : ""}`;
    results.push({
      category: "Model Lifecycle",
      // Path only, no agent id: `monitor run` uploads `check`, and promises no config values.
      // The price: several findings in one place share a check, so their ids get -2, -3 by order.
      check,
      status: entry.status === "retired" ? "fail" : "warn",
      message: describe(ref, path, entry, replacement),
      fix: `Replace it with "${replacement}" (${entry.source})`,
    });
  }
  return results;
}
