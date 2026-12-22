import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { buildReportCards } from "./report-card.service.js";

async function assertClassAccess(req: Request, schoolId: string, classId: string) {
  const auth = getAuthUser(req);
  if (auth.role !== "TEACHER") return;
  const klass = await prisma.class.findFirst({
    where: { id: classId, schoolId },
    select: { classTeacherId: true },
  });
  if (!klass) throw notFound("Class not found");
  if (klass.classTeacherId === auth.userId) return;
  const staff = await prisma.staffProfile.findUnique({
    where: { userId: auth.userId },
    select: { id: true },
  });
  const assigned = staff
    ? await prisma.classTeacher.findFirst({
        where: { classId, staffProfileId: staff.id },
      })
    : null;
  if (!assigned) throw forbidden("You are not assigned to this class");
}

export async function getReportCards(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const examinationId =
      typeof req.query.examinationId === "string" ? req.query.examinationId : "";
    const classId = typeof req.query.classId === "string" ? req.query.classId : "";
    const studentProfileId =
      typeof req.query.studentProfileId === "string" && req.query.studentProfileId
        ? req.query.studentProfileId
        : undefined;
    if (!examinationId || !classId) {
      throw badRequest("examinationId and classId are required");
    }
    await assertClassAccess(req, schoolId, classId);

    const bundle = await buildReportCards({
      schoolId,
      examinationId,
      classId,
      studentProfileId,
    });
    res.json(bundle);
  } catch (error) {
    handleControllerError(res, error, "Failed to build report cards");
  }
}

export async function saveReportCardRemarks(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const { examinationId, classId, remarks } = req.body as {
      examinationId?: string;
      classId?: string;
      remarks?: Array<{ studentProfileId: string; remarks: string }>;
    };
    if (!examinationId || !classId || !Array.isArray(remarks)) {
      throw badRequest("examinationId, classId and remarks are required");
    }
    if (remarks.length > 500) throw badRequest("Too many remarks in one request");
    await assertClassAccess(req, schoolId, classId);

    const exam = await prisma.examination.findFirst({
      where: { id: examinationId, schoolId },
      select: { id: true },
    });
    if (!exam) throw notFound("Examination not found");

    // Only students actually enrolled in this class may receive remarks.
    const enrolled = await prisma.enrollment.findMany({
      where: { schoolId, classId, isActive: true },
      select: { studentProfileId: true },
    });
    const allowed = new Set(enrolled.map((e) => e.studentProfileId));

    let saved = 0;
    for (const row of remarks) {
      if (!row?.studentProfileId || !allowed.has(row.studentProfileId)) continue;
      const text = typeof row.remarks === "string" ? row.remarks.trim().slice(0, 500) : "";
      if (!text) {
        await prisma.reportCardRemark.deleteMany({
          where: { examinationId, studentProfileId: row.studentProfileId },
        });
        continue;
      }
      await prisma.reportCardRemark.upsert({
        where: {
          examinationId_studentProfileId: {
            examinationId,
            studentProfileId: row.studentProfileId,
          },
        },
        create: {
          schoolId,
          examinationId,
          studentProfileId: row.studentProfileId,
          remarks: text,
        },
        update: { remarks: text },
      });
      saved += 1;
    }

    await recordAudit(req, {
      action: "UPDATE",
      entity: "report-card-remarks",
      entityId: examinationId,
      summary: `Saved ${saved} report card remarks`,
    });
    res.json({ ok: true, saved });
  } catch (error) {
    handleControllerError(res, error, "Failed to save remarks");
  }
}
