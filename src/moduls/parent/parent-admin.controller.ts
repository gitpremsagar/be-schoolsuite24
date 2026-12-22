import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../../lib/prisma.js";
import { config } from "../../lib/config.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { isMailConfigured, sendParentInviteEmail } from "../../lib/mailer.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { bumpTokenVersion } from "../auth/token-version.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TTL_DAYS = 7;
const MAX_INVITE_BATCH = 40;
const TEMP_PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function tempPassword(length = 10): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)];
  }
  return out;
}

function digitsOnly(phone: string | null | undefined): string {
  return (phone ?? "").replace(/\D/g, "");
}

/** Last 10 digits so "+91 98765 43210" and "9876543210" match. */
function phoneKey(phone: string | null | undefined): string {
  return digitsOnly(phone).slice(-10);
}

function placeholderEmail(phone: string): string {
  return `p${phoneKey(phone)}@parents.schoolsuite.local`;
}

type GuardianContact = {
  name: string;
  email: string | null;
  phone: string | null;
};

type EnsureResult =
  | { ok: true; userId: string; created: boolean; password: string | null; loginId: string; hasRealEmail: boolean; email: string }
  | { ok: false; reason: string };

export async function ensureParentAccount(
  schoolId: string,
  contact: GuardianContact,
): Promise<EnsureResult> {
  const email = contact.email?.trim().toLowerCase() || null;
  const phone = contact.phone?.trim() || null;
  const validEmail = email && EMAIL_PATTERN.test(email) ? email : null;
  const hasPhone = phoneKey(phone).length >= 8;

  if (!validEmail && !hasPhone) {
    return { ok: false, reason: "No guardian email or phone number on file" };
  }

  const loginEmail = validEmail ?? placeholderEmail(phone!);
  const existing = await prisma.user.findUnique({ where: { email: loginEmail } });
  if (existing) {
    if (existing.role !== "PARENT" || existing.schoolId !== schoolId) {
      return {
        ok: false,
        reason: `${loginEmail} already belongs to a different account`,
      };
    }
    return {
      ok: true,
      userId: existing.id,
      created: false,
      password: null,
      loginId: validEmail ?? phoneKey(phone),
      hasRealEmail: Boolean(validEmail),
      email: loginEmail,
    };
  }

  // A parent may already exist under a placeholder (phone) login and now gained an email.
  if (validEmail && hasPhone) {
    const byPhone = await prisma.user.findUnique({
      where: { email: placeholderEmail(phone!) },
    });
    if (byPhone && byPhone.role === "PARENT" && byPhone.schoolId === schoolId) {
      return {
        ok: true,
        userId: byPhone.id,
        created: false,
        password: null,
        loginId: phoneKey(phone),
        hasRealEmail: false,
        email: byPhone.email,
      };
    }
  }

  const password = tempPassword();
  const hashed = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: {
      email: loginEmail,
      password: hashed,
      name: contact.name,
      phone,
      role: "PARENT",
      schoolId,
      isActive: true,
    },
  });
  return {
    ok: true,
    userId: user.id,
    created: true,
    password,
    loginId: validEmail ?? phoneKey(phone),
    hasRealEmail: Boolean(validEmail),
    email: loginEmail,
  };
}

export function guardianContactOf(profile: {
  guardianName: string | null;
  fatherName: string | null;
  motherName: string | null;
  guardianEmail: string | null;
  guardianPhone: string | null;
  user: { name: string };
}): GuardianContact {
  return {
    name:
      profile.guardianName?.trim() ||
      profile.fatherName?.trim() ||
      profile.motherName?.trim() ||
      `Parent of ${profile.user.name}`,
    email: profile.guardianEmail,
    phone: profile.guardianPhone,
  };
}

async function createInviteLink(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.create({
    data: {
      userId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
}

/** Students of the current year with their guardian contact and linked parent accounts. */
export async function listParentLinks(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const classId =
      typeof req.query.classId === "string" && req.query.classId
        ? req.query.classId
        : undefined;

    const enrollments = await prisma.enrollment.findMany({
      where: {
        schoolId,
        isActive: true,
        academicYear: { isCurrent: true },
        studentProfile: { isCurrentlyStudying: true },
        ...(classId ? { classId } : {}),
      },
      include: {
        class: { select: { classLevel: true, section: true } },
        studentProfile: {
          include: {
            user: { select: { name: true } },
            parentLinks: {
              include: {
                parentUser: {
                  select: { id: true, name: true, email: true, phone: true, isActive: true },
                },
              },
            },
          },
        },
      },
    });

    const students = enrollments
      .map((e) => ({
        id: e.studentProfileId,
        name: e.studentProfile.user.name,
        admissionNumber: e.studentProfile.admissionNumber,
        classId: e.classId,
        className: formatClassLabel(e.class.classLevel, e.class.section),
        guardianName: e.studentProfile.guardianName,
        guardianPhone: e.studentProfile.guardianPhone,
        guardianEmail: e.studentProfile.guardianEmail,
        parents: e.studentProfile.parentLinks.map((l) => ({
          userId: l.parentUserId,
          name: l.parentUser.name,
          email: l.parentUser.email.endsWith(".local") ? null : l.parentUser.email,
          phone: l.parentUser.phone,
          relation: l.relation,
          isActive: l.parentUser.isActive,
        })),
      }))
      .sort(
        (a, b) =>
          a.className.localeCompare(b.className, undefined, { numeric: true }) ||
          a.name.localeCompare(b.name),
      );

    res.json({
      students,
      summary: {
        total: students.length,
        withParent: students.filter((s) => s.parents.length > 0).length,
        withContact: students.filter(
          (s) => s.guardianEmail || phoneKey(s.guardianPhone).length >= 8,
        ).length,
      },
      mailConfigured: isMailConfigured(),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load parent accounts");
  }
}

/**
 * Create parent accounts from each student's guardian contact and link them.
 * Siblings sharing a guardian email/phone end up under one login.
 */
export async function inviteParents(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const { studentProfileIds } = req.body as { studentProfileIds?: string[] };
    if (!Array.isArray(studentProfileIds) || studentProfileIds.length === 0) {
      throw badRequest("studentProfileIds must be a non-empty array");
    }
    if (studentProfileIds.length > MAX_INVITE_BATCH) {
      throw badRequest(`Invite at most ${MAX_INVITE_BATCH} students per request`);
    }

    const school = await prisma.school.findUnique({
      where: { id: schoolId },
      select: { name: true },
    });
    const profiles = await prisma.studentProfile.findMany({
      where: { id: { in: studentProfileIds }, schoolId },
      include: { user: { select: { name: true } } },
    });

    const credentials: Array<{
      studentName: string;
      parentName: string;
      loginId: string;
      password: string;
    }> = [];
    const skipped: Array<{ studentName: string; reason: string }> = [];
    let created = 0;
    let linked = 0;
    let emailed = 0;

    // Group children per parent account so one email lists all siblings.
    const emailQueue = new Map<
      string,
      { userId: string; email: string; parentName: string; children: string[] }
    >();

    for (const profile of profiles) {
      const contact = guardianContactOf(profile);
      const result = await ensureParentAccount(schoolId, contact);
      if (!result.ok) {
        skipped.push({ studentName: profile.user.name, reason: result.reason });
        continue;
      }

      const already = await prisma.parentStudent.findUnique({
        where: {
          parentUserId_studentProfileId: {
            parentUserId: result.userId,
            studentProfileId: profile.id,
          },
        },
        select: { id: true },
      });
      if (!already) {
        await prisma.parentStudent.create({
          data: {
            schoolId,
            parentUserId: result.userId,
            studentProfileId: profile.id,
            relation: profile.guardianName
              ? "Guardian"
              : profile.fatherName
                ? "Father"
                : profile.motherName
                  ? "Mother"
                  : null,
          },
        });
        linked += 1;
      }

      if (result.created) {
        created += 1;
        credentials.push({
          studentName: profile.user.name,
          parentName: contact.name,
          loginId: result.loginId,
          password: result.password!,
        });
        if (result.hasRealEmail) {
          const entry = emailQueue.get(result.userId) ?? {
            userId: result.userId,
            email: result.email,
            parentName: contact.name,
            children: [],
          };
          entry.children.push(profile.user.name);
          emailQueue.set(result.userId, entry);
        }
      } else if (result.password === null && !already) {
        // Existing parent (sibling): nothing to hand out, children are now linked.
      }
    }

    for (const entry of emailQueue.values()) {
      try {
        const url = await createInviteLink(entry.userId);
        await sendParentInviteEmail({
          email: entry.email,
          parentName: entry.parentName,
          schoolName: school?.name ?? "Your school",
          childNames: entry.children,
          setPasswordUrl: url,
          ttlDays: INVITE_TTL_DAYS,
        });
        emailed += 1;
      } catch (error) {
        console.error("Failed to send parent invite email", error);
      }
    }

    await recordAudit(req, {
      action: "CREATE",
      entity: "parent-account",
      summary: `Parent invites: ${created} created, ${linked} links, ${emailed} emails`,
    });

    res.status(201).json({ created, linked, emailed, credentials, skipped });
  } catch (error) {
    handleControllerError(res, error, "Failed to invite parents");
  }
}

/** Manually link (and create if needed) a parent for one student. */
export async function linkParent(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const studentProfileId = param(req, "id");
    const { name, email, phone, relation } = req.body as {
      name?: string;
      email?: string;
      phone?: string;
      relation?: string;
    };

    const profile = await prisma.studentProfile.findFirst({
      where: { id: studentProfileId, schoolId },
      include: { user: { select: { name: true } } },
    });
    if (!profile) throw notFound("Student not found");

    const result = await ensureParentAccount(schoolId, {
      name: name?.trim() || `Parent of ${profile.user.name}`,
      email: email ?? null,
      phone: phone ?? null,
    });
    if (!result.ok) throw badRequest(result.reason);

    await prisma.parentStudent.upsert({
      where: {
        parentUserId_studentProfileId: {
          parentUserId: result.userId,
          studentProfileId,
        },
      },
      create: {
        schoolId,
        parentUserId: result.userId,
        studentProfileId,
        relation: relation?.trim() || null,
      },
      update: { relation: relation?.trim() || null },
    });

    if (result.created && result.hasRealEmail) {
      try {
        const school = await prisma.school.findUnique({
          where: { id: schoolId },
          select: { name: true },
        });
        await sendParentInviteEmail({
          email: result.email,
          parentName: name?.trim() || "Parent",
          schoolName: school?.name ?? "Your school",
          childNames: [profile.user.name],
          setPasswordUrl: await createInviteLink(result.userId),
          ttlDays: INVITE_TTL_DAYS,
        });
      } catch (error) {
        console.error("Failed to send parent invite email", error);
      }
    }

    await recordAudit(req, {
      action: "CREATE",
      entity: "parent-link",
      entityId: studentProfileId,
      summary: `Linked parent ${result.loginId} to ${profile.user.name}`,
    });

    res.status(201).json({
      ok: true,
      created: result.created,
      credentials: result.created
        ? { loginId: result.loginId, password: result.password }
        : null,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to link parent");
  }
}

export async function unlinkParent(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const studentProfileId = param(req, "id");
    const parentUserId = param(req, "parentUserId");
    const result = await prisma.parentStudent.deleteMany({
      where: { schoolId, studentProfileId, parentUserId },
    });
    if (result.count === 0) throw notFound("Link not found");
    await recordAudit(req, {
      action: "DELETE",
      entity: "parent-link",
      entityId: studentProfileId,
      summary: "Parent unlinked from student",
    });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to unlink parent");
  }
}

/** Issue a new temporary password for a parent login (shown once to the admin). */
export async function resetParentPassword(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const parentUserId = param(req, "parentUserId");
    const parent = await prisma.user.findFirst({
      where: { id: parentUserId, schoolId, role: "PARENT" },
    });
    if (!parent) throw notFound("Parent account not found");

    const password = tempPassword();
    await prisma.user.update({
      where: { id: parent.id },
      data: { password: await bcrypt.hash(password, 10) },
    });
    await bumpTokenVersion(parent.id);

    await recordAudit(req, {
      action: "UPDATE",
      entity: "parent-account",
      entityId: parent.id,
      summary: "Parent password reset by admin",
    });

    res.json({
      loginId: parent.email.endsWith(".local") ? phoneKey(parent.phone) : parent.email,
      password,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to reset password");
  }
}
