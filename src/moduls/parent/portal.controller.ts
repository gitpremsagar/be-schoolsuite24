import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { toUtcDay, utcDayKey, utcMonthRange } from "../../lib/dates.js";
import {
  listDeclaredHolidayKeys,
  listHolidayKeysForMonth,
} from "../../lib/holidays.js";
import { getAuthUser } from "../../middleware/auth.js";
import { param } from "../../lib/params.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { computeStudentDues } from "../fees/fee-dues.js";
import {
  buildEventFeeReceipt,
  buildStudentFeeReceipt,
} from "../fees/fee-receipts.js";
import { buildReportCards } from "../reports/report-card.service.js";
import { normalizeFeeAmounts } from "../fees/fee.controller.js";
import { monthsInRange } from "../fees/fee.controller.js";

type Child = {
  id: string;
  schoolId: string;
  userId: string;
  name: string;
  admissionNumber: string;
  rollNumber: string | null;
  relation: string | null;
  classId: string | null;
  classLabel: string | null;
  academicYearId: string | null;
  academicYearName: string | null;
};

async function childrenOf(req: Request): Promise<Child[]> {
  const auth = getAuthUser(req);
  const include = {
    user: { select: { name: true } },
    enrollments: {
      where: { isActive: true },
      include: {
        class: { select: { id: true, classLevel: true, section: true } },
        academicYear: { select: { id: true, name: true, isCurrent: true } },
      },
    },
  } as const;

  let rows: Array<{
    profile: Awaited<ReturnType<typeof prisma.studentProfile.findFirst<{ include: typeof include }>>>;
    relation: string | null;
  }> = [];

  if (auth.role === "PARENT") {
    const links = await prisma.parentStudent.findMany({
      where: { parentUserId: auth.userId },
      include: { studentProfile: { include } },
      orderBy: { createdAt: "asc" },
    });
    rows = links.map((l) => ({ profile: l.studentProfile, relation: l.relation }));
  } else if (auth.role === "STUDENT") {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId: auth.userId },
      include,
    });
    rows = profile ? [{ profile, relation: null }] : [];
  } else {
    throw forbidden();
  }

  return rows
    .filter((r) => r.profile != null)
    .map(({ profile, relation }) => {
      const p = profile!;
      const current =
        p.enrollments.find((e) => e.academicYear.isCurrent) ?? p.enrollments[0];
      return {
        id: p.id,
        schoolId: p.schoolId,
        userId: p.userId,
        name: p.user.name,
        admissionNumber: p.admissionNumber,
        rollNumber: current?.rollNumber ?? p.rollNumber,
        relation,
        classId: current?.classId ?? null,
        classLabel: current
          ? formatClassLabel(current.class.classLevel, current.class.section)
          : null,
        academicYearId: current?.academicYearId ?? null,
        academicYearName: current?.academicYear.name ?? null,
      };
    });
}

async function requireChild(req: Request): Promise<Child> {
  const id = param(req, "id");
  const children = await childrenOf(req);
  const child = children.find((c) => c.id === id);
  if (!child) throw forbidden("This student is not linked to your account");
  const auth = getAuthUser(req);
  if (auth.schoolId && auth.schoolId !== child.schoolId) {
    throw forbidden();
  }
  return child;
}

export async function listChildren(req: Request, res: Response) {
  try {
    const children = await childrenOf(req);
    res.json({
      children: children.map((c) => ({
        id: c.id,
        name: c.name,
        admissionNumber: c.admissionNumber,
        rollNumber: c.rollNumber,
        relation: c.relation,
        classId: c.classId,
        classLabel: c.classLabel,
        academicYearName: c.academicYearName,
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load students");
  }
}

export async function getChildOverview(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    const { start, end } = utcMonthRange(year, month);

    const [monthRecords, yearGroups, dues, latestSheet, homeworkCount] =
      await Promise.all([
        prisma.studentAttendance.findMany({
          where: {
            studentProfileId: child.id,
            date: { gte: start, lte: end },
          },
          select: { status: true },
        }),
        child.academicYearId
          ? prisma.studentAttendance.groupBy({
              by: ["status"],
              where: {
                studentProfileId: child.id,
                academicYearId: child.academicYearId,
              },
              _count: { _all: true },
            })
          : Promise.resolve([]),
        child.academicYearId
          ? computeStudentDues(child.schoolId, {
              academicYearId: child.academicYearId,
              studentProfileIds: [child.id],
            }).catch(() => null)
          : Promise.resolve(null),
        prisma.markSheet.findFirst({
          where: { studentProfileId: child.id, isPublished: true },
          orderBy: { publishedAt: "desc" },
          select: {
            examination: { select: { id: true, name: true } },
          },
        }),
        child.classId
          ? prisma.homework.count({
              where: {
                schoolId: child.schoolId,
                classId: child.classId,
                createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
              },
            })
          : Promise.resolve(0),
      ]);

    const present = monthRecords.filter((r) => r.status === "PRESENT").length;
    const absent = monthRecords.filter((r) => r.status === "ABSENT").length;
    const yPresent = yearGroups.find((g) => g.status === "PRESENT")?._count._all ?? 0;
    const yAbsent = yearGroups.find((g) => g.status === "ABSENT")?._count._all ?? 0;

    const due = dues?.students[0] ?? null;

    res.json({
      child,
      attendance: {
        month: { present, absent },
        year: {
          present: yPresent,
          absent: yAbsent,
          percent:
            yPresent + yAbsent > 0
              ? Math.round((yPresent / (yPresent + yAbsent)) * 1000) / 10
              : null,
        },
      },
      fees: {
        totalDue: due?.total ?? 0,
        monthsDue: due?.months.length ?? 0,
        eventsDue: due?.events.length ?? 0,
      },
      latestResult: latestSheet?.examination ?? null,
      homeworkThisWeek: homeworkCount,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load overview");
  }
}

export async function getChildAttendance(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    const now = new Date();
    const year = Number(req.query.year) || now.getUTCFullYear();
    const month = Number(req.query.month) || now.getUTCMonth() + 1;
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      throw badRequest("Invalid year or month");
    }
    const { start, end, daysInMonth } = utcMonthRange(year, month);

    const [records, holidayKeys, declared] = await Promise.all([
      prisma.studentAttendance.findMany({
        where: { studentProfileId: child.id, date: { gte: start, lte: end } },
        select: { date: true, status: true, notes: true },
      }),
      listHolidayKeysForMonth(child.schoolId, year, month),
      listDeclaredHolidayKeys(child.schoolId, year, month),
    ]);
    const byDay = new Map(records.map((r) => [utcDayKey(r.date), r]));
    const holidaySet = new Set(holidayKeys);

    const days = Array.from({ length: daysInMonth }, (_, i) => {
      const d = new Date(Date.UTC(year, month - 1, i + 1));
      const key = utcDayKey(d);
      const rec = byDay.get(key);
      return {
        date: key,
        day: i + 1,
        weekday: d.getUTCDay(),
        isHoliday: holidaySet.has(key),
        holidayName: declared.get(key)?.name ?? null,
        status: rec?.status ?? null,
        notes: rec?.notes ?? null,
      };
    });
    const present = days.filter((d) => d.status === "PRESENT").length;
    const absent = days.filter((d) => d.status === "ABSENT").length;

    res.json({
      year,
      month,
      days,
      summary: {
        present,
        absent,
        percent:
          present + absent > 0
            ? Math.round((present / (present + absent)) * 1000) / 10
            : null,
      },
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load attendance");
  }
}

export async function getChildFees(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    if (!child.academicYearId || !child.classId) {
      res.json({ academicYear: null, months: [], events: [], totals: { due: 0, paid: 0 } });
      return;
    }

    const [year, klass, profile, payments, eventFees] = await Promise.all([
      prisma.academicYear.findUnique({ where: { id: child.academicYearId } }),
      prisma.class.findUnique({
        where: { id: child.classId },
        select: { monthlyFee: true },
      }),
      prisma.studentProfile.findUnique({
        where: { id: child.id },
        select: { joiningDate: true },
      }),
      prisma.studentFeePayment.findMany({
        where: { studentProfileId: child.id, academicYearId: child.academicYearId },
      }),
      prisma.eventFee.findMany({
        where: {
          schoolId: child.schoolId,
          academicYearId: child.academicYearId,
          isActive: true,
        },
        include: { classes: { select: { classId: true } } },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    if (!year) throw notFound("Academic year not found");

    const monthlyFee = klass?.monthlyFee ?? null;
    const joining = profile?.joiningDate ?? null;
    const now = new Date();
    const nowOrd = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;

    const payByKey = new Map(
      payments.map((p) => [`${p.year}-${String(p.month).padStart(2, "0")}`, p]),
    );

    const months = monthsInRange(year.startDate, year.endDate)
      .filter((m) => {
        if (!joining) return true;
        return m.year * 12 + m.month >= joining.getUTCFullYear() * 12 + joining.getUTCMonth() + 1;
      })
      .map((m) => {
        const hit = payByKey.get(m.key);
        const feeAmount = monthlyFee ?? 0;
        if (hit) {
          const n = normalizeFeeAmounts({
            status: hit.status,
            amountDue: hit.amountDue,
            amountPaid: hit.amountPaid,
            feeHint: monthlyFee,
          });
          return {
            key: m.key,
            label: m.label,
            status: n.status,
            feeAmount: n.feeAmount,
            amountPaid: n.amountPaid,
            amountDue: n.amountDue,
            paidAt: hit.paidAt ? hit.paidAt.toISOString() : null,
            paymentId: hit.id,
            receiptAvailable: n.amountPaid > 0,
            isFuture: m.year * 12 + m.month > nowOrd,
          };
        }
        return {
          key: m.key,
          label: m.label,
          status: "UNPAID" as const,
          feeAmount,
          amountPaid: 0,
          amountDue: feeAmount,
          paidAt: null,
          paymentId: null,
          receiptAvailable: false,
          isFuture: m.year * 12 + m.month > nowOrd,
        };
      });

    const eventPayments = eventFees.length
      ? await prisma.eventFeePayment.findMany({
          where: {
            studentProfileId: child.id,
            eventFeeId: { in: eventFees.map((e) => e.id) },
          },
        })
      : [];
    const epByEvent = new Map(eventPayments.map((p) => [p.eventFeeId, p]));
    const events = eventFees
      .filter(
        (e) =>
          e.scope === "SCHOOL" ||
          e.classes.some((c) => c.classId === child.classId),
      )
      .map((e) => {
        const hit = epByEvent.get(e.id);
        return {
          eventFeeId: e.id,
          name: e.name,
          description: e.description,
          eventDate: e.eventDate ? e.eventDate.toISOString() : null,
          dueDate: e.dueDate ? e.dueDate.toISOString() : null,
          status: hit?.status ?? "UNPAID",
          feeAmount: e.amount,
          amountPaid: hit?.amountPaid ?? 0,
          amountDue: hit ? hit.amountDue : e.amount,
          paidAt: hit?.paidAt ? hit.paidAt.toISOString() : null,
          paymentId: hit?.id ?? null,
          receiptAvailable: (hit?.amountPaid ?? 0) > 0,
        };
      });

    const dueMonths = months.filter(
      (m) => !m.isFuture && m.status !== "PAID" && m.status !== "WAIVED",
    );
    const totals = {
      due:
        dueMonths.reduce((s, m) => s + m.amountDue, 0) +
        events
          .filter((e) => e.status !== "PAID" && e.status !== "WAIVED")
          .reduce((s, e) => s + e.amountDue, 0),
      paid:
        months.reduce((s, m) => s + m.amountPaid, 0) +
        events.reduce((s, e) => s + e.amountPaid, 0),
    };

    res.json({
      academicYear: { id: year.id, name: year.name },
      months,
      events,
      totals,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load fees");
  }
}

export async function getChildReceipt(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    const kind = param(req, "kind");
    const paymentId = param(req, "paymentId");
    if (kind !== "monthly" && kind !== "event") {
      throw badRequest("kind must be monthly or event");
    }
    const receipt =
      kind === "monthly"
        ? await buildStudentFeeReceipt(child.schoolId, paymentId, {
            studentProfileId: child.id,
          })
        : await buildEventFeeReceipt(child.schoolId, paymentId, {
            studentProfileId: child.id,
          });
    res.json({ receipt });
  } catch (error) {
    handleControllerError(res, error, "Failed to load receipt");
  }
}

export async function getChildResults(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    const sheets = await prisma.markSheet.findMany({
      where: { studentProfileId: child.id, isPublished: true },
      include: {
        examination: {
          select: {
            id: true,
            name: true,
            examDate: true,
            academicYear: { select: { name: true } },
          },
        },
        subject: { select: { id: true, name: true } },
        paper: { select: { maxMarks: true } },
      },
    });

    const byExam = new Map<
      string,
      {
        examination: { id: string; name: string; examDate: Date; academicYear: string };
        classId: string;
        subjects: Array<{
          subjectId: string;
          name: string;
          marksObtained: number | null;
          maxMarks: number;
        }>;
      }
    >();
    for (const s of sheets) {
      const group = byExam.get(s.examinationId) ?? {
        examination: {
          id: s.examination.id,
          name: s.examination.name,
          examDate: s.examination.examDate,
          academicYear: s.examination.academicYear.name,
        },
        classId: s.classId,
        subjects: [],
      };
      group.subjects.push({
        subjectId: s.subject.id,
        name: s.subject.name,
        marksObtained: s.marksObtained,
        maxMarks: s.paper.maxMarks,
      });
      byExam.set(s.examinationId, group);
    }

    const exams = [...byExam.values()]
      .map((g) => {
        const subjects = g.subjects.sort((a, b) => a.name.localeCompare(b.name));
        const scored = subjects.filter((s) => s.marksObtained != null);
        const total = scored.reduce((x, s) => x + (s.marksObtained ?? 0), 0);
        const max = scored.reduce((x, s) => x + s.maxMarks, 0);
        return {
          ...g,
          subjects,
          totalObtained: total,
          totalMax: max,
          percentage: max > 0 ? Math.round((total / max) * 10000) / 100 : null,
        };
      })
      .sort(
        (a, b) =>
          new Date(b.examination.examDate).getTime() -
          new Date(a.examination.examDate).getTime(),
      );

    res.json({ exams });
  } catch (error) {
    handleControllerError(res, error, "Failed to load results");
  }
}

export async function getChildReportCard(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    const examinationId =
      typeof req.query.examinationId === "string" ? req.query.examinationId : "";
    if (!examinationId) throw badRequest("examinationId is required");

    const sheet = await prisma.markSheet.findFirst({
      where: {
        studentProfileId: child.id,
        examinationId,
        isPublished: true,
      },
      select: { classId: true },
    });
    if (!sheet) throw notFound("No published result for this examination");

    const bundle = await buildReportCards({
      schoolId: child.schoolId,
      examinationId,
      classId: sheet.classId,
      studentProfileId: child.id,
      onlyPublished: true,
    });
    res.json(bundle);
  } catch (error) {
    handleControllerError(res, error, "Failed to load report card");
  }
}

export async function getChildTimetable(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    if (!child.classId) {
      res.json({ periodCount: 0, recessAfter: [], saturdayIsWorkingDay: true, slots: [] });
      return;
    }
    const [klass, school] = await Promise.all([
      prisma.class.findUnique({
        where: { id: child.classId },
        include: {
          timetableSlots: {
            include: { subject: { select: { id: true, name: true } } },
            orderBy: [{ dayOfWeek: "asc" }, { periodIndex: "asc" }],
          },
          classSubjects: {
            include: {
              staffProfile: { include: { user: { select: { name: true } } } },
            },
          },
        },
      }),
      prisma.school.findUnique({
        where: { id: child.schoolId },
        select: { saturdayIsWorkingDay: true },
      }),
    ]);
    if (!klass) throw notFound("Class not found");
    const teacherBySubject = new Map(
      klass.classSubjects.map((cs) => [cs.subjectId, cs.staffProfile?.user.name ?? null]),
    );
    res.json({
      periodCount: klass.periodCount,
      recessAfter: klass.recessAfter,
      saturdayIsWorkingDay: school?.saturdayIsWorkingDay !== false,
      slots: klass.timetableSlots.map((s) => ({
        dayOfWeek: s.dayOfWeek,
        periodIndex: s.periodIndex,
        subject: s.subject.name,
        teacher: teacherBySubject.get(s.subjectId) ?? null,
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load timetable");
  }
}

export async function getChildHomework(req: Request, res: Response) {
  try {
    const child = await requireChild(req);
    if (!child.classId) {
      res.json({ items: [] });
      return;
    }
    const items = await prisma.homework.findMany({
      where: { schoolId: child.schoolId, classId: child.classId },
      orderBy: { createdAt: "desc" },
      take: 60,
    });
    const subjectIds = [
      ...new Set(items.map((i) => i.subjectId).filter((v): v is string => !!v)),
    ];
    const subjects = subjectIds.length
      ? await prisma.subject.findMany({
          where: { id: { in: subjectIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameById = new Map(subjects.map((s) => [s.id, s.name]));
    res.json({
      items: items.map((i) => ({
        id: i.id,
        kind: i.kind,
        title: i.title,
        description: i.description,
        dueDate: i.dueDate ? i.dueDate.toISOString() : null,
        subject: i.subjectId ? (nameById.get(i.subjectId) ?? null) : null,
        postedBy: i.createdByName,
        createdAt: i.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load homework");
  }
}

export async function getPortalHolidays(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    if (!auth.schoolId) throw forbidden();
    const now = new Date();
    const from = toUtcDay(now);
    const to = new Date(from);
    to.setUTCDate(to.getUTCDate() + 120);
    const rows = await prisma.schoolHoliday.findMany({
      where: { schoolId: auth.schoolId, date: { gte: from, lte: to } },
      orderBy: { date: "asc" },
    });
    res.json({
      holidays: rows.map((h) => ({
        id: h.id,
        date: utcDayKey(h.date),
        name: h.name,
        notes: h.notes,
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load holidays");
  }
}
