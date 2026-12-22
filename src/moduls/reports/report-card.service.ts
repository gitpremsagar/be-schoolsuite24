import { prisma } from "../../lib/prisma.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { gradeFor, resolveReportCardConfig } from "./report-card-config.js";

export type ReportCardSubject = {
  subjectId: string;
  name: string;
  maxMarks: number;
  marksObtained: number | null;
  percent: number | null;
  grade: string | null;
  passed: boolean | null;
};

export type ReportCard = {
  student: {
    id: string;
    name: string;
    admissionNumber: string;
    rollNumber: string | null;
    fatherName: string | null;
    motherName: string | null;
    dateOfBirth: string | null;
  };
  subjects: ReportCardSubject[];
  totalObtained: number;
  totalMax: number;
  percentage: number | null;
  grade: string | null;
  rank: number | null;
  classSize: number;
  result: "PASS" | "FAIL" | "INCOMPLETE";
  attendance: { present: number; total: number; percent: number | null } | null;
  remarks: string | null;
};

export type ReportCardBundle = {
  school: {
    name: string;
    address: string;
    phone: string | null;
    email: string | null;
    logoUrl: string | null;
    principalName: string | null;
  };
  config: ReturnType<typeof resolveReportCardConfig>;
  examination: {
    id: string;
    name: string;
    examDate: string;
    academicYear: string;
  };
  class: { id: string; label: string };
  cards: ReportCard[];
};

type BuildOptions = {
  schoolId: string;
  examinationId: string;
  classId: string;
  /** Limit output to one student (rank is still computed against the whole class). */
  studentProfileId?: string;
  /** Parents/students only see published marks. */
  onlyPublished?: boolean;
};

export async function buildReportCards(
  opts: BuildOptions,
): Promise<ReportCardBundle> {
  const { schoolId, examinationId, classId } = opts;

  const [school, exam, klass] = await Promise.all([
    prisma.school.findUnique({
      where: { id: schoolId },
      select: {
        name: true,
        addressLine1: true,
        addressLine2: true,
        city: true,
        state: true,
        postalCode: true,
        phone: true,
        email: true,
        logoUrl: true,
        principalName: true,
        reportCardConfig: true,
      },
    }),
    prisma.examination.findFirst({
      where: { id: examinationId, schoolId },
      include: { academicYear: { select: { id: true, name: true } } },
    }),
    prisma.class.findFirst({ where: { id: classId, schoolId } }),
  ]);
  if (!school) throw notFound("School not found");
  if (!exam) throw notFound("Examination not found");
  if (!klass) throw notFound("Class not found");

  const config = resolveReportCardConfig(school.reportCardConfig);

  const papers = await prisma.examinationPaper.findMany({
    where: { schoolId, examinationId, classId },
    include: { subject: { select: { id: true, name: true } } },
  });
  if (papers.length === 0) {
    throw badRequest("This examination has no papers for the selected class");
  }
  papers.sort((a, b) => a.subject.name.localeCompare(b.subject.name));

  const enrollments = await prisma.enrollment.findMany({
    where: { schoolId, classId, academicYearId: exam.academicYearId, isActive: true },
    include: {
      studentProfile: {
        select: {
          id: true,
          admissionNumber: true,
          rollNumber: true,
          fatherName: true,
          motherName: true,
          dateOfBirth: true,
          user: { select: { name: true } },
        },
      },
    },
  });

  const studentIds = enrollments.map((e) => e.studentProfileId);
  const [sheets, remarks, attendance] = await Promise.all([
    prisma.markSheet.findMany({
      where: {
        schoolId,
        examinationId,
        classId,
        studentProfileId: { in: studentIds },
        ...(opts.onlyPublished ? { isPublished: true } : {}),
      },
    }),
    prisma.reportCardRemark.findMany({
      where: { schoolId, examinationId, studentProfileId: { in: studentIds } },
    }),
    config.showAttendance
      ? prisma.studentAttendance.groupBy({
          by: ["studentProfileId", "status"],
          where: {
            schoolId,
            academicYearId: exam.academicYearId,
            studentProfileId: { in: studentIds },
          },
          _count: { _all: true },
        })
      : Promise.resolve([]),
  ]);

  const sheetByKey = new Map(
    sheets.map((s) => [`${s.studentProfileId}:${s.subjectId}`, s]),
  );
  const remarkByStudent = new Map(
    remarks.map((r) => [r.studentProfileId, r.remarks]),
  );
  const attendanceByStudent = new Map<string, { present: number; total: number }>();
  for (const row of attendance) {
    const cur = attendanceByStudent.get(row.studentProfileId) ?? {
      present: 0,
      total: 0,
    };
    cur.total += row._count._all;
    if (row.status === "PRESENT") cur.present += row._count._all;
    attendanceByStudent.set(row.studentProfileId, cur);
  }

  const cards: ReportCard[] = enrollments.map((e) => {
    const subjects: ReportCardSubject[] = papers.map((paper) => {
      const sheet = sheetByKey.get(`${e.studentProfileId}:${paper.subjectId}`);
      const marks = sheet?.marksObtained ?? null;
      const percent =
        marks != null && paper.maxMarks > 0
          ? Math.round((marks / paper.maxMarks) * 10000) / 100
          : null;
      return {
        subjectId: paper.subjectId,
        name: paper.subject.name,
        maxMarks: paper.maxMarks,
        marksObtained: marks,
        percent,
        grade: percent != null ? gradeFor(percent, config.gradeScale) : null,
        passed: percent != null ? percent >= config.passPercent : null,
      };
    });

    const complete = subjects.every((s) => s.marksObtained != null);
    const totalObtained = subjects.reduce((s, x) => s + (x.marksObtained ?? 0), 0);
    const totalMax = subjects.reduce(
      (s, x) => s + (x.marksObtained != null ? x.maxMarks : 0),
      0,
    );
    const percentage =
      totalMax > 0 ? Math.round((totalObtained / totalMax) * 10000) / 100 : null;
    const failed = subjects.some((s) => s.passed === false);

    const att = attendanceByStudent.get(e.studentProfileId);
    return {
      student: {
        id: e.studentProfile.id,
        name: e.studentProfile.user.name,
        admissionNumber: e.studentProfile.admissionNumber,
        rollNumber: e.rollNumber ?? e.studentProfile.rollNumber,
        fatherName: e.studentProfile.fatherName,
        motherName: e.studentProfile.motherName,
        dateOfBirth: e.studentProfile.dateOfBirth
          ? e.studentProfile.dateOfBirth.toISOString()
          : null,
      },
      subjects,
      totalObtained,
      totalMax,
      percentage,
      grade: percentage != null ? gradeFor(percentage, config.gradeScale) : null,
      rank: null,
      classSize: 0,
      result: !complete ? (failed ? "FAIL" : "INCOMPLETE") : failed ? "FAIL" : "PASS",
      attendance:
        config.showAttendance && att
          ? {
              present: att.present,
              total: att.total,
              percent:
                att.total > 0
                  ? Math.round((att.present / att.total) * 1000) / 10
                  : null,
            }
          : null,
      remarks: config.showRemarks ? (remarkByStudent.get(e.studentProfileId) ?? null) : null,
    };
  });

  // Competition ranking ("1224") among students with a complete mark list.
  const ranked = cards
    .filter((c) => c.result !== "INCOMPLETE" && c.percentage != null)
    .sort((a, b) => (b.percentage ?? 0) - (a.percentage ?? 0));
  let lastPct: number | null = null;
  let lastRank = 0;
  ranked.forEach((card, idx) => {
    if (card.percentage !== lastPct) {
      lastRank = idx + 1;
      lastPct = card.percentage;
    }
    card.rank = lastRank;
  });
  for (const card of cards) card.classSize = ranked.length;

  cards.sort((a, b) => {
    const ra = a.student.rollNumber ?? "";
    const rb = b.student.rollNumber ?? "";
    const byRoll = ra.localeCompare(rb, undefined, { numeric: true });
    return byRoll !== 0 ? byRoll : a.student.name.localeCompare(b.student.name);
  });

  const visible = opts.studentProfileId
    ? cards.filter((c) => c.student.id === opts.studentProfileId)
    : cards;

  const address = [
    school.addressLine1,
    school.addressLine2,
    school.city,
    school.state,
    school.postalCode,
  ]
    .filter(Boolean)
    .join(", ");

  return {
    school: {
      name: school.name,
      address,
      phone: school.phone,
      email: school.email,
      logoUrl: school.logoUrl,
      principalName: school.principalName,
    },
    config,
    examination: {
      id: exam.id,
      name: exam.name,
      examDate: exam.examDate.toISOString(),
      academicYear: exam.academicYear.name,
    },
    class: {
      id: klass.id,
      label: formatClassLabel(klass.classLevel, klass.section),
    },
    cards: visible,
  };
}
