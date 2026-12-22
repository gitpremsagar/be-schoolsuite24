import { timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { config } from "../../lib/config.js";
import { computeStudentDues } from "../fees/fee-dues.js";
import { dispatchFeeReminders } from "../fees/fee-reports.controller.js";

function authorized(req: Request): boolean {
  const secret = config.cronSecret;
  if (!secret) return false;
  const header = req.headers.authorization ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Day of month in India Standard Time (the schools' local calendar). */
function istDayOfMonth(now = new Date()): number {
  return new Date(now.getTime() + 5.5 * 60 * 60 * 1000).getUTCDate();
}

/**
 * Daily housekeeping, triggered by Vercel Cron (see backend/vercel.json):
 *  - automatic fee reminders for schools whose feeReminderDay is today
 *  - purge expired password-reset tokens and old read notifications
 */
export async function runDailyJobs(req: Request, res: Response) {
  if (!config.cronSecret) {
    res.status(503).json({ error: "CRON_SECRET is not configured" });
    return;
  }
  if (!authorized(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const today = istDayOfMonth();
    const schools = await prisma.school.findMany({
      where: {
        feeReminderDay: today,
        subscription: {
          is: {
            isAccessEnabled: true,
            status: { in: ["TRIAL", "ACTIVE"] },
          },
        },
      },
      select: { id: true, name: true },
    });

    const reminders: Array<Record<string, unknown>> = [];
    for (const school of schools) {
      try {
        const { students } = await computeStudentDues(school.id);
        const summary = await dispatchFeeReminders(school.id, students);
        reminders.push({ school: school.name, ...summary });
      } catch (error) {
        // A school without a current academic year must not stop the others.
        reminders.push({
          school: school.name,
          error: error instanceof Error ? error.message : "failed",
        });
      }
    }

    const now = new Date();
    const [tokens, notifications] = await Promise.all([
      prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.notification.deleteMany({
        where: {
          readAt: { not: null },
          createdAt: { lt: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) },
        },
      }),
    ]);

    res.json({
      ok: true,
      day: today,
      reminders,
      cleaned: { resetTokens: tokens.count, notifications: notifications.count },
    });
  } catch (error) {
    console.error("daily cron failed", error);
    res.status(500).json({ error: "Daily job failed" });
  }
}
