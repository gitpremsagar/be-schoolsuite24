import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { Prisma } from "@prisma/client";
import { recordAudit } from "../../lib/audit.js";
import { config } from "../../lib/config.js";
import { sendMail } from "../../lib/mailer.js";
import { sanitizeReportCardConfig } from "../reports/report-card-config.js";

export async function getMySchool(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const school = await prisma.school.findUnique({
      where: { id: schoolId },
      include: {
        subscription: { include: { plan: true } },
        _count: {
          select: {
            studentProfiles: true,
            staffProfiles: true,
            classes: true,
          },
        },
      },
    });
    if (!school) {
      throw notFound("School not found");
    }
    res.json({ school });
  } catch (error) {
    handleControllerError(res, error, "Failed to fetch school");
  }
}

export async function updateMySchool(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    if (auth.role !== "ADMIN" && auth.role !== "SUPER_ADMIN") {
      throw forbidden();
    }
    const schoolId = requireSchoolId(req);
    const body = req.body as Record<string, unknown>;
    const adminPassword =
      typeof body.adminPassword === "string" ? body.adminPassword : "";

    const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (const key of ["staffWorkStartTime", "staffWorkEndTime"] as const) {
      const value = body[key];
      if (value != null && (typeof value !== "string" || !TIME_RE.test(value))) {
        throw badRequest(`${key} must be a time in HH:mm format`);
      }
    }

    if (!adminPassword) {
      throw badRequest("Admin password is required to update school settings");
    }

    const admin = await prisma.user.findUnique({
      where: { id: auth.userId },
    });
    if (!admin || (admin.schoolId && admin.schoolId !== schoolId)) {
      throw forbidden("Admin not found for this school");
    }

    const valid = await bcrypt.compare(adminPassword, admin.password);
    if (!valid) {
      throw forbidden("Incorrect admin password");
    }

    const school = await prisma.school.update({
      where: { id: schoolId },
      data: {
        ...(typeof body.name === "string" ? { name: body.name } : {}),
        ...(typeof body.code === "string" || body.code === null
          ? { code: body.code as string | null }
          : {}),
        ...(typeof body.email === "string" || body.email === null
          ? { email: body.email as string | null }
          : {}),
        ...(typeof body.phone === "string" || body.phone === null
          ? { phone: body.phone as string | null }
          : {}),
        ...(typeof body.addressLine1 === "string" || body.addressLine1 === null
          ? { addressLine1: body.addressLine1 as string | null }
          : {}),
        ...(typeof body.addressLine2 === "string" || body.addressLine2 === null
          ? { addressLine2: body.addressLine2 as string | null }
          : {}),
        ...(typeof body.city === "string" || body.city === null
          ? { city: body.city as string | null }
          : {}),
        ...(typeof body.state === "string" || body.state === null
          ? { state: body.state as string | null }
          : {}),
        ...(typeof body.country === "string" || body.country === null
          ? { country: body.country as string | null }
          : {}),
        ...(typeof body.postalCode === "string" || body.postalCode === null
          ? { postalCode: body.postalCode as string | null }
          : {}),
        ...(typeof body.logoUrl === "string" || body.logoUrl === null
          ? { logoUrl: body.logoUrl as string | null }
          : {}),
        ...(typeof body.establishedYear === "number" ||
        body.establishedYear === null
          ? { establishedYear: body.establishedYear as number | null }
          : {}),
        ...(typeof body.saturdayIsWorkingDay === "boolean"
          ? { saturdayIsWorkingDay: body.saturdayIsWorkingDay }
          : {}),
        ...(typeof body.staffWorkStartTime === "string" ||
        body.staffWorkStartTime === null
          ? { staffWorkStartTime: body.staffWorkStartTime as string | null }
          : {}),
        ...(typeof body.staffWorkEndTime === "string" ||
        body.staffWorkEndTime === null
          ? { staffWorkEndTime: body.staffWorkEndTime as string | null }
          : {}),
        ...(typeof body.principalName === "string" || body.principalName === null
          ? { principalName: (body.principalName as string | null) || null }
          : {}),
        ...(typeof body.receiptFooter === "string" || body.receiptFooter === null
          ? { receiptFooter: (body.receiptFooter as string | null) || null }
          : {}),
        ...(body.feeReminderDay === null ||
        (typeof body.feeReminderDay === "number" &&
          Number.isInteger(body.feeReminderDay) &&
          body.feeReminderDay >= 1 &&
          body.feeReminderDay <= 28)
          ? { feeReminderDay: body.feeReminderDay as number | null }
          : {}),
        ...(body.reportCardConfig === null ||
        (body.reportCardConfig &&
          typeof body.reportCardConfig === "object" &&
          !Array.isArray(body.reportCardConfig))
          ? {
              reportCardConfig:
                body.reportCardConfig === null
                  ? null
                  : (sanitizeReportCardConfig(
                      body.reportCardConfig as Record<string, unknown>,
                    ) as Prisma.InputJsonValue),
            }
          : {}),
      },
    });

    await recordAudit(req, {
      action: "UPDATE",
      entity: "school-settings",
      entityId: schoolId,
      summary: "School settings updated",
    });

    res.json({ school });
  } catch (error) {
    handleControllerError(res, error, "Failed to update school");
  }
}

export async function getSchoolDashboard(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);

    const [
      students,
      staff,
      classes,
      studentAttendanceToday,
      staffAttendanceToday,
      subscription,
    ] = await Promise.all([
      prisma.studentProfile.count({ where: { schoolId } }),
      prisma.staffProfile.count({ where: { schoolId } }),
      prisma.class.count({ where: { schoolId } }),
      prisma.studentAttendance.count({
        where: { schoolId, date: todayStart },
      }),
      prisma.staffAttendance.count({
        where: { schoolId, date: todayStart },
      }),
      prisma.schoolSubscription.findUnique({
        where: { schoolId },
        include: { plan: true },
      }),
    ]);

    const activeEnrollments = await prisma.enrollment.count({
      where: { schoolId, isActive: true },
    });

    res.json({
      students,
      staff,
      classes,
      studentAttendanceToday,
      staffAttendanceToday,
      activeEnrollments,
      subscription,
      dueAmount: (subscription?.pricePerStudent ?? 0) * activeEnrollments,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load dashboard");
  }
}

void badRequest;

type OnboardingStep = {
  key: string;
  label: string;
  description: string;
  done: boolean;
  count: number | null;
  href: string;
};

/** Setup checklist shown on the admin dashboard for newly created schools. */
export async function getOnboarding(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const [
      school,
      currentYear,
      classes,
      classesWithFee,
      subjects,
      students,
      staff,
      timetableSlots,
      parentLinks,
      holidays,
    ] = await Promise.all([
      prisma.school.findUnique({
        where: { id: schoolId },
        select: { logoUrl: true, principalName: true, phone: true, addressLine1: true },
      }),
      prisma.academicYear.findFirst({ where: { schoolId, isCurrent: true } }),
      prisma.class.count({ where: { schoolId } }),
      prisma.class.count({ where: { schoolId, monthlyFee: { gt: 0 } } }),
      prisma.subject.count({ where: { schoolId } }),
      prisma.studentProfile.count({ where: { schoolId } }),
      prisma.staffProfile.count({ where: { schoolId, staffType: { not: "ADMIN" } } }),
      prisma.classTimetableSlot.count({ where: { schoolId } }),
      prisma.parentStudent.count({ where: { schoolId } }),
      prisma.schoolHoliday.count({ where: { schoolId } }),
    ]);

    const steps: OnboardingStep[] = [
      {
        key: "profile",
        label: "Complete the school profile",
        description: "Address, phone, logo and principal name appear on receipts and report cards.",
        done: Boolean(school?.phone && school?.addressLine1 && school?.principalName),
        count: null,
        href: "/dashboard/school/settings",
      },
      {
        key: "academic-year",
        label: "Set the current academic year",
        description: "Classes, fees and attendance all belong to an academic year.",
        done: Boolean(currentYear),
        count: currentYear ? 1 : 0,
        href: "/dashboard/school/academic-years",
      },
      {
        key: "classes",
        label: "Create classes and sections",
        description: "Add each class with its section for the current year.",
        done: classes > 0,
        count: classes,
        href: "/dashboard/school/classes",
      },
      {
        key: "subjects",
        label: "Add subjects",
        description: "Subjects are used for timetables, exams and chapters.",
        done: subjects > 0,
        count: subjects,
        href: "/dashboard/school/subjects",
      },
      {
        key: "staff",
        label: "Add teachers and staff",
        description: "Import a spreadsheet or add people one by one.",
        done: staff > 0,
        count: staff,
        href: "/dashboard/school/staff",
      },
      {
        key: "students",
        label: "Add students",
        description: "Import your student list from Excel in a few minutes.",
        done: students > 0,
        count: students,
        href: "/dashboard/school/students",
      },
      {
        key: "fees",
        label: "Set monthly fees per class",
        description: "Fee dues, receipts and reminders need a monthly fee on each class.",
        done: classes > 0 && classesWithFee === classes,
        count: classesWithFee,
        href: "/dashboard/school/classes",
      },
      {
        key: "timetable",
        label: "Build class timetables",
        description: "Parents and students see the weekly timetable in their portal.",
        done: timetableSlots > 0,
        count: timetableSlots,
        href: "/dashboard/school/classes",
      },
      {
        key: "holidays",
        label: "Declare upcoming holidays",
        description: "Holidays are excluded from attendance and notify families.",
        done: holidays > 0,
        count: holidays,
        href: "/dashboard/school/attendance/holidays",
      },
      {
        key: "parents",
        label: "Invite parents to the portal",
        description: "Create parent logins so families get notices, results and dues alerts.",
        done: parentLinks > 0,
        count: parentLinks,
        href: "/dashboard/school/parents",
      },
    ];

    const completed = steps.filter((s) => s.done).length;
    res.json({ steps, completed, total: steps.length });
  } catch (error) {
    handleControllerError(res, error, "Failed to load onboarding checklist");
  }
}

/**
 * Ask the platform to delete the school's data. Requires the admin's password and is
 * only recorded (audit log + email to support); deletion itself is a manual, verified
 * process described on the data-deletion page.
 */
export async function requestDataDeletion(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const { password, reason } = req.body as { password?: string; reason?: string };
    if (!password) throw badRequest("Your password is required to request deletion");

    const [admin, school] = await Promise.all([
      prisma.user.findUnique({ where: { id: auth.userId } }),
      prisma.school.findUnique({ where: { id: schoolId }, select: { name: true, ownerId: true } }),
    ]);
    if (!admin || !school) throw notFound("School not found");
    if (school.ownerId !== admin.id) {
      throw forbidden("Only the school owner can request data deletion");
    }
    if (!(await bcrypt.compare(password, admin.password))) {
      throw forbidden("Incorrect password");
    }

    await recordAudit(req, {
      action: "DELETION_REQUEST",
      entity: "school",
      entityId: schoolId,
      summary: "School data deletion requested",
      meta: { reason: typeof reason === "string" ? reason.slice(0, 500) : null },
    });

    if (config.supportEmail) {
      await sendMail({
        to: config.supportEmail,
        subject: `Data deletion request: ${school.name}`,
        text: [
          `School: ${school.name} (${schoolId})`,
          `Requested by: ${admin.name} <${admin.email}>`,
          `Reason: ${typeof reason === "string" && reason ? reason : "(none given)"}`,
        ].join("\n"),
      }).catch((error) => console.error("Failed to email deletion request", error));
    }

    res.status(202).json({
      ok: true,
      message:
        "Your request has been recorded. The platform team will contact the school owner to verify it before any data is deleted.",
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to record deletion request");
  }
}
