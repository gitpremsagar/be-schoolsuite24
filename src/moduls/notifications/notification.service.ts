import * as webpush from "web-push";
import { prisma } from "../../lib/prisma.js";
import { config } from "../../lib/config.js";
import { sendMail } from "../../lib/mailer.js";

export type NotifyInput = {
  schoolId?: string | null;
  userIds: string[];
  /** ABSENT | RESULT | FEE_DUE | NOTICE | HOLIDAY | HOMEWORK | ... */
  type: string;
  title: string;
  body: string;
  /** In-app path opened when the notification is tapped, e.g. /dashboard/parent/fees */
  link?: string | null;
  /** Skip email even when the user allows it (e.g. very frequent events). */
  skipEmail?: boolean;
};

const ROLE_HOME: Record<string, string> = {
  PARENT: "/dashboard/parent",
  STUDENT: "/dashboard/student",
  ADMIN: "/dashboard/school",
  TEACHER: "/dashboard/teacher",
  EMPLOYEE: "/dashboard/employee",
  SUPER_ADMIN: "/dashboard/super-admin",
};

/** Expand the `{home}` placeholder in a link to the recipient's role dashboard. */
function resolveLink(link: string | null | undefined, role: string): string {
  const home = ROLE_HOME[role] ?? "/dashboard";
  if (!link) return home;
  return link.replace("{home}", home);
}

let vapidReady = false;

export function isPushConfigured(): boolean {
  return Boolean(config.vapid.publicKey && config.vapid.privateKey);
}

function ensureVapid(): boolean {
  if (vapidReady) return true;
  if (!isPushConfigured()) return false;
  webpush.setVapidDetails(
    config.vapid.subject,
    config.vapid.publicKey,
    config.vapid.privateKey,
  );
  vapidReady = true;
  return true;
}

/** Run async work over items with a small concurrency cap. */
async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++]!;
      try {
        await fn(current);
      } catch (error) {
        console.error("notification delivery failed", error);
      }
    }
  });
  await Promise.all(workers);
}

function emailHtml(title: string, body: string, link: string | null): string {
  const url = link ? `${config.appUrl}${link}` : config.appUrl;
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `
    <h3 style="margin:0 0 8px">${esc(title)}</h3>
    <p style="white-space:pre-line">${esc(body)}</p>
    <p><a href="${url}" style="display:inline-block;padding:8px 14px;background:#111;color:#fff;border-radius:6px;text-decoration:none">Open School Suite</a></p>
  `;
}

/**
 * Create in-app notifications and fan them out to web push and email according to
 * each user's preferences. Delivery errors are logged, never thrown.
 */
export async function notifyUsers(input: NotifyInput): Promise<void> {
  try {
    const userIds = [...new Set(input.userIds)];
    if (userIds.length === 0) return;

    const users = await prisma.user.findMany({
      where: { id: { in: userIds }, isActive: true },
      select: {
        id: true,
        email: true,
        role: true,
        notifyEmail: true,
        notifyPush: true,
      },
    });
    if (users.length === 0) return;

    await prisma.notification.createMany({
      data: users.map((u) => ({
        schoolId: input.schoolId ?? null,
        userId: u.id,
        type: input.type,
        title: input.title,
        body: input.body,
        link: resolveLink(input.link, u.role),
      })),
    });

    // Web push
    if (ensureVapid()) {
      const pushUserIds = users.filter((u) => u.notifyPush).map((u) => u.id);
      if (pushUserIds.length > 0) {
        const subs = await prisma.pushSubscription.findMany({
          where: { userId: { in: pushUserIds } },
        });
        const roleByUser = new Map(users.map((u) => [u.id, u.role as string]));
        await mapLimit(subs, 10, async (sub) => {
          const payload = JSON.stringify({
            title: input.title,
            body: input.body,
            url: resolveLink(input.link, roleByUser.get(sub.userId) ?? ""),
            tag: input.type,
          });
          try {
            await webpush.sendNotification(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              payload,
            );
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) {
              await prisma.pushSubscription
                .delete({ where: { id: sub.id } })
                .catch(() => undefined);
            } else {
              console.error("web push failed", status ?? error);
            }
          }
        });
      }
    }

    // Email
    if (!input.skipEmail) {
      const mailTargets = users.filter(
        (u) => u.notifyEmail && u.email && !u.email.endsWith(".local"),
      );
      await mapLimit(mailTargets, 8, async (u) => {
        await sendMail({
          to: u.email,
          subject: input.title,
          text: `${input.body}\n\nOpen: ${config.appUrl}${resolveLink(input.link, u.role)}`,
          html: emailHtml(input.title, input.body, resolveLink(input.link, u.role)),
        });
      });
    }
  } catch (error) {
    console.error("notifyUsers failed", error);
  }
}

/**
 * Resolve the user accounts that should hear about a student:
 * linked parents, plus the student's own login when includeStudents is true.
 */
export async function recipientsForStudents(
  studentProfileIds: string[],
  opts: { includeStudents?: boolean } = {},
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (studentProfileIds.length === 0) return result;

  const links = await prisma.parentStudent.findMany({
    where: { studentProfileId: { in: studentProfileIds } },
    select: { studentProfileId: true, parentUserId: true },
  });
  for (const l of links) {
    const list = result.get(l.studentProfileId) ?? [];
    list.push(l.parentUserId);
    result.set(l.studentProfileId, list);
  }

  if (opts.includeStudents) {
    const profiles = await prisma.studentProfile.findMany({
      where: { id: { in: studentProfileIds } },
      select: { id: true, userId: true },
    });
    for (const p of profiles) {
      const list = result.get(p.id) ?? [];
      list.push(p.userId);
      result.set(p.id, list);
    }
  }
  return result;
}

/** All active student and parent accounts of a school (optionally limited to classes). */
export async function schoolFamilyUserIds(
  schoolId: string,
  classIds?: string[],
): Promise<string[]> {
  const enrollments = await prisma.enrollment.findMany({
    where: {
      schoolId,
      isActive: true,
      academicYear: { isCurrent: true },
      studentProfile: { isCurrentlyStudying: true },
      ...(classIds && classIds.length > 0 ? { classId: { in: classIds } } : {}),
    },
    select: { studentProfileId: true },
  });
  const ids = [...new Set(enrollments.map((e) => e.studentProfileId))];
  const map = await recipientsForStudents(ids, { includeStudents: true });
  return [...new Set([...map.values()].flat())];
}
