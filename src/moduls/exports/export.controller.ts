import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { badRequest } from "../../lib/errors.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { utcDayKey } from "../../lib/dates.js";
import { recordAudit } from "../../lib/audit.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";

const DATASETS = [
  "students",
  "staff",
  "classes",
  "fees",
  "attendance",
  "marks",
] as const;
type Dataset = (typeof DATASETS)[number];

const MAX_ROWS = 50_000;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

async function currentYear(schoolId: string, academicYearId?: string) {
  const year = await prisma.academicYear.findFirst({
    where: academicYearId ? { id: academicYearId, schoolId } : { schoolId, isCurrent: true },
  });
  return year;
}

async function students(schoolId: string) {
  const rows = await prisma.studentProfile.findMany({
    where: { schoolId },
    include: {
      user: { select: { name: true, email: true, phone: true, isActive: true } },
      enrollments: {
        where: { isActive: true },
        include: {
          class: { select: { classLevel: true, section: true } },
          academicYear: { select: { name: true } },
        },
        take: 1,
        orderBy: { createdAt: "desc" },
      },
    },
    take: MAX_ROWS,
  });
  return rows.map((s) => {
    const e = s.enrollments[0];
    return {
      admissionNumber: s.admissionNumber,
      name: s.user.name,
      email: s.user.email.endsWith(".local") ? "" : s.user.email,
      phone: s.user.phone ?? "",
      class: e ? formatClassLabel(e.class.classLevel, e.class.section) : "",
      academicYear: e?.academicYear.name ?? "",
      rollNumber: e?.rollNumber ?? s.rollNumber ?? "",
      gender: s.gender ?? "",
      dateOfBirth: iso(s.dateOfBirth)?.slice(0, 10) ?? "",
      bloodGroup: s.bloodGroup ?? "",
      fatherName: s.fatherName ?? "",
      motherName: s.motherName ?? "",
      guardianName: s.guardianName ?? "",
      guardianPhone: s.guardianPhone ?? "",
      guardianEmail: s.guardianEmail ?? "",
      address: s.currentAddress ?? s.address ?? "",
      joiningDate: iso(s.joiningDate)?.slice(0, 10) ?? "",
      leavingDate: iso(s.leavingDate)?.slice(0, 10) ?? "",
      currentlyStudying: s.isCurrentlyStudying,
      active: s.user.isActive,
    };
  });
}

async function staff(schoolId: string) {
  const rows = await prisma.staffProfile.findMany({
    where: { schoolId },
    include: { user: { select: { name: true, email: true, phone: true, role: true, isActive: true } } },
    take: MAX_ROWS,
  });
  return rows.map((s) => ({
    employeeCode: s.employeeCode,
    name: s.user.name,
    email: s.user.email,
    phone: s.user.phone ?? "",
    type: s.staffType,
    designation: s.designation ?? "",
    department: s.department ?? "",
    joiningDate: iso(s.joiningDate)?.slice(0, 10) ?? "",
    leavingDate: iso(s.leavingDate)?.slice(0, 10) ?? "",
    currentlyWorking: s.isCurrentlyWorking,
    active: s.user.isActive,
  }));
}

async function classes(schoolId: string) {
  const rows = await prisma.class.findMany({
    where: { schoolId },
    include: {
      academicYear: { select: { name: true } },
      classTeacher: { select: { name: true } },
      _count: { select: { enrollments: true } },
    },
  });
  return rows.map((c) => ({
    academicYear: c.academicYear.name,
    class: formatClassLabel(c.classLevel, c.section),
    monthlyFee: c.monthlyFee ?? "",
    classTeacher: c.classTeacher?.name ?? "",
    enrolledStudents: c._count.enrollments,
  }));
}

async function fees(schoolId: string, academicYearId?: string) {
  const year = await currentYear(schoolId, academicYearId);
  if (!year) return [];
  const rows = await prisma.studentFeePayment.findMany({
    where: { schoolId, academicYearId: year.id },
    include: {
      studentProfile: {
        select: { admissionNumber: true, user: { select: { name: true } } },
      },
      class: { select: { classLevel: true, section: true } },
    },
    take: MAX_ROWS,
  });
  return rows.map((p) => ({
    academicYear: year.name,
    admissionNumber: p.studentProfile.admissionNumber,
    student: p.studentProfile.user.name,
    class: formatClassLabel(p.class.classLevel, p.class.section),
    month: `${p.year}-${String(p.month).padStart(2, "0")}`,
    status: p.status,
    amountPaid: p.amountPaid,
    amountDue: p.amountDue,
    paidAt: iso(p.paidAt)?.slice(0, 10) ?? "",
    receiptNumber: p.receiptNumber ?? "",
    notes: p.notes ?? "",
  }));
}

async function attendance(schoolId: string, from?: Date, to?: Date, academicYearId?: string) {
  const year = await currentYear(schoolId, academicYearId);
  if (!year && !from) return [];
  const rows = await prisma.studentAttendance.findMany({
    where: {
      schoolId,
      ...(from || to
        ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : { academicYearId: year!.id }),
    },
    include: {
      studentProfile: {
        select: { admissionNumber: true, user: { select: { name: true } } },
      },
      class: { select: { classLevel: true, section: true } },
    },
    orderBy: { date: "asc" },
    take: MAX_ROWS,
  });
  return rows.map((r) => ({
    date: utcDayKey(r.date),
    admissionNumber: r.studentProfile.admissionNumber,
    student: r.studentProfile.user.name,
    class: formatClassLabel(r.class.classLevel, r.class.section),
    status: r.status,
    notes: r.notes ?? "",
  }));
}

async function marks(schoolId: string, academicYearId?: string) {
  const year = await currentYear(schoolId, academicYearId);
  if (!year) return [];
  const rows = await prisma.markSheet.findMany({
    where: { schoolId, examination: { academicYearId: year.id } },
    include: {
      examination: { select: { name: true } },
      subject: { select: { name: true } },
      paper: { select: { maxMarks: true } },
      class: { select: { classLevel: true, section: true } },
      studentProfile: {
        select: { admissionNumber: true, user: { select: { name: true } } },
      },
    },
    take: MAX_ROWS,
  });
  return rows.map((m) => ({
    academicYear: year.name,
    exam: m.examination.name,
    class: formatClassLabel(m.class.classLevel, m.class.section),
    admissionNumber: m.studentProfile.admissionNumber,
    student: m.studentProfile.user.name,
    subject: m.subject.name,
    marksObtained: m.marksObtained ?? "",
    maxMarks: m.paper.maxMarks,
    published: m.isPublished,
  }));
}

/**
 * GET /exports?dataset=students|staff|classes|fees|attendance|marks
 * Returns plain rows as JSON; the web app turns them into Excel/CSV downloads.
 * Large sets are capped at 50,000 rows and flagged with `truncated`.
 */
export async function exportDataset(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const dataset = req.query.dataset as Dataset;
    if (!DATASETS.includes(dataset)) {
      throw badRequest(`dataset must be one of: ${DATASETS.join(", ")}`);
    }
    const academicYearId =
      typeof req.query.academicYearId === "string" && req.query.academicYearId
        ? req.query.academicYearId
        : undefined;
    const from = typeof req.query.from === "string" && req.query.from ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === "string" && req.query.to ? new Date(req.query.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw badRequest("Invalid from/to date");
    }

    const rows =
      dataset === "students"
        ? await students(schoolId)
        : dataset === "staff"
          ? await staff(schoolId)
          : dataset === "classes"
            ? await classes(schoolId)
            : dataset === "fees"
              ? await fees(schoolId, academicYearId)
              : dataset === "attendance"
                ? await attendance(schoolId, from, to, academicYearId)
                : await marks(schoolId, academicYearId);

    await recordAudit(req, {
      action: "EXPORT",
      entity: dataset,
      summary: `Exported ${rows.length} ${dataset} rows`,
    });

    res.json({ dataset, count: rows.length, truncated: rows.length >= MAX_ROWS, rows });
  } catch (error) {
    handleControllerError(res, error, "Failed to export data");
  }
}
