import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { CLASS_LEVELS } from "../../lib/class-levels.js";
import { notFound } from "../../lib/errors.js";
import { isRateLimited } from "../../lib/rate-limit.js";
import { param } from "../../lib/params.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { notifyUsers } from "../notifications/notification.service.js";
import { parseAdmissionFields } from "../admissions/admission.controller.js";

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** Public school lookup by short code or id; only schools with active access are visible. */
async function findPublicSchool(key: string) {
  const school = await prisma.school.findFirst({
    where: OBJECT_ID.test(key) ? { OR: [{ id: key }, { code: key }] } : { code: key },
    select: {
      id: true,
      name: true,
      city: true,
      state: true,
      logoUrl: true,
      subscription: { select: { isAccessEnabled: true, status: true } },
    },
  });
  const sub = school?.subscription;
  const active =
    sub && sub.isAccessEnabled && (sub.status === "TRIAL" || sub.status === "ACTIVE");
  if (!school || !active) throw notFound("School not found");
  return school;
}

export async function getPublicSchool(req: Request, res: Response) {
  try {
    const school = await findPublicSchool(param(req, "key"));
    res.json({
      school: {
        name: school.name,
        city: school.city,
        state: school.state,
        logoUrl: school.logoUrl,
      },
      classLevels: CLASS_LEVELS,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load school");
  }
}

export async function submitPublicAdmission(req: Request, res: Response) {
  try {
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    if (isRateLimited(`public-admission:ip:${ip}`, 5, 60 * 60 * 1000)) {
      res.status(429).json({ error: "Too many submissions. Please try again later." });
      return;
    }

    const school = await findPublicSchool(param(req, "key"));
    if (isRateLimited(`public-admission:school:${school.id}`, 60, 60 * 60 * 1000)) {
      res.status(429).json({ error: "This school is receiving too many applications right now." });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    // Honeypot: real users never fill this hidden field.
    if (typeof body.website === "string" && body.website.trim()) {
      res.status(201).json({ ok: true });
      return;
    }

    const fields = parseAdmissionFields(body);
    const admission = await prisma.admission.create({
      data: {
        schoolId: school.id,
        status: "APPLIED",
        source: "PUBLIC_FORM",
        ...fields,
      },
    });

    const admins = await prisma.user.findMany({
      where: { schoolId: school.id, role: "ADMIN", isActive: true },
      select: { id: true },
    });
    await notifyUsers({
      schoolId: school.id,
      userIds: admins.map((a) => a.id),
      type: "ADMISSION",
      title: "New admission application",
      body: `${admission.studentName} applied${
        admission.appliedClassLevel ? ` for class ${admission.appliedClassLevel}` : ""
      }.`,
      link: "{home}/admissions",
    });

    res.status(201).json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to submit application");
  }
}
