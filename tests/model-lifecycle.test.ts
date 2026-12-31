import { describe, it, expect } from "vitest";
import { MODEL_LIFECYCLE, lookupModelLifecycle } from "../src/utils/model-lifecycle.js";
import { auditModelLifecycle } from "../src/auditors/openclaw/model-lifecycle.js";
import { PURE_CONFIG_AUDITORS } from "../src/auditors/openclaw/pure-auditors.js";
import { getModelCost } from "../src/utils/model-costs.js";
import type { OpenClawConfig } from "../src/types.js";

const NOW = new Date("2026-12-31T12:00:00Z");
const withPrimary = (primary: string): OpenClawConfig => ({ agents: { defaults: { model: { primary } } } });

/** The single finding for a config; fails by assertion when there is none or several. */
function only(config: OpenClawConfig, now = NOW) {
  const results = auditModelLifecycle(config, now);
  expect(results).toHaveLength(1);
  return results[0];
}

describe("MODEL_LIFECYCLE table", () => {
  it("lists each model once, with a real date and a source", () => {
    const keys = MODEL_LIFECYCLE.map((e) => `${e.provider}/${e.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of MODEL_LIFECYCLE) {
      if (e.status !== "replaced") expect(e.date, e.id).toBeDefined();
      if (e.date) expect(new Date(`${e.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(e.date);
      expect(e.source).toMatch(/^https:\/\//);
    }
  });

  it("never offers a listed model as a replacement", () => {
    const listed = new Set(MODEL_LIFECYCLE.map((e) => e.id));
    expect(MODEL_LIFECYCLE.filter((e) => listed.has(e.replacement))).toEqual([]);
  });

  it("keeps old ids in the cost table", () => {
    for (const ref of ["openai/gpt-4o", "openai/gpt-4o-mini", "google-ai/gemini-2.5-flash", "anthropic/claude-sonnet-4-5", "anthropic/claude-opus-4-5"]) {
      expect(getModelCost(ref), ref).not.toBeNull();
      expect(lookupModelLifecycle(ref, NOW), ref).not.toBeNull();
    }
  });
});

describe("lookupModelLifecycle", () => {
  it.each([
    ["openai/gpt-4.1-mini", "ending", "2027-01-14", "gpt-6-luna"],
    ["openai/gpt-5.1", "ending", "2027-04-01", "gpt-6.2-sol"],
    ["openai/gpt-5.4-nano", "ending", "2027-04-01", "gpt-6-luna"],
    ["openai/gpt-5.1-2025-11-13", "ending", "2027-04-01", "gpt-6.2-sol"],
    ["openai/gpt-5", "retired", "2026-12-11", "gpt-6.2-sol"],
    ["openai/gpt-5-mini-2025-08-07", "retired", "2026-12-11", "gpt-6.1-terra"],
    ["openai/gpt-4.1-nano", "retired", "2026-10-23", "gpt-5.6-luna"],
    ["openai/gpt-4", "retired", "2026-10-23", "gpt-5.6-sol"],
    ["openai/o4-mini", "retired", "2026-10-23", "gpt-5.6-terra"],
    ["openai/gpt-3.5-turbo-1106", "retired", "2026-09-28", "gpt-5.6-terra"],
    ["anthropic/claude-opus-4-5", "ending", "2027-01-22", "claude-opus-5-6"],
    ["anthropic/claude-opus-4-1-20250805", "retired", "2026-08-05", "claude-opus-4-8"],
    ["anthropic/claude-sonnet-4-5", "retired", "2026-11-30", "claude-sonnet-5-6"],
    ["claude-cli/claude-3-haiku-20240307", "retired", "2026-04-20", "claude-haiku-5-5"],
    ["google/gemini-2.0-flash", "retired", "2026-06-01", "gemini-3.6-flash"],
    ["google-ai/gemini-2.5-flash", "replaced", "2026-12-01", "gemini-3.5-flash-lite"],
    ["google/gemini-2.0-flash-lite", "retired", "2026-06-01", "gemini-3.5-flash-lite"],
    ["google/gemini-3.1-flash-lite", "ending", "2027-05-07", "gemini-3.5-flash-lite"],
    ["google/gemini-3-pro-preview", "retired", "2026-03-09", "gemini-3.1-pro-preview"],
    ["google/gemini-2.5-pro", "replaced", "2026-12-01", "gemini-3.8-flash"],
    ["google/gemini-3.7-flash", "replaced", undefined, "gemini-3.8-flash"],
    ["google/gemini-3.5-flash", "replaced", undefined, "gemini-3.6-flash"],
    ["gemini/gemini-2.5-flash", "replaced", "2026-12-01", "gemini-3.5-flash-lite"],
  ])("%s is %s", (ref, status, date, replacement) => {
    const entry = lookupModelLifecycle(ref, NOW);
    expect([entry?.status, entry?.date, entry?.replacement]).toEqual([status, date, replacement]);
  });

  it.each([
    // Active models, and ids that merely share a prefix with a listed one.
    "anthropic/claude-sonnet-5-6",
    "anthropic/claude-sonnet-5",
    "anthropic/claude-sonnet-4-6",
    "anthropic/claude-haiku-5-5",
    "anthropic/claude-haiku-4-5-20251001",
    "anthropic/claude-opus-5-6",
    "anthropic/claude-opus-5-5",
    "anthropic/claude-opus-5",
    "anthropic/claude-opus-4-8",
    "anthropic/claude-opus-4-7",
    "anthropic/claude-opus-4-6",
    "anthropic/claude-fable-5",
    "anthropic/claude-fable-5-2",
    "openai/gpt-6-luna",
    "openai/gpt-5.4",
    "openai/gpt-4.1-mini-custom",
    "openai/gpt-4-custom",
    "google/gemini-2.5-flash-lite",
    "google/gemini-3.8-flash",
    "google/gemini-3.6-flash",
    "google/gemini-3.5-flash-lite",
    "google/gemini-3.1-pro-preview",
    // Other routes to the same models.
    "openrouter/openai/gpt-4o",
    "openrouter/gpt-4o",
    "github-copilot/gpt-4o",
    "openai-codex/gpt-5.1",
    "codex/gpt-5.3-codex",
    "ollama/gpt-4o",
    // A listed id under the wrong vendor, and malformed refs.
    "anthropic/gpt-4o",
    "openai/openai/gpt-4o",
    "gpt-4o",
    "/gpt-4o",
    "openai/",
    "",
    "constructor/gpt-4o",
  ])("is silent for %s", (ref) => {
    expect(lookupModelLifecycle(ref, NOW)).toBeNull();
  });

  it("turns a dated model into a retired one the day after its date", () => {
    const at = (iso: string) => lookupModelLifecycle("openai/gpt-4o", new Date(iso))?.status;
    expect(at("2027-01-14T23:59:59Z")).toBe("ending");
    expect(at("2027-01-15T00:00:00Z")).toBe("retired");
  });

  it("keeps a replaced model replaced, whatever the date", () => {
    expect(lookupModelLifecycle("google/gemini-2.5-flash", new Date("2030-01-01T00:00:00Z"))?.status).toBe("replaced");
  });
});

describe("auditModelLifecycle", () => {
  it("fails a retired model and suggests the replacement on the same route", () => {
    const r = only(withPrimary("claude-cli/claude-sonnet-4-5"));
    expect(r.status).toBe("fail");
    expect(r.check).toBe("agents.defaults.model.primary"); // uploaded by monitor: no config values
    expect(r.message).toContain("claude-cli/claude-sonnet-4-5 (agents.defaults.model.primary)");
    expect(r.message).toContain("was retired by Anthropic on 2026-11-30");
    expect(r.fix).toContain('"claude-cli/claude-sonnet-5-6"');
    expect(r.fix).toContain("https://platform.claude.com/");
  });

  it("gives no date for a replaced model the vendor did not date", () => {
    const r = only(withPrimary("google/gemini-3.7-flash"));
    expect(r.status).toBe("warn");
    expect(r.message).toContain("was replaced by Google: requests are answered by google/gemini-3.8-flash");
    expect(r.message).not.toMatch(/since|undefined/);
  });

  it("warns before the date and fails after it", () => {
    const config = withPrimary("openai/gpt-4.1-mini");
    const before = only(config);
    const after = only(config, new Date("2027-01-15T00:00:00Z"));
    expect(before.status).toBe("warn");
    expect(before.message).toContain("is being retired by OpenAI on 2027-01-14");
    expect(after.status).toBe("fail");
    expect(after.check).toBe(before.check); // finding ids stay stable across the date
  });

  it("says replaced, not shut down, for a model that still answers", () => {
    const r = only(withPrimary("google-ai/gemini-2.5-flash"));
    expect(r.status).toBe("warn");
    expect(r.message).toContain("replaced");
    expect(r.message).toContain("google-ai/gemini-3.5-flash-lite");
    expect(r.message).not.toMatch(/shut down|retired|fail/);
  });

  it("reads every configured place, once per distinct model per place", () => {
    const config: OpenClawConfig = {
      agents: {
        defaults: {
          model: { primary: "openai/gpt-4o", fallbacks: ["openai/gpt-4o", "openai/gpt-4o", "openai/gpt-5"] },
          imageModel: { primary: "openai/gpt-4.1", fallbacks: ["google/gemini-2.0-flash"] },
        },
      },
      tools: {
        media: {
          image: {
            models: [
              { provider: "openai", model: "gpt-4o-mini" },
              { model: "openai/gpt-4o-mini" },
              { provider: "openrouter", model: "openai/gpt-4o" },
            ],
          },
        },
      },
    };
    expect(auditModelLifecycle(config, NOW).map((r) => r.message.split(")")[0])).toEqual([
      "openai/gpt-4o (agents.defaults.model.primary",
      "openai/gpt-4o (agents.defaults.model.fallbacks",
      "openai/gpt-5 (agents.defaults.model.fallbacks",
      "openai/gpt-4.1 (agents.defaults.imageModel.primary",
      "google/gemini-2.0-flash (agents.defaults.imageModel.fallbacks",
      "openai/gpt-4o-mini (tools.media.image.models",
    ]);
  });

  it.each([
    "model",
    "imageModel",
    "pdfModel",
    "utilityModel",
    "heartbeat.model",
    "subagents.model",
    "compaction.model",
  ])("reads agents.defaults.%s as a string and as primary plus fallbacks", (key) => {
    const at = (value: unknown) => {
      const [outer, inner] = key.split(".");
      return { agents: { defaults: { [outer]: inner ? { [inner]: value } : value } } } as OpenClawConfig;
    };
    expect(only(at("openai/gpt-4o-mini")).check).toBe(`agents.defaults.${key}`);
    const both = auditModelLifecycle(at({ primary: "openai/gpt-4o", fallbacks: ["openai/gpt-5"] }), NOW);
    expect(both.map((r) => [r.status, r.check])).toEqual([
      ["warn", `agents.defaults.${key}.primary`],
      ["fail", `agents.defaults.${key}.fallbacks`],
    ]);
  });

  it("reads each keyed agent's model, naming the agent only in the message", () => {
    const config = {
      agents: {
        entries: {
          writer: { model: "openai/gpt-5" },
          "ops.eu": { model: { primary: "openai/gpt-5", fallbacks: ["google/gemini-2.5-pro"] } },
        },
        list: [{ model: "openai/o3" }], // ignored: entries win
      },
    } as unknown as OpenClawConfig;
    const results = auditModelLifecycle(config, NOW);
    expect(results.map((r) => [r.check, r.message.split(")")[0]])).toEqual([
      ["agents.entries.*.model", "openai/gpt-5 (agents.entries.writer.model"],
      ["agents.entries.*.model.primary", "openai/gpt-5 (agents.entries.ops.eu.model.primary"],
      ["agents.entries.*.model.fallbacks", "google/gemini-2.5-pro (agents.entries.ops.eu.model.fallbacks"],
    ]);
  });

  it("reads agents.list when there are no keyed agents", () => {
    const config = {
      agents: { list: [{ id: "main" }, { id: "b", model: "openai/gpt-5" }] },
    } as unknown as OpenClawConfig;
    expect(only(config).check).toBe("agents.list[1].model");
  });

  it("ignores the model allow-list and the media generation models", () => {
    const config = {
      agents: {
        defaults: {
          models: { "openai/gpt-5": {} },
          imageGenerationModel: "openai/gpt-5",
          musicGenerationModel: "openai/gpt-5",
          videoGenerationModel: "openai/gpt-5",
          voiceModel: "openai/gpt-5",
        },
      },
    } as unknown as OpenClawConfig;
    expect(auditModelLifecycle(config, NOW)).toEqual([]);
  });

  it("is never auto-fixable", () => {
    const r = only(withPrimary("openai/gpt-4o"));
    expect(r.autoFixable).toBeUndefined();
    expect(r.apply).toBeUndefined();
  });

  it("does not throw on malformed config values", () => {
    const configs = [
      {},
      { agents: { entries: { a: null, b: 3, c: { model: 4 } }, defaults: { heartbeat: "x", subagents: null } } },
      { agents: { list: [null, "x", { model: [] }] } },
      { agents: { defaults: { model: null, imageModel: 5 } } },
      { agents: { defaults: { model: { primary: 5, fallbacks: {} }, imageModel: { fallbacks: [null, 7] } } } },
      { tools: { media: { image: { models: [null, 3, { model: 4 }, { provider: 1, model: "x" }] } } } },
      { tools: { media: { image: { models: {} } } } },
    ] as unknown as OpenClawConfig[];
    for (const config of configs) expect(auditModelLifecycle(config, NOW)).toEqual([]);
  });

  it("stays out of post-apply verification, so a retired model cannot roll back a good fix", () => {
    expect(PURE_CONFIG_AUDITORS).not.toContain(auditModelLifecycle);
  });
});
