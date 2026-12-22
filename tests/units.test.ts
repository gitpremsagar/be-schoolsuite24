import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.JWT_ACCESS_SECRET ??= "test-access";
process.env.JWT_REFRESH_SECRET ??= "test-refresh";
process.env.DATABASE_URL ??= "mongodb://localhost:27017/unused";

const { gradeFor, sanitizeReportCardConfig, DEFAULT_REPORT_CARD_CONFIG } = await import(
  "../src/moduls/reports/report-card-config.js"
);
const { normalizePermissions, PERMISSION_KEYS } = await import("../src/lib/permissions.js");
const { isRateLimited, resetRateLimits } = await import("../src/lib/rate-limit.js");

describe("gradeFor", () => {
  const scale = DEFAULT_REPORT_CARD_CONFIG.gradeScale;
  it("maps percentages to the right band", () => {
    assert.equal(gradeFor(95, scale), "A+");
    assert.equal(gradeFor(90, scale), "A+");
    assert.equal(gradeFor(89.99, scale), "A");
    assert.equal(gradeFor(40, scale), "D");
    assert.equal(gradeFor(0, scale), "E");
  });
});

describe("sanitizeReportCardConfig", () => {
  it("falls back to defaults for junk input", () => {
    const cfg = sanitizeReportCardConfig({ passPercent: "abc", gradeScale: "nope", showRank: "yes" });
    assert.equal(cfg.passPercent, DEFAULT_REPORT_CARD_CONFIG.passPercent);
    assert.equal(cfg.showRank, true);
    assert.deepEqual(cfg.gradeScale, DEFAULT_REPORT_CARD_CONFIG.gradeScale);
  });

  it("sorts bands, appends a zero band and trims long fields", () => {
    const cfg = sanitizeReportCardConfig({
      passPercent: 35,
      footerNote: "x".repeat(500),
      gradeScale: [
        { min: 50, grade: "Pass" },
        { min: 80, grade: "Distinction" },
        { min: -5, grade: "bad" },
      ],
    });
    assert.equal(cfg.passPercent, 35);
    assert.equal(cfg.footerNote.length, 300);
    assert.deepEqual(
      cfg.gradeScale.map((b) => b.min),
      [80, 50, 0],
    );
    assert.equal(cfg.gradeScale[0]!.grade, "Distin"); // capped at 6 chars
  });
});

describe("normalizePermissions", () => {
  it("keeps only known keys, once each", () => {
    assert.deepEqual(normalizePermissions(["fees", "fees", "hack", 3, "students"]), [
      "fees",
      "students",
    ]);
    assert.deepEqual(normalizePermissions("fees"), []);
    assert.deepEqual(normalizePermissions(undefined), []);
  });

  it("exposes every key as valid", () => {
    assert.deepEqual(normalizePermissions([...PERMISSION_KEYS]), [...PERMISSION_KEYS]);
  });
});

describe("isRateLimited", () => {
  it("blocks after the limit and recovers after the window", () => {
    resetRateLimits();
    const t = 1_000;
    assert.equal(isRateLimited("k", 2, 1000, t), false);
    assert.equal(isRateLimited("k", 2, 1000, t), false);
    assert.equal(isRateLimited("k", 2, 1000, t), true);
    assert.equal(isRateLimited("k", 2, 1000, t + 1001), false);
  });
});
