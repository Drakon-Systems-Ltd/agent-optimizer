import { describe, it, expect } from "vitest";
import {
  auditSecurityAdvisories,
  ADVISORY_TABLE_CURRENT,
} from "../src/auditors/openclaw/security-advisories.js";

describe("auditSecurityAdvisories", () => {
  it("returns info when version is unknown", () => {
    const results = auditSecurityAdvisories("unknown");
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("info");
    expect(results[0].message).toContain("Could not detect");
  });

  it("returns pass when on latest version", () => {
    const results = auditSecurityAdvisories(ADVISORY_TABLE_CURRENT);
    expect(results.some((r) => r.check === "Security advisories" && r.status === "pass")).toBe(true);
  });

  it("flags config.patch bypass for pre-4.14", () => {
    const results = auditSecurityAdvisories("2026.4.12");
    expect(results.some((r) => r.check === "config.patch gateway bypass" && r.status === "fail")).toBe(true);
  });

  it("flags approval prompt secret leak for pre-4.15", () => {
    const results = auditSecurityAdvisories("2026.4.14");
    expect(results.some((r) => r.check === "Approval prompt secret leak" && r.status === "fail")).toBe(true);
  });

  it("flags workspace symlink traversal for pre-4.15", () => {
    const results = auditSecurityAdvisories("2026.4.14");
    expect(results.some((r) => r.check === "Workspace symlink traversal" && r.status === "fail")).toBe(true);
  });

  it("flags empty approver bypass for pre-4.12", () => {
    const results = auditSecurityAdvisories("2026.4.10");
    expect(results.some((r) => r.check === "Empty approver bypass" && r.status === "warn")).toBe(true);
  });

  it("includes advisory summary with upgrade target", () => {
    const results = auditSecurityAdvisories("2026.4.10");
    const summary = results.find((r) => r.check === "Advisory summary");
    expect(summary).toBeDefined();
    expect(summary!.message).toContain("security advisories");
    expect(summary!.message).toContain("upgrade to");
  });

  it("reports correct count of critical vs warnings", () => {
    const results = auditSecurityAdvisories("2026.4.12");
    const summary = results.find((r) => r.check === "Advisory summary");
    expect(summary).toBeDefined();
    // Pre-4.14 should have config.patch (fail) + several warns from 4.14
    // Pre-4.15 should have approval prompt + symlink (fail) + several warns
    const criticals = results.filter((r) => r.status === "fail" && r.check !== "Advisory summary");
    const warnings = results.filter((r) => r.status === "warn" && r.check !== "Advisory summary");
    expect(criticals.length).toBeGreaterThan(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("does not flag issues already fixed in detected version", () => {
    const results = auditSecurityAdvisories("2026.4.14");
    // 4.14 fixes should NOT be flagged
    expect(results.some((r) => r.check === "config.patch gateway bypass")).toBe(false);
    // But 4.15 fixes SHOULD be flagged
    expect(results.some((r) => r.check === "Approval prompt secret leak")).toBe(true);
  });

  it("flags config.patch allowlist lockdown for pre-4.23", () => {
    const results = auditSecurityAdvisories("2026.4.22");
    expect(
      results.some(
        (r) => r.check === "config.patch allowlist lockdown" && r.status === "warn"
      )
    ).toBe(true);
  });

  it("does not flag config.patch lockdown once on 4.23", () => {
    const results = auditSecurityAdvisories("2026.4.23");
    expect(
      results.some((r) => r.check === "config.patch allowlist lockdown")
    ).toBe(false);
  });

  it("flags removed registerEmbeddedExtensionFactory for pre-4.24", () => {
    const results = auditSecurityAdvisories("2026.4.23");
    const advisory = results.find(
      (r) => r.check === "registerEmbeddedExtensionFactory removed"
    );
    expect(advisory).toBeDefined();
    expect(advisory!.status).toBe("fail");
    expect(advisory!.fix).toContain("registerAgentToolResultMiddleware");
  });

  it("flags 2026.5.x–2026.7.1 advisories for a 2026.4.24 install", () => {
    const results = auditSecurityAdvisories("2026.4.24");
    expect(
      results.some((r) => r.check === "registerEmbeddedExtensionFactory removed")
    ).toBe(false);
    expect(
      results.some((r) => r.check === "Control UI token disclosure" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Gateway auth rate limiting" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "DOMPurify XSS (GHSA-cmwh-pvxp-8882)" && r.status === "fail")
    ).toBe(true);
    const summary = results.find((r) => r.check === "Advisory summary");
    expect(summary?.status).toBe("fail");
    // upgrade target is the newest fixedIn across everything applicable
    expect(summary?.message).toContain("upgrade to v2026.9.6+");
  });

  it("flags only 2026.7.1 advisories for a 2026.6.11 install", () => {
    const results = auditSecurityAdvisories("2026.6.11");
    expect(results.some((r) => r.check === "SecretRef process exposure" && r.status === "fail")).toBe(true);
    expect(results.some((r) => r.check === "SQLite WAL safety" && r.status === "fail")).toBe(true);
    expect(results.some((r) => r.check === "DOMPurify XSS (GHSA-cmwh-pvxp-8882)")).toBe(false);
  });

  it("notes advisory-data staleness when detected version is newer than the table", () => {
    const results = auditSecurityAdvisories("2026.12.4");
    expect(
      results.some((r) => r.check === "Advisory data currency" && r.status === "info")
    ).toBe(true);
  });

  it("does not note staleness for a version the table covers", () => {
    const results = auditSecurityAdvisories("2026.8.1");
    expect(results.some((r) => r.check === "Advisory data currency")).toBe(false);
  });

  it("covers the OpenClaw releases through 2026.12.3", () => {
    expect(ADVISORY_TABLE_CURRENT).toBe("2026.12.3");
  });

  // ── September 2026 GHSA batch (published 2026-09-11) ──────────────────────

  it("flags the 2026.7.1 GHSAs missing from the older table for a 2026.6.11 install", () => {
    const results = auditSecurityAdvisories("2026.6.11");
    expect(
      results.some((r) => r.check === "MCP config owner auth (GHSA-wwx7-573h-pqwc)" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Codex computer-use install owner auth (GHSA-pjjr-5qhr-5w6r)" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Group activation owner auth (GHSA-q9j5-4xr6-xqqw)" && r.status === "warn")
    ).toBe(true);
  });

  it("flags 2026.8.1 through 2026.9.3 advisories for a 2026.7.1 install and nothing older", () => {
    const results = auditSecurityAdvisories("2026.7.1");
    // 2026.7.1 fixes are NOT flagged
    expect(results.some((r) => r.check === "SecretRef process exposure")).toBe(false);
    expect(results.some((r) => r.check === "MCP config owner auth (GHSA-wwx7-573h-pqwc)")).toBe(false);
    // 2026.8.1 fixes ARE flagged
    expect(
      results.some((r) => r.check === "Codex native tools per-chat policy (GHSA-wwcw-jfpp-gpxw)" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Browser CDP DNS pinning (GHSA-p3h6-v2h4-36q2)" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Active Memory recall requester policy (GHSA-wjfv-5qch-m5vj)" && r.status === "warn")
    ).toBe(true);
    // and the later ones
    expect(
      results.some((r) => r.check === "iOS Control UI TLS pin enforcement (GHSA-jjpc-p3xf-8g7p)" && r.status === "fail")
    ).toBe(true);
    const summary = results.find((r) => r.check === "Advisory summary");
    expect(summary?.status).toBe("fail");
    expect(summary?.message).toContain("2026.9.6");
  });

  it("flags only 2026.8.2+ advisories for a 2026.8.1 install", () => {
    const results = auditSecurityAdvisories("2026.8.1");
    // 2026.8.1 fixes are NOT flagged
    expect(results.some((r) => r.check === "Codex native tools per-chat policy (GHSA-wwcw-jfpp-gpxw)")).toBe(false);
    expect(results.some((r) => r.check === "Matrix case-distinct user ID conflation (GHSA-hgv5-f2r3-6v9r)")).toBe(false);
    // 2026.8.2 / 2026.8.11 / 2026.9.3 fixes ARE flagged
    expect(
      results.some((r) => r.check === "Browser relay pending-auth exhaustion (GHSA-m78m-7h3q-q938)" && r.status === "warn")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "iOS Control UI TLS pin enforcement (GHSA-jjpc-p3xf-8g7p)" && r.status === "fail")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Discord asset upload media policy (GHSA-xvwp-wmh2-fq48)" && r.status === "warn")
    ).toBe(true);
    expect(
      results.some((r) => r.check === "Prometheus diagnostics operator.read (GHSA-rx8p-qcpv-c7vr)" && r.status === "warn")
    ).toBe(true);
    const applicable = results.filter((r) => r.check.includes("GHSA-") && !r.check.includes("GHSA-2mjx-qc3c-rqvc"));
    expect(applicable).toHaveLength(4);
  });

  it("flags only the 2026.9.3 advisories for a 2026.8.11 install", () => {
    const results = auditSecurityAdvisories("2026.8.11");
    expect(results.some((r) => r.check === "iOS Control UI TLS pin enforcement (GHSA-jjpc-p3xf-8g7p)")).toBe(false);
    const applicable = results.filter((r) => r.check.includes("GHSA-") && !r.check.includes("GHSA-2mjx-qc3c-rqvc"));
    expect(applicable.map((r) => r.check).sort()).toEqual([
      "Discord asset upload media policy (GHSA-xvwp-wmh2-fq48)",
      "Prometheus diagnostics operator.read (GHSA-rx8p-qcpv-c7vr)",
    ]);
    const summary = results.find((r) => r.check === "Advisory summary");
    expect(summary?.status).toBe("warn");
  });

  it("flags the Rustls GHSA before the 2026.9.6 fix", () => {
    const results = auditSecurityAdvisories("2026.9.5");
    expect(results.some((r) => r.check === "GHSA-2mjx-qc3c-rqvc (Rustls)" && r.status === "warn")).toBe(true);
  });

  it("is clean on 2026.12.x releases the table covers", () => {
    for (const v of ["2026.12.0", "2026.12.2", "2026.12.3"]) {
      const results = auditSecurityAdvisories(v);
      expect(results.some((r) => r.check === "Security advisories" && r.status === "pass")).toBe(true);
      expect(results.some((r) => r.check === "Advisory summary")).toBe(false);
      expect(results.some((r) => r.check === "Advisory data currency")).toBe(false);
    }
  });

  // ── GHSA-pw3x-g8v8-fvj2 (published 2026-11-19) ────────────────────────────
  // Vulnerable: >= 2026.9.2, < 2026.10.33 and >= 2026.11.1, < 2026.11.4.
  const PW3X = "Delegation approval bypass for restricted agents (GHSA-pw3x-g8v8-fvj2)";

  it("flags GHSA-pw3x-g8v8-fvj2 across both vulnerable ranges", () => {
    for (const v of ["2026.9.2", "2026.9.8", "2026.10.1", "2026.10.32", "2026.11.1", "2026.11.3"]) {
      const results = auditSecurityAdvisories(v);
      const hit = results.find((r) => r.check === PW3X);
      expect(hit, v).toBeDefined();
      expect(hit!.status).toBe("fail");
      expect(hit!.message).toMatch(/^GHSA-pw3x-g8v8-fvj2:/);
    }
  });

  it("does not flag GHSA-pw3x-g8v8-fvj2 outside the affected ranges", () => {
    for (const v of ["2026.9.1", "2026.8.11", "2026.10.33", "2026.10.40", "2026.11.0", "2026.11.4", "2026.12.2", "2026.12.3"]) {
      expect(auditSecurityAdvisories(v).some((r) => r.check === PW3X), v).toBe(false);
    }
  });

  it("points each vulnerable branch at its own patched version", () => {
    const ext = auditSecurityAdvisories("2026.10.5").find((r) => r.check === PW3X);
    expect(ext!.fix).toContain("2026.10.33");
    const stable = auditSecurityAdvisories("2026.11.2").find((r) => r.check === PW3X);
    expect(stable!.fix).toContain("2026.11.4");
    const summary = auditSecurityAdvisories("2026.10.5").find((r) => r.check === "Advisory summary");
    expect(summary!.message).toContain("upgrade to v2026.10.33+");
  });

  it("includes the GHSA id in every September-batch check name", () => {
    const results = auditSecurityAdvisories("2026.6.11");
    const sept = results.filter((r) => r.check.includes("GHSA-") && r.check !== "DOMPurify XSS (GHSA-cmwh-pvxp-8882)" && !r.check.includes("GHSA-2mjx-qc3c-rqvc"));
    expect(sept.length).toBe(30);
    for (const r of sept) {
      expect(r.check).toMatch(/\(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\)$/);
      expect(r.message).toMatch(/^GHSA-/);
    }
  });
});
