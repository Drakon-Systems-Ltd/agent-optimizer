import { describe, it, expect } from "vitest";
import { auditLegacyConfigKeys, isToolPolicyPath } from "../src/auditors/openclaw/legacy-config-keys.js";
import type { OpenClawConfig } from "../src/types.js";

describe("auditLegacyConfigKeys", () => {
  it("empty for a clean modern config", () => {
    const config: OpenClawConfig = {
      agents: { defaults: { model: { primary: "anthropic/claude-opus-4-8" } } },
      gateway: { port: 18789 },
    };
    expect(auditLegacyConfigKeys(config)).toHaveLength(0);
  });

  it("flags legacy top-level memorySearch and heartbeat", () => {
    const config = {
      memorySearch: { enabled: true },
      heartbeat: { every: "1h" },
    } as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.some((r) => r.check === "Top-level memorySearch" && r.status === "warn")).toBe(true);
    expect(results.some((r) => r.check === "Top-level heartbeat" && r.status === "warn")).toBe(true);
  });

  it("flags removed agents.defaults keys with migration notes", () => {
    const config = {
      agents: { defaults: { llm: { primary: "x" }, agentRuntime: "pi" } },
    } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.some((r) => r.check === "agents.defaults.llm")).toBe(true);
    expect(results.some((r) => r.check === "agents.defaults.agentRuntime")).toBe(true);
  });

  it("flags session.maintenance.pruneDays rename", () => {
    const config = {
      session: { maintenance: { pruneDays: 30 } },
    } as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    const finding = results.find((r) => r.check === "session.maintenance.pruneDays");
    expect(finding?.status).toBe("warn");
    expect(finding?.message).toContain("pruneAfter");
  });

  it("flags legacy web-search provider blocks", () => {
    const config = {
      tools: { web: { search: { brave: { apiKey: "x" }, tavily: { apiKey: "y" }, enabled: true } } },
    } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    const finding = results.find((r) => r.check === "Web search provider blocks");
    expect(finding?.status).toBe("warn");
    expect(finding?.message).toContain("brave");
    expect(finding?.message).toContain("tavily");
  });

  it("flags gateway.webchat and session.threadBindings", () => {
    const config = {
      gateway: { webchat: {} },
      session: { threadBindings: {} },
    } as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.some((r) => r.check === "gateway.webchat")).toBe(true);
    expect(results.some((r) => r.check === "session.threadBindings")).toBe(true);
  });

  it("points top-level memorySearch at memory.search (2026.9.4 target)", () => {
    const results = auditLegacyConfigKeys({ memorySearch: { enabled: true } } as OpenClawConfig);
    const r = results.find((x) => x.check === "Top-level memorySearch");
    expect(r?.message).toContain("memory.search");
  });

  it("does not flag a modern config that uses the current key locations", () => {
    const config = {
      agents: { defaults: { model: { primary: "anthropic/claude-opus-4-8" }, typingMode: "instant" } },
      gateway: { port: 18789, bind: "loopback", controlUi: {} },
      channels: { telegram: { groups: { "*": { requireMention: true } } } },
      messages: { queue: { mode: "steer", byChannel: { telegram: "followup" } }, groupChat: { historyLimit: 50 } },
      plugins: { entries: { brave: { config: { webSearch: { apiKey: "x" } } }, xai: { config: { webSearch: { apiKey: "y" } } } } },
      tools: { web: { search: { enabled: true }, x_search: { model: "grok-4.3" } } },
      tts: { auto: "always" },
      diagnostics: { otel: { protocol: "http/protobuf" } },
      session: { resetByType: { direct: "daily" }, threadBindings: undefined },
      bindings: [{ match: { peer: { kind: "direct" } } }],
    } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(config)).toHaveLength(0);
  });

  // ── 2026.9.4 doctor migrations ──────────────────────────────────────────

  it("flags channels.telegram.requireMention with the groups.\"*\" target", () => {
    const config = { channels: { telegram: { requireMention: true } } } as unknown as OpenClawConfig;
    const r = auditLegacyConfigKeys(config).find((x) => x.check === "channels.telegram.requireMention");
    expect(r?.status).toBe("warn");
    expect(r?.message).toContain('channels.telegram.groups."*".requireMention');
  });

  it("flags routing.groupChat.requireMention / historyLimit / mentionPatterns and routing.allowFrom", () => {
    const config = {
      routing: { allowFrom: ["+44"], groupChat: { requireMention: false, historyLimit: 20, mentionPatterns: ["@bot"] } },
    } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    const checks = results.map((r) => r.check);
    expect(checks).toContain("routing.groupChat.requireMention");
    expect(checks).toContain("routing.groupChat.historyLimit");
    expect(checks).toContain("routing.groupChat.mentionPatterns");
    expect(checks).toContain("routing.allowFrom");
    expect(results.find((r) => r.check === "routing.groupChat.historyLimit")?.message).toContain("messages.groupChat.historyLimit");
    expect(results.find((r) => r.check === "routing.allowFrom")?.message).toContain("channels.whatsapp.allowFrom");
  });

  it("flags tools.web.search.apiKey with the plugins.entries.<provider>.config.webSearch.apiKey target", () => {
    const config = { tools: { web: { search: { apiKey: "brave-key" } } } } as unknown as OpenClawConfig;
    const r = auditLegacyConfigKeys(config).find((x) => x.check === "tools.web.search.apiKey");
    expect(r?.status).toBe("warn");
    expect(r?.message).toContain("plugins.entries.<provider>.config.webSearch.apiKey");
    expect(r?.message).toContain("plugins.entries.brave.config.webSearch.apiKey");
  });

  it("flags tools.web.fetch.firecrawl with the plugins.entries.firecrawl.config.webFetch target", () => {
    const config = { tools: { web: { fetch: { firecrawl: { apiKey: "fc" } } } } } as unknown as OpenClawConfig;
    const r = auditLegacyConfigKeys(config).find((x) => x.check === "tools.web.fetch.firecrawl");
    expect(r?.status).toBe("warn");
    expect(r?.message).toContain("plugins.entries.firecrawl.config.webFetch");
  });

  it("flags tools.web.x_search.apiKey with the plugins.entries.xai.config.webSearch.apiKey target", () => {
    const config = { tools: { web: { x_search: { apiKey: "xai" } } } } as unknown as OpenClawConfig;
    const r = auditLegacyConfigKeys(config).find((x) => x.check === "tools.web.x_search.apiKey");
    expect(r?.status).toBe("warn");
    expect(r?.message).toContain("plugins.entries.xai.config.webSearch.apiKey");
  });

  it("flags a retired tools.web.x_search.model but not a current one", () => {
    const retired = { tools: { web: { x_search: { model: "grok-3" } } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(retired).some((r) => r.check === "tools.web.x_search.model")).toBe(true);
    const current = { tools: { web: { x_search: { model: "grok-4.3" } } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(current).some((r) => r.check === "tools.web.x_search.model")).toBe(false);
  });

  it("names the owning plugin for legacy web-search provider blocks", () => {
    const config = { tools: { web: { search: { grok: { apiKey: "x" }, gemini: { apiKey: "y" } } } } } as unknown as OpenClawConfig;
    const r = auditLegacyConfigKeys(config).find((x) => x.check === "Web search provider blocks");
    expect(r?.message).toContain("plugins.entries.xai.config.webSearch");
    expect(r?.message).toContain("plugins.entries.google.config.webSearch");
  });

  it.each(["queue", "steer-backlog", "steer+backlog"])(
    "flags retired messages.queue.mode %s",
    (mode) => {
      const config = { messages: { queue: { mode } } } as unknown as OpenClawConfig;
      const r = auditLegacyConfigKeys(config).find((x) => x.check === "messages.queue.mode");
      expect(r?.status).toBe("warn");
      expect(r?.message).toContain("steer, followup, collect, or interrupt");
    }
  );

  it.each(["steer", "followup", "collect", "interrupt"])(
    "does not flag current messages.queue.mode %s",
    (mode) => {
      const config = { messages: { queue: { mode } } } as unknown as OpenClawConfig;
      expect(auditLegacyConfigKeys(config).some((r) => r.check === "messages.queue.mode")).toBe(false);
    }
  );

  it("flags a retired mode inside messages.queue.byChannel", () => {
    const config = { messages: { queue: { byChannel: { discord: "steer", slack: "queue" } } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(config).some((r) => r.check === "messages.queue.byChannel")).toBe(true);
    const clean = { messages: { queue: { byChannel: { discord: "steer", slack: "collect" } } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(clean).some((r) => r.check === "messages.queue.byChannel")).toBe(false);
  });

  it("flags the remaining 2026.9.4 retired/renamed paths", () => {
    const config = {
      channels: { webchat: {}, feishu: { accounts: { main: { botName: "Bot" } } } },
      messages: { tts: { auto: "always" } },
      tts: { enabled: true },
      session: {
        threadBindings: { ttlHours: 4, spawnSubagentSessions: true, spawnAcpSessions: false },
        typingMode: "instant",
        maintenance: { rotateBytes: 1000 },
        parentForkMaxTokens: 1000,
        resetByType: { dm: "daily" },
      },
      cron: { webhook: "https://x", runLog: { keep: 10 } },
      agents: {
        list: [{ id: "main" }],
        defaults: {
          sandbox: { perSession: true },
          model: { primary: "x", timeoutMs: 1000 },
          silentReply: { direct: true },
          memorySearch: { enabled: true },
          systemPromptOverride: "hi",
        },
      },
      gateway: {
        bind: "0.0.0.0",
        tailscale: { resetOnExit: true, serviceName: "svc" },
        controlUi: { dangerouslyDisableDeviceAuth: true, toolTitles: true },
      },
      skills: { workshop: { autonomous: { enabled: true }, allowSymlinkTargetWrites: true } },
      plugins: { entries: { "codex-supervisor": {}, "openai-codex": {} } },
      diagnostics: { otel: { protocol: "grpc" } },
      bindings: [{ match: { peer: { kind: "direct" } } }, { match: { peer: { kind: "dm" } } }],
      crestodian: { enabled: true },
    } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    for (const expected of [
      "channels.webchat",
      "channels.feishu.accounts.main.botName",
      "messages.tts",
      "tts.enabled",
      "session.threadBindings.ttlHours",
      "session.threadBindings.spawnSubagentSessions",
      "session.threadBindings.spawnAcpSessions",
      "session.typingMode",
      "session.maintenance.rotateBytes",
      "session.parentForkMaxTokens",
      "session.resetByType.dm",
      "cron.webhook",
      "cron.runLog",
      "agents.list",
      "agents.defaults.sandbox.perSession",
      "agents.defaults.model.timeoutMs",
      "agents.defaults.silentReply.direct",
      "agents.defaults.memorySearch",
      "agents.defaults.systemPromptOverride",
      "gateway.bind",
      "gateway.tailscale.resetOnExit",
      "gateway.tailscale.serviceName",
      "gateway.controlUi.dangerouslyDisableDeviceAuth",
      "gateway.controlUi.toolTitles",
      "skills.workshop.autonomous.enabled",
      "skills.workshop.allowSymlinkTargetWrites",
      "plugins.entries.codex-supervisor",
      "plugins.entries.openai-codex",
      "diagnostics.otel.protocol",
      "bindings[].match.peer.kind",
      "Top-level crestodian",
    ]) {
      expect(checks, expected).toContain(expected);
    }
  });

  it("does not flag gateway.bind modes or a non-grpc otel protocol", () => {
    for (const bind of ["lan", "loopback", "custom", "tailnet", "auto"]) {
      const config = { gateway: { bind } } as unknown as OpenClawConfig;
      expect(auditLegacyConfigKeys(config).some((r) => r.check === "gateway.bind"), bind).toBe(false);
    }
    const otel = { diagnostics: { otel: { protocol: "http/json" } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(otel).some((r) => r.check === "diagnostics.otel.protocol")).toBe(false);
  });

  it("every 2026.9.4 finding is a warn that points at openclaw doctor --fix", () => {
    const config = {
      channels: { telegram: { requireMention: true } },
      tools: { web: { search: { apiKey: "k" }, fetch: { firecrawl: { apiKey: "f" } }, x_search: { apiKey: "x" } } },
      messages: { queue: { mode: "queue" } },
    } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.length).toBeGreaterThanOrEqual(5);
    expect(results.every((r) => r.status === "warn" && r.category === "Legacy Config")).toBe(true);
    expect(results.every((r) => r.fix?.includes("openclaw doctor --fix"))).toBe(true);
  });

  // ── 2026.9.5–2026.9.8 doctor migrations ─────────────────────────────────

  it("flags global and per-agent Code Mode keys", () => {
    const config = { tools: { codeMode: { languages: ["javascript"], runtime: "quickjs-wasi" } },
      agents: { entries: { writer: { tools: { codeMode: { languages: ["javascript"], runtime: "quickjs-wasi" } } } } } } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    for (const check of ["tools.codeMode.languages", "tools.codeMode.runtime",
      "agents.entries.writer.tools.codeMode.languages", "agents.entries.writer.tools.codeMode.runtime"]) {
      expect(checks).toContain(check);
    }
    expect(auditLegacyConfigKeys({ tools: { codeMode: { executor: "quickjs" } } } as unknown as OpenClawConfig)).toHaveLength(0);
  });

  it("reports other Code Mode runtimes with the executor target", () => {
    const config = { tools: { codeMode: { runtime: "quickjs" } },
      agents: { entries: { w: { tools: { codeMode: { runtime: "other" } } } } } } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    for (const check of ["tools.codeMode.runtime", "agents.entries.w.tools.codeMode.runtime"]) {
      const matches = results.filter((r) => r.check === check);
      expect(matches).toHaveLength(1);
      expect(matches[0].message).toContain("codeMode.executor");
      expect(matches[0].fix).toContain("openclaw doctor --fix");
    }
  });

  it("reports null Code Mode languages at global and agent scopes", () => {
    const config = { tools: { codeMode: { languages: null } },
      agents: { entries: { w: { tools: { codeMode: { languages: null } } } } } } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    expect(checks.filter((check) => check === "tools.codeMode.languages")).toHaveLength(1);
    expect(checks.filter((check) => check === "agents.entries.w.tools.codeMode.languages")).toHaveLength(1);
  });

  it("flags retired Tool Search code mode and timeout", () => {
    const config = { tools: { toolSearch: { mode: "code", codeTimeoutMs: 1000 } } } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    expect(checks).toContain("tools.toolSearch.mode");
    expect(checks).toContain("tools.toolSearch.codeTimeoutMs");
    expect(auditLegacyConfigKeys({ tools: { toolSearch: { mode: "tools" } } } as unknown as OpenClawConfig)).toHaveLength(0);
  });

  it("flags the retired Copilot discovery switch", () => {
    const config = { plugins: { entries: { "github-copilot": { config: { discovery: { enabled: false } } } } } } as unknown as OpenClawConfig;
    const result = auditLegacyConfigKeys(config).find((r) => r.check === "plugins.entries.github-copilot.config.discovery.enabled");
    expect(result?.message).toContain("agents.defaults.modelPolicy.allow");
    const emptyBlock = { plugins: { entries: { "github-copilot": { config: { discovery: {} } } } } } as unknown as OpenClawConfig;
    expect(auditLegacyConfigKeys(emptyBlock).some((r) => r.check === "plugins.entries.github-copilot.config.discovery")).toBe(true);
  });

  describe("Copilot discovery.enabled own-key presence (#19)", () => {
    const ENABLED = "plugins.entries.github-copilot.config.discovery.enabled";
    const EMPTY = "plugins.entries.github-copilot.config.discovery";
    const checksFor = (discovery: unknown): string[] =>
      auditLegacyConfigKeys({ plugins: { entries: { "github-copilot": { config: { discovery } } } } } as unknown as OpenClawConfig)
        .map((r) => r.check);

    it.each([
      ["null", null],
      ["false", false],
      ["true", true],
      ["a malformed string", "yes"],
      ["a malformed object", { mode: "auto" }],
      ["a malformed array", []],
      ["a number", 0],
    ])("flags a present enabled key holding %s", (_label, enabled) => {
      const checks = checksFor({ enabled });
      expect(checks).toContain(ENABLED);
      // The block is not empty, so the empty-block rule stays silent.
      expect(checks).not.toContain(EMPTY);
    });

    it("keeps the empty-discovery rule and does not invent the enabled finding", () => {
      const checks = checksFor({});
      expect(checks).toContain(EMPTY);
      expect(checks).not.toContain(ENABLED);
    });

    it("leaves a non-empty discovery block without enabled alone", () => {
      expect(checksFor({ refreshIntervalMs: 60000 })).toEqual([]);
    });

    it("ignores an inherited enabled key and non-object discovery values", () => {
      expect(checksFor(Object.create({ enabled: null }))).not.toContain(ENABLED);
      expect(checksFor(null)).toEqual([]);
      expect(checksFor(["enabled"])).toEqual([]);
      expect(checksFor("enabled")).toEqual([]);
    });

    it("parses a JSON config with an explicit null switch", () => {
      const config = JSON.parse('{"plugins":{"entries":{"github-copilot":{"config":{"discovery":{"enabled":null}}}}}}') as OpenClawConfig;
      const results = auditLegacyConfigKeys(config).filter((r) => r.check === ENABLED);
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("warn");
    });
  });

  it("flags per-agent Code Mode keys on an agents.list roster", () => {
    const config = { agents: { list: [{ id: "a", tools: { codeMode: { languages: ["javascript"], runtime: "quickjs-wasi" } } }] } } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    expect(checks).toContain("agents.list[0].tools.codeMode.languages");
    expect(checks).toContain("agents.list[0].tools.codeMode.runtime");
  });

  it("flags removed direct and internal silent reply scopes on surfaces", () => {
    const config = { surfaces: { slack: { silentReply: { direct: true, internal: true, group: true } } } } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.map((r) => r.check).sort()).toEqual(["surfaces.slack.silentReply.direct", "surfaces.slack.silentReply.internal"]);
    expect(results.every((r) => r.message.includes("only channel groups may use NO_REPLY"))).toBe(true);
  });

  it("flags newly retired internal silent reply scopes", () => {
    const config = { agents: { defaults: { silentReply: { internal: true } } },
      surfaces: { telegram: { silentReply: { internal: false } } } } as unknown as OpenClawConfig;
    const checks = auditLegacyConfigKeys(config).map((r) => r.check);
    for (const check of ["agents.defaults.silentReply.internal", "surfaces.telegram.silentReply.internal"]) {
      expect(checks).toContain(check);
    }
  });

  it("flags doctor-repairable tool policy allow/alsoAllow conflicts", () => {
    const config = { tools: { allow: ["read"], alsoAllow: ["write"] } } as unknown as OpenClawConfig;
    const result = auditLegacyConfigKeys(config).find((r) => r.check === "tools.allow/alsoAllow");
    expect(result?.status).toBe("warn");
    expect(result?.message).toContain("review the permission policy");
    expect(auditLegacyConfigKeys({ tools: { allow: ["read"], alsoAllow: [] } } as unknown as OpenClawConfig)).toHaveLength(0);
  });

  it("skips sandbox policies while still scanning sibling tool policies", () => {
    const grants = { allow: ["read"], alsoAllow: ["exec"] };
    const config = { tools: { ...grants, sandbox: { tools: grants } },
      agents: { entries: { r: { tools: { sandbox: { tools: grants } } } } } } as unknown as OpenClawConfig;
    const conflicts = auditLegacyConfigKeys(config).map((r) => r.check).filter((check) => check.includes("allow/alsoAllow"));
    expect(conflicts).toEqual(["tools.allow/alsoAllow"]);
  });

  it("requires every grant-list entry to be a string", () => {
    for (const grants of [
      { allow: [1], alsoAllow: [{}] },
      { allow: ["read", 2], alsoAllow: ["exec"] },
      { allow: ["read"], alsoAllow: ["exec", 2] },
    ]) {
      const config = { tools: grants } as unknown as OpenClawConfig;
      expect(auditLegacyConfigKeys(config).some((r) => r.check.includes("allow/alsoAllow"))).toBe(false);
    }
  });

  it("recognizes byProvider as a policy only when tools precedes it", () => {
    expect(isToolPolicyPath(["gateway", "byProvider", "x"])).toBe(false);
    expect(isToolPolicyPath(["gateway", "byProvider", "x", "tools"])).toBe(true);
    expect(isToolPolicyPath(["tools", "byProvider", "x"])).toBe(true);
    const config = { gateway: { byProvider: { x: { allow: ["read"], alsoAllow: ["exec"],
      tools: { allow: ["read"], alsoAllow: ["exec"] } } } } } as unknown as OpenClawConfig;
    const conflicts = auditLegacyConfigKeys(config).map((r) => r.check).filter((check) => check.includes("allow/alsoAllow"));
    expect(conflicts).toEqual(["gateway.byProvider.x.tools.allow/alsoAllow"]);
  });

  it("every 2026.9.8 finding is a warn pointing at doctor --fix", () => {
    const config = { tools: { codeMode: { languages: [], runtime: "quickjs-wasi" },
      toolSearch: { mode: "code", codeTimeoutMs: 100 } },
      plugins: { entries: { "github-copilot": { config: { discovery: { enabled: true } } } } },
      agents: { defaults: { silentReply: { internal: true } },
        entries: { writer: { tools: { codeMode: { languages: [], runtime: "quickjs-wasi" } } } } },
      surfaces: { telegram: { silentReply: { internal: true } } } } as unknown as OpenClawConfig;
    const results = auditLegacyConfigKeys(config);
    expect(results.length).toBeGreaterThanOrEqual(9);
    expect(results.every((r) => r.status === "warn" && r.category === "Legacy Config")).toBe(true);
    expect(results.every((r) => r.fix?.includes("openclaw doctor --fix"))).toBe(true);
  });
  // ── 2026.9.9–2026.12.3 doctor migrations (evidenced from the 2026.12.2 dist) ──
  describe("2026.12 doctor migrations", () => {
    const cfg = (c: unknown) => c as OpenClawConfig;
    const find = (c: unknown, check: string) =>
      auditLegacyConfigKeys(cfg(c)).find((r) => r.check === check);

    it("flags retired agents.defaults.heartbeat (preserved as an automation)", () => {
      const r = find({ agents: { defaults: { heartbeat: { every: "1h" } } } }, "agents.defaults.heartbeat");
      expect(r?.status).toBe("warn");
      expect(r?.message).toContain("automation");
    });

    it("flags per-agent heartbeat under agents.entries and agents.list", () => {
      expect(find({ agents: { entries: { main: { heartbeat: { every: "30m" } } } } }, "agents.entries.main.heartbeat")).toBeDefined();
      expect(find({ agents: { list: [{ id: "main", heartbeat: { every: "30m" } }] } }, "agents.list[0].heartbeat")).toBeDefined();
      expect(find({ agents: { entries: { main: { model: "x" } } } }, "agents.entries.main.heartbeat")).toBeUndefined();
    });

    it("skips array holes in agents.list and keeps the indexes", () => {
      const config = { agents: { list: [, { heartbeat: {} }] } };
      expect(() => find(config, "")).not.toThrow();
      expect(find(config, "agents.list[1].heartbeat")).toBeDefined();
    });

    it("flags defaultModel (moved to agents.defaults.model)", () => {
      const r = find({ defaultModel: "anthropic/claude-opus-5-5" }, "defaultModel");
      expect(r?.message).toContain("agents.defaults.model");
    });

    it("flags retired models.pricing", () => {
      expect(find({ models: { pricing: { enabled: true } } }, "models.pricing")?.message).toContain("hosted catalog");
    });

    it("flags audio.transcription (moved to tools.media.models)", () => {
      expect(find({ audio: { transcription: { command: ["whisper"] } } }, "audio.transcription")?.message)
        .toContain("tools.media.models");
    });

    it("flags agents.defaults.cliBackends (adapters register through plugins)", () => {
      expect(find({ agents: { defaults: { cliBackends: { x: {} } } } }, "agents.defaults.cliBackends")?.message)
        .toContain("plugins");
    });

    it("flags gateway.controlUi.experimental.claws (moved to templates)", () => {
      expect(find({ gateway: { controlUi: { experimental: { claws: true } } } }, "gateway.controlUi.experimental.claws")?.message)
        .toContain("templates");
    });

    it("flags an empty plugins.installs but not a populated one", () => {
      expect(find({ plugins: { installs: {} } }, "plugins.installs")).toBeDefined();
      expect(find({ plugins: { installs: { x: { source: "npm" } } } }, "plugins.installs")).toBeUndefined();
    });

    it("flags agents.defaults.embeddedAgent.cyberFailover.model (own key, null included)", () => {
      expect(find({ agents: { defaults: { embeddedAgent: { cyberFailover: { model: "x" } } } } },
        "agents.defaults.embeddedAgent.cyberFailover.model")).toBeDefined();
      expect(find({ agents: { defaults: { embeddedAgent: { cyberFailover: { model: null } } } } },
        "agents.defaults.embeddedAgent.cyberFailover.model")).toBeDefined();
      expect(find({ agents: { defaults: { embeddedAgent: { cyberFailover: {} } } } },
        "agents.defaults.embeddedAgent.cyberFailover.model")).toBeUndefined();
    });

    it("flags gateway.port outside 1-65535 only", () => {
      for (const port of [0, -1, 65536, 99999]) {
        expect(find({ gateway: { port } }, "gateway.port"), String(port)).toBeDefined();
      }
      for (const port of [1, 18789, 65535]) {
        expect(find({ gateway: { port } }, "gateway.port"), String(port)).toBeUndefined();
      }
    });

    it("flags zero-duration session.maintenance retention (immediate deletion)", () => {
      for (const v of [0, "0", "0d", "0h", "0m", " 0s "]) {
        expect(find({ session: { maintenance: { pruneAfter: v } } }, "session.maintenance.pruneAfter"), String(v)).toBeDefined();
        expect(find({ session: { maintenance: { resetArchiveRetention: v } } }, "session.maintenance.resetArchiveRetention"), String(v)).toBeDefined();
      }
      for (const v of ["30d", "12h", 1, false, "never"]) {
        expect(find({ session: { maintenance: { pruneAfter: v } } }, "session.maintenance.pruneAfter"), String(v)).toBeUndefined();
        expect(find({ session: { maintenance: { resetArchiveRetention: v } } }, "session.maintenance.resetArchiveRetention"), String(v)).toBeUndefined();
      }
      expect(find({ session: { maintenance: { pruneAfter: "0d" } } }, "session.maintenance.pruneAfter")?.message)
        .toContain("immediate deletion");
    });

    it("flags sandbox.browser.network = none on defaults and per agent", () => {
      expect(find({ agents: { defaults: { sandbox: { browser: { network: "none" } } } } },
        "agents.defaults.sandbox.browser.network")).toBeDefined();
      expect(find({ agents: { defaults: { sandbox: { browser: { network: " None " } } } } },
        "agents.defaults.sandbox.browser.network")).toBeDefined();
      expect(find({ agents: { defaults: { sandbox: { browser: { network: "bridge" } } } } },
        "agents.defaults.sandbox.browser.network")).toBeUndefined();
      expect(find({ agents: { entries: { w: { sandbox: { browser: { network: "none" } } } } } },
        "agents.entries.w.sandbox.browser.network")).toBeDefined();
    });

    it("flags flat memory.search chunkSize/chunkOverlap/maxResults", () => {
      const r = find({ memory: { search: { chunkSize: 400, maxResults: 5 } } }, "memory.search flat fields");
      expect(r?.message).toContain("chunkSize");
      expect(r?.message).toContain("maxResults");
      expect(find({ memory: { search: { chunking: { tokens: 400 } } } }, "memory.search flat fields")).toBeUndefined();
    });

    it("flags memory search provider = auto (case/space-insensitive) on both locations", () => {
      expect(find({ memory: { search: { provider: "auto" } } }, "memory.search.provider")).toBeDefined();
      expect(find({ memorySearch: { provider: " Auto " } }, "memorySearch.provider")).toBeDefined();
      expect(find({ memory: { search: { provider: "openai" } } }, "memory.search.provider")).toBeUndefined();
    });

    it("flags channels.<id>.threadBindings spawn split keys", () => {
      const r = find({ channels: { discord: { threadBindings: { spawnSubagentSessions: true } } } },
        "channels.discord.threadBindings.spawnSessions");
      expect(r?.message).toContain("spawnSessions");
      expect(find({ channels: { slack: { threadBindings: { spawnAcpSessions: false } } } },
        "channels.slack.threadBindings.spawnSessions")).toBeDefined();
      expect(find({ channels: { discord: { threadBindings: { spawnSessions: true } } } },
        "channels.discord.threadBindings.spawnSessions")).toBeUndefined();
    });

    it("flags models.providers.codex / openai-codex (moved to openai)", () => {
      expect(find({ models: { providers: { codex: {} } } }, "models.providers.codex")?.message).toContain("models.providers.openai");
      expect(find({ models: { providers: { "openai-codex": {} } } }, "models.providers.openai-codex")).toBeDefined();
      expect(find({ models: { providers: { openai: {} } } }, "models.providers.openai")).toBeUndefined();
    });

    it("every 2026.12 finding is a warn pointing at doctor --fix", () => {
      const results = auditLegacyConfigKeys(cfg({
        defaultModel: "x", models: { pricing: {}, providers: { codex: {} } },
        audio: { transcription: {} }, gateway: { port: 0, controlUi: { experimental: { claws: true } } },
        plugins: { installs: {} },
        session: { maintenance: { pruneAfter: "0d" } },
        memory: { search: { chunkSize: 1, provider: "auto" } },
        agents: { defaults: { heartbeat: {}, cliBackends: {}, sandbox: { browser: { network: "none" } } } },
      }));
      expect(results.length).toBeGreaterThanOrEqual(12);
      expect(results.every((r) => r.status === "warn" && r.category === "Legacy Config")).toBe(true);
      expect(results.every((r) => r.fix?.includes("openclaw doctor --fix"))).toBe(true);
    });
  });
});
