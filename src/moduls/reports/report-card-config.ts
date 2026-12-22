export type GradeBand = { min: number; grade: string };

export type ReportCardConfig = {
  showRank: boolean;
  showGrade: boolean;
  showAttendance: boolean;
  showRemarks: boolean;
  /** Minimum percentage per subject (and overall) to pass */
  passPercent: number;
  footerNote: string;
  /** Sorted descending by min; the last band should have min 0 */
  gradeScale: GradeBand[];
};

export const DEFAULT_REPORT_CARD_CONFIG: ReportCardConfig = {
  showRank: true,
  showGrade: true,
  showAttendance: true,
  showRemarks: true,
  passPercent: 33,
  footerNote: "",
  gradeScale: [
    { min: 90, grade: "A+" },
    { min: 80, grade: "A" },
    { min: 70, grade: "B+" },
    { min: 60, grade: "B" },
    { min: 50, grade: "C" },
    { min: 40, grade: "D" },
    { min: 0, grade: "E" },
  ],
};

/** Validate/clean a user-supplied config so only known keys with safe values are stored. */
export function sanitizeReportCardConfig(
  input: Record<string, unknown>,
): ReportCardConfig {
  const d = DEFAULT_REPORT_CARD_CONFIG;
  const bool = (v: unknown, fallback: boolean) =>
    typeof v === "boolean" ? v : fallback;

  let passPercent = Number(input.passPercent);
  if (!Number.isFinite(passPercent) || passPercent < 0 || passPercent > 100) {
    passPercent = d.passPercent;
  }

  let gradeScale = d.gradeScale;
  if (Array.isArray(input.gradeScale)) {
    const bands = input.gradeScale
      .map((b) => {
        const row = (b ?? {}) as { min?: unknown; grade?: unknown };
        const min = Number(row.min);
        const grade = typeof row.grade === "string" ? row.grade.trim() : "";
        return Number.isFinite(min) && min >= 0 && min <= 100 && grade
          ? { min, grade: grade.slice(0, 6) }
          : null;
      })
      .filter((b): b is GradeBand => b !== null)
      .sort((a, b) => b.min - a.min)
      .slice(0, 12);
    if (bands.length > 0) {
      if (bands[bands.length - 1]!.min > 0) {
        bands.push({ min: 0, grade: bands[bands.length - 1]!.grade });
      }
      gradeScale = bands;
    }
  }

  return {
    showRank: bool(input.showRank, d.showRank),
    showGrade: bool(input.showGrade, d.showGrade),
    showAttendance: bool(input.showAttendance, d.showAttendance),
    showRemarks: bool(input.showRemarks, d.showRemarks),
    passPercent,
    footerNote:
      typeof input.footerNote === "string" ? input.footerNote.slice(0, 300) : "",
    gradeScale,
  };
}

export function resolveReportCardConfig(stored: unknown): ReportCardConfig {
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    return sanitizeReportCardConfig(stored as Record<string, unknown>);
  }
  return DEFAULT_REPORT_CARD_CONFIG;
}

export function gradeFor(percent: number, scale: GradeBand[]): string {
  for (const band of scale) {
    if (percent >= band.min) return band.grade;
  }
  return scale[scale.length - 1]?.grade ?? "";
}
