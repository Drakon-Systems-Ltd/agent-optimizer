import type { AuditResult, OpenClawConfig } from "../../types.js";

// Known OpenClaw hook events as of v2026.12.2 (registry unchanged since v2026.9.8; source: src/hooks/internal-hook-types.ts
// KNOWN_INTERNAL_HOOK_EVENT_KEYS + docs/automation/hooks/event-types.md). Includes
// deprecated before_agent_start (flagged separately by hooks-deprecations.ts).
// Note: `gateway:agent` is a commandSource value carried in command:reset context,
// not an event key — subscribing to it never fires, so it stays unknown here.
const KNOWN_EVENTS = new Set([
  "command:new", "command:reset", "command:stop",
  "session:compact:before", "session:compact:after",
  "agent:bootstrap", "gateway:startup",
  "message:received", "message:transcribed", "message:preprocessed", "message:sent",
  // Plugin-invocable hooks
  "tool_result_persist", "before_compaction", "after_compaction",
  "before_model_resolve", "before_prompt_build",
  // Deprecated but still handled
  "before_agent_start",
  // v2026.6 additions
  "session:patch", "gateway:shutdown", "gateway:pre-restart",
  // v2026.9 additions
  "session:auto-reset",
  // bare event types (catch-all subscriptions): InternalHookEventType union
  "command", "session", "agent", "gateway", "message",
]);

export function auditHookEvents(config: OpenClawConfig): AuditResult[] {
  const results: AuditResult[] = [];
  const entries = config.hooks?.internal?.entries ?? {};
  for (const [name, entry] of Object.entries(entries)) {
    const event = entry?.event;
    if (event && !KNOWN_EVENTS.has(event)) {
      results.push({
        category: "Hooks",
        check: `Unknown event: ${name}`,
        status: "fail",
        message: `Unknown hook event "${event}" in entry "${name}" — hook will never fire`,
        fix: "Check OpenClaw docs/automation/hooks.md for the current event list, or fix the typo",
      });
    }
  }
  return results;
}
