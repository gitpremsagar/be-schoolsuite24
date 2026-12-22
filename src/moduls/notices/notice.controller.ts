import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import {
  notifyUsers,
  schoolFamilyUserIds,
} from "../notifications/notification.service.js";

/** Class ids a teacher may address (assigned classes and homeroom). */
async function teacherClassIds(userId: string, schoolId: string): Promise<string[]> {
  const [staff, homeroom] = await Promise.all([
    prisma.staffProfile.findUnique({ where: { userId }, select: { id: true } }),
    prisma.class.findMany({
      where: { schoolId, classTeacherId: userId },
      select: { id: true },
    }),
  ]);
  const assigned = staff
    ? await prisma.classTeacher.findMany({
        where: { staffProfileId: staff.id },
        select: { classId: true },
      })
    : [];
  return [...new Set([...homeroom.map((c) => c.id), ...assigned.map((a) => a.classId)])];
}

/** Class ids the logged-in student / parent belongs to (current enrolments). */
async function familyClassIds(userId: string, role: string): Promise<string[]> {
  const profileIds: string[] = [];
  if (role === "PARENT") {
    const links = await prisma.parentStudent.findMany({
      where: { parentUserId: userId },
      select: { studentProfileId: true },
    });
    profileIds.push(...links.map((l) => l.studentProfileId));
  } else {
    const profile = await prisma.studentProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (profile) profileIds.push(profile.id);
  }
  if (profileIds.length === 0) return [];
  const enrollments = await prisma.enrollment.findMany({
    where: { studentProfileId: { in: profileIds }, isActive: true },
    select: { classId: true },
  });
  return [...new Set(enrollments.map((e) => e.classId))];
}

export async function listNotices(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const now = new Date();

    const staffView =
      auth.role === "ADMIN" || auth.role === "TEACHER" || auth.role === "EMPLOYEE";
    const notActive = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };

    let where: Record<string, unknown> = { schoolId };
    if (auth.role === "PARENT" || auth.role === "STUDENT") {
      const classIds = await familyClassIds(auth.userId, auth.role);
      where = {
        schoolId,
        AND: [
          notActive,
          {
            OR: [
              { audience: "SCHOOL" },
              ...(classIds.length > 0
                ? [{ audience: "CLASSES", classIds: { hasSome: classIds } }]
                : []),
            ],
          },
        ],
      };
    } else if (!staffView) {
      throw forbidden();
    } else if (auth.role !== "ADMIN") {
      where = { schoolId, ...notActive };
    }

    const notices = await prisma.notice.findMany({
      where,
      orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }],
      take: 100,
    });

    const classIds = [...new Set(notices.flatMap((n) => n.classIds))];
    const classes = classIds.length
      ? await prisma.class.findMany({
          where: { id: { in: classIds } },
          select: { id: true, classLevel: true, section: true },
        })
      : [];
    const labelById = new Map(
      classes.map((c) => [c.id, formatClassLabel(c.classLevel, c.section)]),
    );

    res.json({
      notices: notices.map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        audience: n.audience,
        classIds: n.classIds,
        classLabels: n.classIds.map((id) => labelById.get(id) ?? "Class"),
        isPinned: n.isPinned,
        expiresAt: n.expiresAt ? n.expiresAt.toISOString() : null,
        createdByName: n.createdByName,
        createdById: n.createdById,
        createdAt: n.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load notices");
  }
}

export async function createNotice(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const { title, body, audience, classIds, isPinned, expiresAt } = req.body as {
      title?: string;
      body?: string;
      audience?: "SCHOOL" | "CLASSES";
      classIds?: string[];
      isPinned?: boolean;
      expiresAt?: string | null;
    };

    if (!title?.trim() || !body?.trim()) {
      throw badRequest("title and body are required");
    }
    if (title.length > 160) throw badRequest("Title is too long (max 160 characters)");
    if (body.length > 4000) throw badRequest("Body is too long (max 4000 characters)");

    const scope = audience === "CLASSES" ? "CLASSES" : "SCHOOL";
    let targetClassIds: string[] = [];
    if (scope === "CLASSES") {
      if (!Array.isArray(classIds) || classIds.length === 0) {
        throw badRequest("Select at least one class");
      }
      const valid = await prisma.class.findMany({
        where: { schoolId, id: { in: classIds } },
        select: { id: true },
      });
      if (valid.length !== new Set(classIds).size) {
        throw badRequest("One or more classes are invalid");
      }
      targetClassIds = valid.map((c) => c.id);
    }

    if (auth.role === "TEACHER") {
      if (scope !== "CLASSES") {
        throw forbidden("Teachers can only post notices to their own classes");
      }
      const mine = new Set(await teacherClassIds(auth.userId, schoolId));
      if (!targetClassIds.every((id) => mine.has(id))) {
        throw forbidden("You can only post notices to your assigned classes");
      }
    }

    let expiry: Date | null = null;
    if (expiresAt) {
      expiry = new Date(expiresAt);
      if (Number.isNaN(expiry.getTime())) throw badRequest("Invalid expiry date");
    }

    const author = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });

    const notice = await prisma.notice.create({
      data: {
        schoolId,
        title: title.trim(),
        body: body.trim(),
        audience: scope,
        classIds: targetClassIds,
        isPinned: auth.role === "ADMIN" && isPinned === true,
        expiresAt: expiry,
        createdById: auth.userId,
        createdByName: author?.name ?? null,
      },
    });

    // Fan out to families (and staff for school-wide notices).
    const familyIds = await schoolFamilyUserIds(
      schoolId,
      scope === "CLASSES" ? targetClassIds : undefined,
    );
    let staffIds: string[] = [];
    if (scope === "SCHOOL") {
      const staff = await prisma.user.findMany({
        where: {
          schoolId,
          isActive: true,
          role: { in: ["ADMIN", "TEACHER", "EMPLOYEE"] },
          id: { not: auth.userId },
        },
        select: { id: true },
      });
      staffIds = staff.map((s) => s.id);
    }
    await notifyUsers({
      schoolId,
      userIds: [...familyIds, ...staffIds],
      type: "NOTICE",
      title: `Notice: ${notice.title}`,
      body: notice.body.length > 160 ? `${notice.body.slice(0, 157)}...` : notice.body,
      link: "{home}/notices",
    });

    await recordAudit(req, {
      action: "CREATE",
      entity: "notice",
      entityId: notice.id,
      summary: notice.title,
    });

    res.status(201).json({ notice });
  } catch (error) {
    handleControllerError(res, error, "Failed to create notice");
  }
}

export async function updateNotice(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const { isPinned } = req.body as { isPinned?: boolean };
    const existing = await prisma.notice.findFirst({ where: { id, schoolId } });
    if (!existing) throw notFound("Notice not found");
    const notice = await prisma.notice.update({
      where: { id },
      data: { ...(typeof isPinned === "boolean" ? { isPinned } : {}) },
    });
    res.json({ notice });
  } catch (error) {
    handleControllerError(res, error, "Failed to update notice");
  }
}

export async function deleteNotice(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const existing = await prisma.notice.findFirst({ where: { id, schoolId } });
    if (!existing) throw notFound("Notice not found");
    if (auth.role === "TEACHER" && existing.createdById !== auth.userId) {
      throw forbidden("You can only delete your own notices");
    }
    await prisma.notice.delete({ where: { id } });
    await recordAudit(req, {
      action: "DELETE",
      entity: "notice",
      entityId: id,
      summary: existing.title,
    });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to delete notice");
  }
}
