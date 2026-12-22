import { prisma } from "../../lib/prisma.js";
import { classLevelSortIndex, formatClassLabel } from "../../lib/class-levels.js";
import { badRequest, notFound } from "../../lib/errors.js";
import {
  isFeeMonthApplicable,
  monthsInRange,
  normalizeFeeAmounts,
} from "./fee.controller.js";

export type DueMonth = {
  key: string;
  label: string;
  feeAmount: number;
  amountDue: number;
};

export type DueEvent = {
  eventFeeId: string;
  name: string;
  amountDue: number;
};

export type StudentDues = {
  studentProfileId: string;
  name: string;
  admissionNumber: string;
  rollNumber: string | null;
  classId: string;
  className: string;
  classLevel: string;
  section: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  guardianEmail: string | null;
  months: DueMonth[];
  events: DueEvent[];
  monthlyTotal: number;
  eventTotal: number;
  total: number;
};

function monthOrdinal(year: number, month: number) {
  return year * 12 + month;
}

async function resolveYear(schoolId: string, academicYearId?: string) {
  if (academicYearId) {
    const year = await prisma.academicYear.findFirst({
      where: { id: academicYearId, schoolId },
    });
    if (!year) throw notFound("Academic year not found");
    return year;
  }
  const current = await prisma.academicYear.findFirst({
    where: { schoolId, isCurrent: true },
  });
  if (!current) throw badRequest("No current academic year set");
  return current;
}

export type DuesOptions = {
  academicYearId?: string;
  classId?: string;
  studentProfileIds?: string[];
  /** Treat dues up to and including this date's month as payable. Defaults to now. */
  asOf?: Date;
};

/**
 * Outstanding monthly and event fees per student for an academic year.
 * Monthly fees count from the admission month up to the current month.
 */
export async function computeStudentDues(
  schoolId: string,
  opts: DuesOptions = {},
): Promise<{
  academicYear: { id: string; name: string };
  students: StudentDues[];
}> {
  const year = await resolveYear(schoolId, opts.academicYearId);
  const asOf = opts.asOf ?? new Date();
  const asOfOrdinal = monthOrdinal(asOf.getUTCFullYear(), asOf.getUTCMonth() + 1);
  const months = monthsInRange(year.startDate, year.endDate).filter(
    (m) => monthOrdinal(m.year, m.month) <= asOfOrdinal,
  );

  const enrollments = await prisma.enrollment.findMany({
    where: {
      schoolId,
      academicYearId: year.id,
      isActive: true,
      studentProfile: {
        isCurrentlyStudying: true,
        ...(opts.studentProfileIds
          ? { id: { in: opts.studentProfileIds } }
          : {}),
      },
      ...(opts.classId ? { classId: opts.classId } : {}),
    },
    include: {
      class: {
        select: { id: true, classLevel: true, section: true, monthlyFee: true },
      },
      studentProfile: {
        select: {
          id: true,
          admissionNumber: true,
          rollNumber: true,
          joiningDate: true,
          guardianName: true,
          guardianPhone: true,
          guardianEmail: true,
          user: { select: { name: true } },
        },
      },
    },
  });

  const studentIds = enrollments.map((e) => e.studentProfileId);

  const [payments, eventFees] = await Promise.all([
    prisma.studentFeePayment.findMany({
      where: {
        schoolId,
        academicYearId: year.id,
        studentProfileId: { in: studentIds },
      },
    }),
    prisma.eventFee.findMany({
      where: { schoolId, academicYearId: year.id, isActive: true },
      include: { classes: { select: { classId: true } } },
    }),
  ]);
  const eventIds = eventFees.map((e) => e.id);
  const eventPayments = eventIds.length
    ? await prisma.eventFeePayment.findMany({
        where: {
          schoolId,
          eventFeeId: { in: eventIds },
          studentProfileId: { in: studentIds },
        },
      })
    : [];

  const paymentByKey = new Map(
    payments.map((p) => [
      `${p.studentProfileId}:${p.year}-${String(p.month).padStart(2, "0")}`,
      p,
    ]),
  );
  const eventPaymentByKey = new Map(
    eventPayments.map((p) => [`${p.eventFeeId}:${p.studentProfileId}`, p]),
  );

  const result: StudentDues[] = [];

  for (const e of enrollments) {
    const monthlyFee = e.class.monthlyFee;
    const joiningDate = e.studentProfile.joiningDate;

    const dueMonths: DueMonth[] = [];
    for (const mo of months) {
      if (!isFeeMonthApplicable(joiningDate, mo.year, mo.month)) continue;
      const hit = paymentByKey.get(
        `${e.studentProfileId}:${mo.year}-${String(mo.month).padStart(2, "0")}`,
      );
      if (hit) {
        const n = normalizeFeeAmounts({
          status: hit.status,
          amountDue: hit.amountDue,
          amountPaid: hit.amountPaid,
          feeHint: monthlyFee,
        });
        if (n.status === "PAID" || n.status === "WAIVED") continue;
        if (n.amountDue > 0) {
          dueMonths.push({
            key: mo.key,
            label: mo.label,
            feeAmount: n.feeAmount,
            amountDue: n.amountDue,
          });
        }
      } else if (monthlyFee && monthlyFee > 0) {
        dueMonths.push({
          key: mo.key,
          label: mo.label,
          feeAmount: monthlyFee,
          amountDue: monthlyFee,
        });
      }
    }

    const dueEvents: DueEvent[] = [];
    for (const ev of eventFees) {
      if (
        ev.scope === "CLASSES" &&
        !ev.classes.some((c) => c.classId === e.classId)
      ) {
        continue;
      }
      const due = ev.dueDate ?? ev.eventDate;
      if (due && due.getTime() > asOf.getTime()) continue;
      if (ev.eventDate && joiningDate && joiningDate > ev.eventDate) continue;
      const hit = eventPaymentByKey.get(`${ev.id}:${e.studentProfileId}`);
      if (hit) {
        if (hit.status === "PAID" || hit.status === "WAIVED") continue;
        if (hit.amountDue > 0) {
          dueEvents.push({
            eventFeeId: ev.id,
            name: ev.name,
            amountDue: hit.amountDue,
          });
        }
      } else if (ev.amount > 0) {
        dueEvents.push({ eventFeeId: ev.id, name: ev.name, amountDue: ev.amount });
      }
    }

    const monthlyTotal = dueMonths.reduce((s, m) => s + m.amountDue, 0);
    const eventTotal = dueEvents.reduce((s, m) => s + m.amountDue, 0);
    if (monthlyTotal + eventTotal <= 0) continue;

    result.push({
      studentProfileId: e.studentProfileId,
      name: e.studentProfile.user.name,
      admissionNumber: e.studentProfile.admissionNumber,
      rollNumber: e.rollNumber ?? e.studentProfile.rollNumber,
      classId: e.classId,
      className: formatClassLabel(e.class.classLevel, e.class.section),
      classLevel: e.class.classLevel,
      section: e.class.section,
      guardianName: e.studentProfile.guardianName,
      guardianPhone: e.studentProfile.guardianPhone,
      guardianEmail: e.studentProfile.guardianEmail,
      months: dueMonths,
      events: dueEvents,
      monthlyTotal,
      eventTotal,
      total: monthlyTotal + eventTotal,
    });
  }

  result.sort((a, b) => {
    const byLevel =
      classLevelSortIndex(a.classLevel) - classLevelSortIndex(b.classLevel);
    if (byLevel !== 0) return byLevel;
    const bySection = (a.section ?? "").localeCompare(b.section ?? "");
    if (bySection !== 0) return bySection;
    return a.name.localeCompare(b.name);
  });

  return {
    academicYear: { id: year.id, name: year.name },
    students: result,
  };
}

export function formatRupees(amount: number): string {
  return `Rs. ${new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 2,
  }).format(amount)}`;
}

/** Short human summary of what is outstanding, used in reminders. */
export function describeDues(d: StudentDues): string {
  const parts: string[] = [];
  if (d.months.length > 0) {
    const labels = d.months.map((m) => m.label);
    const shown = labels.length > 3 ? `${labels.slice(0, 3).join(", ")} +${labels.length - 3} more` : labels.join(", ");
    parts.push(`monthly fee (${shown})`);
  }
  if (d.events.length > 0) {
    parts.push(d.events.map((e) => e.name).join(", "));
  }
  return `${d.name} (${d.className}): ${formatRupees(d.total)} pending for ${parts.join(" and ")}.`;
}
