import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { MODEL_LIFECYCLE } from "../src/utils/model-lifecycle.js";
import { runOpenClawAuditors } from "../src/auditors/openclaw/index.js";
import { auditModelConfig } from "../src/auditors/openclaw/model-config.js";
import { auditToolsByProvider } from "../src/auditors/openclaw/tools-by-provider.js";
import { auditVisionModels } from "../src/auditors/openclaw/vision-models.js";
import type { OpenClawConfig } from "../src/types.js";

const SRC = join(import.meta.dirname, "..", "src");

// Places that may name an old model because they describe models people still
// have configured. Everything else under src/ is treated as text we show.
const DATA_FILES = new Set(["utils/model-lifecycle.ts", "utils/model-costs.ts"]);
const DATA_CONSTANTS = new Set([
  "auditors/openclaw/model-config.ts NO_XHIGH_THINKING",
  "auditors/openclaw/model-config.ts MINIMAL_MAPS_TO_LOW",
]);

const LISTED_ID = new RegExp(
  `(?<![\\w.-])(?:${MODEL_LIFECYCLE.map((e) => e.id.replaceAll(".", "\\.")).join("|")})(?![\\w-]|\\.\\d)`
);

/** String and template text in a source file that names a model on the lifecycle list. */
function listedModelsInText(name: string, source: string): string[] {
  if (!LISTED_ID.test(source)) return []; // parsing is slow; most files name none
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && DATA_CONSTANTS.has(`${name} ${node.name.getText(file)}`)) return;
    // The "gpt-4o" in model.includes("gpt-4o") matches a configured model; it is not shown.
    if (
      ts.isStringLiteral(node) &&
      ts.isCallExpression(node.parent) &&
      node.parent.arguments.includes(node) &&
      ts.isPropertyAccessExpression(node.parent.expression) &&
      node.parent.expression.name.text === "includes"
    ) {
      return;
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const hit = node.text.match(LISTED_ID);
      if (hit) hits.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1} ${hit[0]}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

describe("models named in fix text", () => {
  it("are never on the lifecycle list", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f.endsWith(".ts") && !DATA_FILES.has(f));
    expect(files).toContain("auditors/openclaw/vision-models.ts");
    expect(files.flatMap((f) => listedModelsInText(f, readFileSync(join(SRC, f), "utf8")))).toEqual([]);
  });

  it("would be caught in plain and template text, without matching longer ids", () => {
    expect(listedModelsInText("a.ts", 'const r = { fix: \'e.g. "openai/gpt-4.1-mini"\' };')).toEqual(["a.ts:1 gpt-4.1-mini"]);
    expect(listedModelsInText("a.ts", "const r = { fix: `${x} use o3.` };")).toEqual(["a.ts:1 o3"]);
    expect(listedModelsInText("a.ts", "const r = { fix: 'gpt-5.4, gemini-2.5-flash-lite, claude-sonnet-4-6' };")).toEqual([]);
  });

  it("are only exempt in the named constants of their own file and as a direct includes() argument", () => {
    const constant = 'const MINIMAL_MAPS_TO_LOW = { fix: "openai/gpt-4o" };';
    expect(listedModelsInText("a.ts", constant)).toEqual(["a.ts:1 gpt-4o"]);
    expect(listedModelsInText("auditors/openclaw/model-config.ts", constant)).toEqual([]);
    expect(listedModelsInText("a.ts", 'let fix; [(fix = "openai/gpt-4o")].includes(fix);')).toEqual(["a.ts:1 gpt-4o"]);
    expect(listedModelsInText("a.ts", 'model.includes("gpt-4o");')).toEqual([]);
  });

  it("suggest current models for the primary, vision and byProvider examples", () => {
    const fixes = (results: Array<{ fix?: string }>) => results.map((r) => r.fix).join("\n");
    expect(fixes(auditModelConfig({}))).toContain('"anthropic/claude-sonnet-5-6"');

    const vision = auditVisionModels({
      agents: { defaults: { imageModel: { primary: "badref" } } },
      tools: { media: { image: { models: [{}] } } },
    });
    expect(vision[0].fix).toContain('"openai/gpt-6-luna"');
    expect(vision[1].fix).toContain('model:"gpt-6-luna"');
    expect(auditVisionModels({ agents: { defaults: { imageModel: "badref" } } })[0].fix).toContain('"openai/gpt-6-luna"');
    expect(fixes(auditToolsByProvider({ tools: { byProvider: { "": {} } } }))).toContain('"openai/gpt-6-luna"');
  });
});

describe("the OpenClaw audit run", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports ending and retired models", () => {
    const config: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4.1-mini", fallbacks: ["anthropic/claude-sonnet-4-5"] } } },
    };
    const results = runOpenClawAuditors({
      config,
      agentDir: "/nonexistent/agent",
      openclawVersion: "2026.12.3",
      showProgress: false,
    }).filter((r) => r.category === "Model Lifecycle");
    expect(results.map((r) => [r.status, r.check, r.message.split(" ")[0]])).toEqual([
      ["warn", "agents.defaults.model.primary", "openai/gpt-4.1-mini"],
      ["fail", "agents.defaults.model.fallbacks", "anthropic/claude-sonnet-4-5"],
    ]);
  });
});
