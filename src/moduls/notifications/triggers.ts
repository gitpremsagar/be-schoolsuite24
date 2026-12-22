import type { AttendanceStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { utcDayKey } from "../../lib/dates.js";
import { schoolFamilyUserIds } from "./notification.service.js";
import { notifyUsers, recipientsForStudents } from "./notification.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function prettyDate(d: Date): string {
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Tell parents when their child is newly marked absent. Only recent dates notify,
 * so back-filling an old register does not spam families, and re-saving an already
 * absent day is ignored.
 */
export async function notifyNewAbsences(
  schoolId: string,
  records: Array<{ studentProfileId: string; date: Date; status: AttendanceStatus }>,
  previous: Map<string, AttendanceStatus>,
): Promise<void> {
  try {
    const cutoff = Date.now() - 2 * DAY_MS;
    const fresh = records.filter(
      (r) =>
        r.status === "ABSENT" &&
        r.date.getTime() >= cutoff &&
        previous.get(`${r.studentProfileId}:${utcDayKey(r.date)}`) !== "ABSENT",
    );
    if (fresh.length === 0) return;

    const profiles = await prisma.studentProfile.findMany({
      where: { id: { in: fresh.map((f) => f.studentProfileId) }, schoolId },
      select: { id: true, user: { select: { name: true } } },
    });
    const nameById = new Map(profiles.map((p) => [p.id, p.user.name]));
    const recipients = await recipientsForStudents(fresh.map((f) => f.studentProfileId));

    for (const rec of fresh) {
      const userIds = recipients.get(rec.studentProfileId) ?? [];
      if (userIds.length === 0) continue;
      const name = nameById.get(rec.studentProfileId) ?? "Your child";
      await notifyUsers({
        schoolId,
        userIds,
        type: "ABSENT",
        title: "Absence recorded",
        body: `${name} was marked absent on ${prettyDate(rec.date)}.`,
        link: "{home}/attendance",
      });
    }
  } catch (error) {
    console.error("notifyNewAbsences failed", error);
  }
}

/** One "results published" message per student, for students not yet published. */
export async function notifyResultsPublished(
  schoolId: string,
  examinationId: string,
  studentProfileIds: string[],
): Promise<void> {
  try {
    const ids = [...new Set(studentProfileIds)];
    if (ids.length === 0) return;
    const exam = await prisma.examination.findUnique({
      where: { id: examinationId },
      select: { name: true },
    });
    const profiles = await prisma.studentProfile.findMany({
      where: { id: { in: ids }, schoolId },
      select: { id: true, user: { select: { name: true } } },
    });
    const nameById = new Map(profiles.map((p) => [p.id, p.user.name]));
    const recipients = await recipientsForStudents(ids, { includeStudents: true });

    for (const id of ids) {
      const userIds = recipients.get(id) ?? [];
      if (userIds.length === 0) continue;
      await notifyUsers({
        schoolId,
        userIds,
        type: "RESULT",
        title: "Results published",
        body: `${nameById.get(id) ?? "Your child"}: ${exam?.name ?? "Exam"} results are now available.`,
        link: "{home}/results",
      });
    }
  } catch (error) {
    console.error("notifyResultsPublished failed", error);
  }
}

export async function notifyHoliday(
  schoolId: string,
  date: Date,
  name: string | null,
): Promise<void> {
  try {
    const userIds = await schoolFamilyUserIds(schoolId);
    await notifyUsers({
      schoolId,
      userIds,
      type: "HOLIDAY",
      title: "School holiday declared",
      body: `${prettyDate(date)}${name ? `: ${name}` : ""}. The school will be closed.`,
      link: "{home}/notices",
      skipEmail: true,
    });
  } catch (error) {
    console.error("notifyHoliday failed", error);
  }
}

export async function notifyHomework(
  schoolId: string,
  classId: string,
  kind: "HOMEWORK" | "DIARY",
  title: string,
  subjectName: string | null,
): Promise<void> {
  try {
    const userIds = await schoolFamilyUserIds(schoolId, [classId]);
    await notifyUsers({
      schoolId,
      userIds,
      type: "HOMEWORK",
      title: kind === "DIARY" ? "New diary note" : "New homework",
      body: `${subjectName ? `${subjectName}: ` : ""}${title}`,
      link: "{home}/homework",
      skipEmail: true,
    });
  } catch (error) {
    console.error("notifyHomework failed", error);
  }
}
