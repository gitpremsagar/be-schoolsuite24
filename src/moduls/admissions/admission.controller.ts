import type { Request, Response } from "express";
import type { AdmissionStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { nextSequence } from "../../lib/counter.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { createOneStudent } from "../students/student.controller.js";
import { ensureParentAccount } from "../parent/parent-admin.controller.js";

const STATUSES: AdmissionStatus[] = [
  "ENQUIRY",
  "APPLIED",
  "ACCEPTED",
  "ENROLLED",
  "REJECTED",
];

function isStatus(value: unknown): value is AdmissionStatus {
  return typeof value === "string" && (STATUSES as string[]).includes(value);
}

function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

export type AdmissionFields = {
  studentName: string;
  dateOfBirth: Date | null;
  gender: string | null;
  appliedClassLevel: string | null;
  previousSchool: string | null;
  fatherName: string | null;
  motherName: string | null;
  guardianName: string | null;
  guardianPhone: string | null;
  guardianEmail: string | null;
  address: string | null;
  notes: string | null;
};

/** Parse and sanitize applicant fields shared by the admin and the public form. */
export function parseAdmissionFields(body: Record<string, unknown>): AdmissionFields {
  const studentName = text(body.studentName, 120);
  if (!studentName) throw badRequest("Student name is required");

  let dateOfBirth: Date | null = null;
  if (typeof body.dateOfBirth === "string" && body.dateOfBirth) {
    dateOfBirth = new Date(body.dateOfBirth);
    if (Number.isNaN(dateOfBirth.getTime())) throw badRequest("Invalid date of birth");
  }
  const guardianEmail = text(body.guardianEmail, 120);
  if (guardianEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guardianEmail)) {
    throw badRequest("Invalid guardian email");
  }
  return {
    studentName,
    dateOfBirth,
    gender: text(body.gender, 20),
    appliedClassLevel: text(body.appliedClassLevel, 40),
    previousSchool: text(body.previousSchool, 160),
    fatherName: text(body.fatherName, 120),
    motherName: text(body.motherName, 120),
    guardianName: text(body.guardianName, 120),
    guardianPhone: text(body.guardianPhone, 30),
    guardianEmail,
    address: text(body.address, 400),
    notes: text(body.notes, 1000),
  };
}

export async function listAdmissions(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const status = isStatus(req.query.status) ? req.query.status : undefined;
    const admissions = await prisma.admission.findMany({
      where: { schoolId, ...(status ? { status } : {}) },
      orderBy: { createdAt: "desc" },
      take: 300,
    });
    const counts = await prisma.admission.groupBy({
      by: ["status"],
      where: { schoolId },
      _count: { _all: true },
    });
    res.json({
      admissions,
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load admissions");
  }
}

export async function createAdmission(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const body = req.body as Record<string, unknown>;
    const fields = parseAdmissionFields(body);
    const status = isStatus(body.status) && body.status !== "ENROLLED" ? body.status : "ENQUIRY";
    const admission = await prisma.admission.create({
      data: { schoolId, status, source: "ADMIN", ...fields },
    });
    await recordAudit(req, {
      action: "CREATE",
      entity: "admission",
      entityId: admission.id,
      summary: `${status}: ${admission.studentName}`,
    });
    res.status(201).json({ admission });
  } catch (error) {
    handleControllerError(res, error, "Failed to create admission");
  }
}

export async function updateAdmission(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const existing = await prisma.admission.findFirst({ where: { id, schoolId } });
    if (!existing) throw notFound("Admission not found");
    if (existing.status === "ENROLLED") {
      throw badRequest("This applicant is already enrolled");
    }

    const body = req.body as Record<string, unknown>;
    const merged = parseAdmissionFields({
      ...existing,
      ...body,
      dateOfBirth:
        body.dateOfBirth !== undefined ? body.dateOfBirth : existing.dateOfBirth?.toISOString(),
    });
    if (body.status !== undefined && (!isStatus(body.status) || body.status === "ENROLLED")) {
      throw badRequest("Use the enroll action to enroll an applicant");
    }

    const admission = await prisma.admission.update({
      where: { id },
      data: {
        ...merged,
        ...(isStatus(body.status) ? { status: body.status } : {}),
      },
    });
    await recordAudit(req, {
      action: "UPDATE",
      entity: "admission",
      entityId: id,
      summary: `${admission.studentName}: ${admission.status}`,
    });
    res.json({ admission });
  } catch (error) {
    handleControllerError(res, error, "Failed to update admission");
  }
}

export async function deleteAdmission(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const existing = await prisma.admission.findFirst({ where: { id, schoolId } });
    if (!existing) throw notFound("Admission not found");
    if (existing.status === "ENROLLED") {
      throw badRequest("Enrolled applicants cannot be deleted");
    }
    await prisma.admission.delete({ where: { id } });
    await recordAudit(req, {
      action: "DELETE",
      entity: "admission",
      entityId: id,
      summary: existing.studentName,
    });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to delete admission");
  }
}

/**
 * Convert an applicant into an enrolled student (User + StudentProfile + Enrollment)
 * and, optionally, create the parent login from the guardian contact.
 */
export async function enrollAdmission(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const { classId, academicYearId, admissionNumber, rollNumber, createParentAccount } =
      req.body as {
        classId?: string;
        academicYearId?: string;
        admissionNumber?: string;
        rollNumber?: string;
        createParentAccount?: boolean;
      };
    if (!classId || !academicYearId) {
      throw badRequest("classId and academicYearId are required");
    }

    const admission = await prisma.admission.findFirst({ where: { id, schoolId } });
    if (!admission) throw notFound("Admission not found");
    if (admission.status === "ENROLLED") throw conflict("Already enrolled");
    if (admission.status === "REJECTED") {
      throw badRequest("Rejected applicants cannot be enrolled. Change the status first.");
    }

    let finalAdmissionNumber = admissionNumber?.trim();
    if (!finalAdmissionNumber) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const seq = await nextSequence(schoolId, "admission");
        const candidate = `ADM${String(seq).padStart(4, "0")}`;
        const taken = await prisma.studentProfile.findFirst({
          where: { schoolId, admissionNumber: candidate },
          select: { id: true },
        });
        if (!taken) {
          finalAdmissionNumber = candidate;
          break;
        }
      }
      if (!finalAdmissionNumber) throw conflict("Could not allocate an admission number");
    }

    const created = (await createOneStudent(schoolId, {
      name: admission.studentName,
      admissionNumber: finalAdmissionNumber,
      rollNumber,
      dateOfBirth: admission.dateOfBirth?.toISOString(),
      gender: admission.gender ?? undefined,
      fatherName: admission.fatherName ?? undefined,
      motherName: admission.motherName ?? undefined,
      guardianName: admission.guardianName ?? undefined,
      guardianPhone: admission.guardianPhone ?? undefined,
      guardianEmail: admission.guardianEmail ?? undefined,
      currentAddress: admission.address ?? undefined,
      permanentAddress: admission.address ?? undefined,
      joiningDate: new Date().toISOString(),
      classId,
      academicYearId,
    }))!;

    await prisma.admission.update({
      where: { id },
      data: { status: "ENROLLED", studentProfileId: created.profile.id },
    });

    let parent: { loginId: string; password: string | null; created: boolean } | null = null;
    let parentWarning: string | null = null;
    if (createParentAccount) {
      const result = await ensureParentAccount(schoolId, {
        name:
          admission.guardianName ??
          admission.fatherName ??
          admission.motherName ??
          `Parent of ${admission.studentName}`,
        email: admission.guardianEmail,
        phone: admission.guardianPhone,
      });
      if (result.ok) {
        await prisma.parentStudent.upsert({
          where: {
            parentUserId_studentProfileId: {
              parentUserId: result.userId,
              studentProfileId: created.profile.id,
            },
          },
          create: {
            schoolId,
            parentUserId: result.userId,
            studentProfileId: created.profile.id,
          },
          update: {},
        });
        parent = {
          loginId: result.loginId,
          password: result.password,
          created: result.created,
        };
      } else {
        parentWarning = result.reason;
      }
    }

    await recordAudit(req, {
      action: "CREATE",
      entity: "student",
      entityId: created.profile.id,
      summary: `Admission enrolled: ${admission.studentName} (${finalAdmissionNumber})`,
    });

    res.status(201).json({
      studentProfileId: created.profile.id,
      admissionNumber: finalAdmissionNumber,
      parent,
      parentWarning,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to enroll applicant");
  }
}
