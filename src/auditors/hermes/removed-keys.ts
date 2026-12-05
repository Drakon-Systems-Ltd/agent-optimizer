import type { AuditResult } from "../../types.js";
import { section, type HermesConfig } from "./types.js";

// Keys removed by Hermes config migrations 38+ (hermes_cli/config_migrations.py
// in Hermes Agent 0.23.6; migrations 46, 47 and 50-52 added in the 0.23 line). `hermes config migrate` deletes them on an
// in-support config; they linger on configs below the support floor or edited
// by hand after migration, where Hermes silently ignores them. Reasons quote
// the upstream migration comments so the audit and the migrator agree.

// hermes_cli/relay_plugin_cutover.py LEGACY_RELAY_PLUGIN_KEYS (migration 37 -> 38).
export const HERMES_LEGACY_RELAY_PLUGIN_KEYS = new Set(["nemo_relay", "observability/nemo_relay"]);

// hermes_cli/config_migrations.py _RETIRED_TIRITH_KEYS (migration 49 -> 50).
const RETIRED_TIRITH_KEYS = ["tirith_enabled", "tirith_path", "tirith_timeout", "tirith_fail_open"];

// tools/mcp/common.py _parse_boolish with default=False: bool/number by
// truthiness, true words "true/1/yes/on"; anything else falls back to false.
function isBoolishTrue(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return typeof value === "string" && ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
}

const migrateFix = "Run: hermes config migrate (removes it), or delete the key with `hermes config edit`";

export function auditHermesRemovedKeys(config: HermesConfig): AuditResult[] {
  const results: AuditResult[] = [];

  // 37 -> 38: the bundled observability/nemo_relay plugin was removed (Relay
  // lifecycle moved into the agent core); drop it from plugins.enabled.
  const plugins = section(config, "plugins");
  const enabled = plugins?.["enabled"];
  if (Array.isArray(enabled)) {
    const legacy = enabled.filter(
      (v): v is string => typeof v === "string" && HERMES_LEGACY_RELAY_PLUGIN_KEYS.has(v)
    );
    if (legacy.length > 0) {
      results.push({
        category: "Hermes Removed Keys",
        check: "Legacy Relay plugin in plugins.enabled",
        status: "warn",
        message: `plugins.enabled lists the removed Relay plugin (${[...new Set(legacy)].sort().join(", ")}) — the bundled observability/nemo_relay plugin was removed in Hermes config v38 (Relay lifecycle moved into the agent core); the entry is ignored`,
        fix: "Run: hermes config migrate (drops it). Configure native Relay plugins with HERMES_NEMO_RELAY_PLUGINS_TOML instead",
      });
    }
  }

  // 41 -> 42: cron.model_drift_guard is gone. Unpinned jobs now run on their
  // creation snapshot instead of failing closed when the global model changes,
  // so the toggle has nothing to gate.
  const cron = section(config, "cron");
  if (cron && cron["model_drift_guard"] !== undefined && cron["model_drift_guard"] !== null) {
    results.push({
      category: "Hermes Removed Keys",
      check: "cron.model_drift_guard",
      status: "warn",
      message: "cron.model_drift_guard was removed in Hermes config v42 — unpinned cron jobs now keep running on the model/provider they were created under when the global default changes, so the toggle has nothing to gate and is ignored",
      fix: `${migrateFix}. Pin a job or set cron.model to move it`,
    });
  }

  // 42 -> 43: gateway.multiplex_profile_allowlist is gone. A multiplexing
  // default gateway serves every live profile under profiles/; a profile that
  // must not be served is archived or deleted.
  const gateway = section(config, "gateway");
  if (gateway && "multiplex_profile_allowlist" in gateway) {
    results.push({
      category: "Hermes Removed Keys",
      check: "gateway.multiplex_profile_allowlist",
      status: "warn",
      message: "gateway.multiplex_profile_allowlist was removed in Hermes config v43 — the multiplexing gateway now serves every profile under profiles/, so the allowlist is ignored; delete or archive a profile you do not want served",
      fix: migrateFix,
    });
  }

  // 45 -> 46: the profile editor's `disabled: true` on an MCP server became
  // `enabled: false` (the key every runtime reader consults). A falsy
  // `disabled` is inert and not migrated.
  const mcpServers = section(config, "mcp_servers");
  if (mcpServers) {
    for (const [name, entry] of Object.entries(mcpServers)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      if (!("disabled" in entry) || !isBoolishTrue((entry as Record<string, unknown>)["disabled"])) continue;
      results.push({
        category: "Hermes Removed Keys",
        check: `mcp_servers.${name}.disabled`,
        status: "warn",
        message: `mcp_servers.${name}.disabled is a legacy editor key (Hermes config v46) — the server is switched off by \`enabled: false\`; a truthy \`disabled\` still wins over \`enabled\` at read time, so hand edits here are easy to get wrong`,
        fix: `${migrateFix}, which rewrites it to \`enabled: false\``,
      });
    }
  }

  // 46 -> 47: only the exact old default compression.threshold_tokens: 256000
  // is dropped (it capped 1M-window models at 256K); any other cap is kept.
  const compression = section(config, "compression");
  if (compression && compression["threshold_tokens"] === 256000) {
    results.push({
      category: "Hermes Removed Keys",
      check: "compression.threshold_tokens",
      status: "warn",
      message: "compression.threshold_tokens: 256000 is the retired seeded default (removed by Hermes config v47) — it reads as a user choice and keeps capping 1M-window models at 256K; compaction follows compression.threshold again once it is removed",
      fix: `${migrateFix}. Set threshold_tokens to a different token count to cap it on purpose`,
    });
  }

  // 49 -> 50: the bundled tirith scanner left Hermes; its keys are dropped.
  const security = section(config, "security");
  if (security) {
    const present = RETIRED_TIRITH_KEYS.filter((k) => k in security);
    if (present.length > 0) {
      results.push({
        category: "Hermes Removed Keys",
        check: "security.tirith_*",
        status: "warn",
        message: `security.{${present.join(", ")}} were removed in Hermes config v50 — the tirith scanner is no longer bundled with Hermes, nothing reads these keys and nothing replaces them`,
        fix: migrateFix,
      });
    }
  }

  // 50 -> 51: cron.bot_chat_delivery_timeout_seconds is gone with the local
  // fallback lane it bounded.
  if (cron && "bot_chat_delivery_timeout_seconds" in cron) {
    results.push({
      category: "Hermes Removed Keys",
      check: "cron.bot_chat_delivery_timeout_seconds",
      status: "warn",
      message: "cron.bot_chat_delivery_timeout_seconds was removed in Hermes config v51 — bot-chat deliveries are admitted to the target profile's running gateway and settle on its durable receipt, so cron no longer runs (or times out) a Bot Chat turn of its own",
      fix: migrateFix,
    });
  }

  // 51 -> 52: agent-browser and the built-in browser_* tools left Hermes;
  // browser.backend and browser.extension_control are dropped.
  const browser = section(config, "browser");
  if (browser) {
    if ("backend" in browser) {
      results.push({
        category: "Hermes Removed Keys",
        check: "browser.backend",
        status: "warn",
        message: "browser.backend was removed in Hermes config v52 — agent-browser and the built-in browser_* tools are gone and browser_exec is the only browser, so there is nothing left to choose between",
        fix: `${migrateFix}. To turn browsing off, disable the \`browser\` toolset in \`hermes tools\``,
      });
    }
    if ("extension_control" in browser) {
      results.push({
        category: "Hermes Removed Keys",
        check: "browser.extension_control",
        status: "warn",
        message: "browser.extension_control was removed in Hermes config v52 — the browser-extension control lane dispatched to the removed built-in browser tools",
        fix: migrateFix,
      });
    }
  }

  return results;
}
