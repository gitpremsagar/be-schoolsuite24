import type { Request, Response } from "express";
import type { CertificateType, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { nextSequence } from "../../lib/counter.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";

const TYPES: CertificateType[] = ["TRANSFER", "BONAFIDE", "CHARACTER"];
const PREFIX: Record<CertificateType, string> = {
  TRANSFER: "TC",
  BONAFIDE: "BON",
  CHARACTER: "CHR",
};

export function formatCertificateNumber(type: CertificateType, serial: number) {
  return `${PREFIX[type]}-${String(serial).padStart(4, "0")}`;
}

function isType(value: unknown): value is CertificateType {
  return typeof value === "string" && (TYPES as string[]).includes(value);
}

function clip(value: unknown, max = 300): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

async function serialize(schoolId: string, cert: {
  id: string;
  type: CertificateType;
  serialNumber: number;
  issuedOn: Date;
  data: Prisma.JsonValue | null;
  studentProfileId: string;
}) {
  const school = await prisma.school.findUnique({
    where: { id: schoolId },
    select: {
      name: true,
      code: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      postalCode: true,
      phone: true,
      email: true,
      logoUrl: true,
      principalName: true,
    },
  });
  const address = [
    school?.addressLine1,
    school?.addressLine2,
    school?.city,
    school?.state,
    school?.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    id: cert.id,
    type: cert.type,
    number: formatCertificateNumber(cert.type, cert.serialNumber),
    issuedOn: cert.issuedOn.toISOString(),
    studentProfileId: cert.studentProfileId,
    data: (cert.data ?? {}) as Record<string, unknown>,
    school: {
      name: school?.name ?? "",
      code: school?.code ?? null,
      address,
      phone: school?.phone ?? null,
      email: school?.email ?? null,
      logoUrl: school?.logoUrl ?? null,
      principalName: school?.principalName ?? null,
    },
  };
}

export async function listCertificates(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const studentProfileId =
      typeof req.query.studentProfileId === "string" && req.query.studentProfileId
        ? req.query.studentProfileId
        : undefined;
    const type = isType(req.query.type) ? req.query.type : undefined;

    const rows = await prisma.certificate.findMany({
      where: { schoolId, ...(studentProfileId ? { studentProfileId } : {}), ...(type ? { type } : {}) },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    res.json({
      certificates: rows.map((c) => ({
        id: c.id,
        type: c.type,
        number: formatCertificateNumber(c.type, c.serialNumber),
        issuedOn: c.issuedOn.toISOString(),
        studentProfileId: c.studentProfileId,
        studentName: ((c.data ?? {}) as Record<string, unknown>).studentName ?? null,
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to list certificates");
  }
}

export async function getCertificate(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const cert = await prisma.certificate.findFirst({
      where: { id: param(req, "id"), schoolId },
    });
    if (!cert) throw notFound("Certificate not found");
    res.json({ certificate: await serialize(schoolId, cert) });
  } catch (error) {
    handleControllerError(res, error, "Failed to load certificate");
  }
}

/**
 * Issue a certificate. The student's details are snapshotted into `data`, so later
 * edits to the student never change a certificate that was already issued.
 * Issuing a TRANSFER certificate also marks the student as having left the school.
 */
export async function issueCertificate(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const { studentProfileId, type, details, issuedOn } = req.body as {
      studentProfileId?: string;
      type?: string;
      issuedOn?: string;
      details?: Record<string, unknown>;
    };
    if (!studentProfileId || !isType(type)) {
      throw badRequest("studentProfileId and a valid type are required");
    }

    const profile = await prisma.studentProfile.findFirst({
      where: { id: studentProfileId, schoolId },
      include: {
        user: { select: { name: true } },
        enrollments: {
          include: {
            class: { select: { classLevel: true, section: true } },
            academicYear: { select: { name: true, isCurrent: true } },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!profile) throw notFound("Student not found");

    const enrollment =
      profile.enrollments.find((e) => e.academicYear.isCurrent) ??
      profile.enrollments[0];

    let issueDate = new Date();
    if (issuedOn) {
      issueDate = new Date(issuedOn);
      if (Number.isNaN(issueDate.getTime())) throw badRequest("Invalid issuedOn date");
    }

    const d = details ?? {};
    let leavingDate: Date | null = null;
    if (type === "TRANSFER") {
      leavingDate = issueDate;
      if (typeof d.dateOfLeaving === "string" && d.dateOfLeaving) {
        leavingDate = new Date(d.dateOfLeaving);
        if (Number.isNaN(leavingDate.getTime())) {
          throw badRequest("Invalid dateOfLeaving");
        }
      }
    }

    const snapshot = {
      studentName: profile.user.name,
      admissionNumber: profile.admissionNumber,
      fatherName: profile.fatherName,
      motherName: profile.motherName,
      guardianName: profile.guardianName,
      dateOfBirth: profile.dateOfBirth ? profile.dateOfBirth.toISOString() : null,
      gender: profile.gender,
      joiningDate: profile.joiningDate ? profile.joiningDate.toISOString() : null,
      className: enrollment
        ? formatClassLabel(enrollment.class.classLevel, enrollment.class.section)
        : null,
      academicYear: enrollment?.academicYear.name ?? null,
      // Editable details printed on the certificate
      reason: clip(d.reason),
      conduct: clip(d.conduct, 80),
      remarks: clip(d.remarks, 500),
      lastClassStudied: clip(d.lastClassStudied, 80),
      dateOfLeaving: leavingDate ? leavingDate.toISOString() : null,
      duesCleared: typeof d.duesCleared === "boolean" ? d.duesCleared : null,
      purpose: clip(d.purpose),
    };

    const serial = await nextSequence(schoolId, `cert:${type}`);
    const cert = await prisma.certificate.create({
      data: {
        schoolId,
        studentProfileId,
        type,
        serialNumber: serial,
        issuedOn: issueDate,
        data: snapshot as Prisma.InputJsonValue,
        issuedById: auth.userId,
      },
    });

    if (type === "TRANSFER" && leavingDate) {
      await prisma.$transaction([
        prisma.studentProfile.update({
          where: { id: studentProfileId },
          data: { isCurrentlyStudying: false, leavingDate },
        }),
        prisma.enrollment.updateMany({
          where: { studentProfileId, isActive: true },
          data: { isActive: false, leftOn: leavingDate },
        }),
      ]);
    }

    await recordAudit(req, {
      action: "CREATE",
      entity: "certificate",
      entityId: cert.id,
      summary: `${formatCertificateNumber(type, serial)} issued to ${profile.user.name}`,
    });

    res.status(201).json({ certificate: await serialize(schoolId, cert) });
  } catch (error) {
    handleControllerError(res, error, "Failed to issue certificate");
  }
}
