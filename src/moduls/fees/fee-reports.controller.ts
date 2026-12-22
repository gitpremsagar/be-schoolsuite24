import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { badRequest } from "../../lib/errors.js";
import { isRateLimited } from "../../lib/rate-limit.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import {
  notifyUsers,
  recipientsForStudents,
} from "../notifications/notification.service.js";
import { computeStudentDues, describeDues } from "./fee-dues.js";
import { buildEventFeeReceipt, buildStudentFeeReceipt } from "./fee-receipts.js";

/** Students with outstanding fees. Filter by class, minimum amount, or academic year. */
export async function getDefaulters(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const academicYearId =
      typeof req.query.academicYearId === "string" && req.query.academicYearId
        ? req.query.academicYearId
        : undefined;
    const classId =
      typeof req.query.classId === "string" && req.query.classId
        ? req.query.classId
        : undefined;
    const minDue = Number(req.query.minDue);

    const { academicYear, students } = await computeStudentDues(schoolId, {
      academicYearId,
      classId,
    });
    const filtered = Number.isFinite(minDue) && minDue > 0
      ? students.filter((s) => s.total >= minDue)
      : students;

    res.json({
      academicYear,
      students: filtered,
      summary: {
        count: filtered.length,
        totalDue: filtered.reduce((s, d) => s + d.total, 0),
      },
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load defaulters");
  }
}

/**
 * Send a fee reminder notification to the parents of students with dues.
 * Body: { studentProfileIds?: string[], classId?: string, academicYearId?: string }
 */
export async function sendFeeReminders(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    if (isRateLimited(`fee-remind:${schoolId}`, 6, 10 * 60 * 1000)) {
      res.status(429).json({
        error: "Too many reminder batches. Please wait a few minutes.",
      });
      return;
    }
    const { studentProfileIds, classId, academicYearId } = req.body as {
      studentProfileIds?: string[];
      classId?: string;
      academicYearId?: string;
    };
    if (
      studentProfileIds !== undefined &&
      (!Array.isArray(studentProfileIds) || studentProfileIds.length === 0)
    ) {
      throw badRequest("studentProfileIds must be a non-empty array");
    }

    const { students } = await computeStudentDues(schoolId, {
      academicYearId,
      classId,
      studentProfileIds,
    });
    const summary = await dispatchFeeReminders(schoolId, students);

    await recordAudit(req, {
      action: "NOTIFY",
      entity: "fee-reminder",
      summary: `Fee reminders sent for ${summary.students} students`,
      meta: summary,
    });
    res.json(summary);
  } catch (error) {
    handleControllerError(res, error, "Failed to send fee reminders");
  }
}

export async function dispatchFeeReminders(
  schoolId: string,
  students: Awaited<ReturnType<typeof computeStudentDues>>["students"],
) {
  const recipients = await recipientsForStudents(
    students.map((s) => s.studentProfileId),
  );
  let notifiedUsers = 0;
  let withoutParentAccount = 0;

  for (const s of students) {
    const userIds = recipients.get(s.studentProfileId) ?? [];
    if (userIds.length === 0) {
      withoutParentAccount += 1;
      continue;
    }
    notifiedUsers += userIds.length;
    await notifyUsers({
      schoolId,
      userIds,
      type: "FEE_DUE",
      title: "Fee reminder",
      body: describeDues(s),
      link: "{home}/fees",
    });
  }
  return {
    students: students.length,
    notifiedUsers,
    withoutParentAccount,
  };
}

/** Assign (once) and return the printable receipt for a monthly fee payment. */
export async function getStudentFeeReceipt(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const receipt = await buildStudentFeeReceipt(schoolId, param(req, "paymentId"));
    res.json({ receipt });
  } catch (error) {
    handleControllerError(res, error, "Failed to build receipt");
  }
}

export async function getEventFeeReceipt(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const receipt = await buildEventFeeReceipt(schoolId, param(req, "paymentId"));
    res.json({ receipt });
  } catch (error) {
    handleControllerError(res, error, "Failed to build receipt");
  }
}

void prisma;
