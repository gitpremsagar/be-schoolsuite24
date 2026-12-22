import type { Request, Response } from "express";
import type { HomeworkKind } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { param } from "../../lib/params.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { notifyHomework } from "../notifications/triggers.js";

async function assertCanPost(req: Request, schoolId: string, classId: string) {
  const auth = getAuthUser(req);
  const klass = await prisma.class.findFirst({
    where: { id: classId, schoolId },
    select: { classTeacherId: true },
  });
  if (!klass) throw notFound("Class not found");
  if (auth.role !== "TEACHER") return;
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
  const teachesSubject = staff
    ? await prisma.classSubject.findFirst({
        where: { classId, staffProfileId: staff.id },
      })
    : null;
  if (!assigned && !teachesSubject) {
    throw forbidden("You are not assigned to this class");
  }
}

export async function listHomework(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const classId = typeof req.query.classId === "string" ? req.query.classId : "";
    if (!classId) throw badRequest("classId is required");
    await assertCanPost(req, schoolId, classId);

    const items = await prisma.homework.findMany({
      where: { schoolId, classId },
      orderBy: { createdAt: "desc" },
      take: 100,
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
        subjectId: i.subjectId,
        subject: i.subjectId ? (nameById.get(i.subjectId) ?? null) : null,
        postedBy: i.createdByName,
        createdById: i.createdById,
        createdAt: i.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load homework");
  }
}

export async function createHomework(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const { classId, subjectId, kind, title, description, dueDate } = req.body as {
      classId?: string;
      subjectId?: string | null;
      kind?: HomeworkKind;
      title?: string;
      description?: string;
      dueDate?: string | null;
    };
    if (!classId || !title?.trim() || !description?.trim()) {
      throw badRequest("classId, title and description are required");
    }
    if (title.length > 160) throw badRequest("Title is too long (max 160 characters)");
    if (description.length > 4000) throw badRequest("Description is too long");
    await assertCanPost(req, schoolId, classId);

    let subjectName: string | null = null;
    if (subjectId) {
      const subject = await prisma.subject.findFirst({
        where: { id: subjectId, schoolId },
        select: { name: true },
      });
      if (!subject) throw badRequest("Subject not found");
      subjectName = subject.name;
    }

    let due: Date | null = null;
    if (dueDate) {
      due = new Date(dueDate);
      if (Number.isNaN(due.getTime())) throw badRequest("Invalid due date");
    }

    const author = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });
    const type: HomeworkKind = kind === "DIARY" ? "DIARY" : "HOMEWORK";
    const item = await prisma.homework.create({
      data: {
        schoolId,
        classId,
        subjectId: subjectId || null,
        kind: type,
        title: title.trim(),
        description: description.trim(),
        dueDate: due,
        createdById: auth.userId,
        createdByName: author?.name ?? null,
      },
    });

    await notifyHomework(schoolId, classId, type, item.title, subjectName);
    await recordAudit(req, {
      action: "CREATE",
      entity: "homework",
      entityId: item.id,
      summary: `${type}: ${item.title}`,
    });

    res.status(201).json({ item });
  } catch (error) {
    handleControllerError(res, error, "Failed to post homework");
  }
}

export async function deleteHomework(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const schoolId = requireSchoolId(req);
    const id = param(req, "id");
    const existing = await prisma.homework.findFirst({ where: { id, schoolId } });
    if (!existing) throw notFound("Homework not found");
    if (auth.role === "TEACHER" && existing.createdById !== auth.userId) {
      throw forbidden("You can only delete your own posts");
    }
    await prisma.homework.delete({ where: { id } });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to delete homework");
  }
}
