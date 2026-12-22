import type { Request } from "express";
import { prisma } from "./prisma.js";

export type AuditInput = {
  action: string;
  entity: string;
  entityId?: string | null;
  summary?: string | null;
  meta?: Record<string, unknown> | null;
  /** Override the school when the actor is a super admin acting on a school. */
  schoolId?: string | null;
};

/**
 * Record who did what. Never throws: auditing must not break the main request.
 */
export async function recordAudit(req: Request, input: AuditInput): Promise<void> {
  try {
    const user = req.user;
    let userName: string | null = null;
    if (user) {
      const row = await prisma.user.findUnique({
        where: { id: user.userId },
        select: { name: true },
      });
      userName = row?.name ?? null;
    }
    await prisma.auditLog.create({
      data: {
        schoolId: input.schoolId ?? user?.schoolId ?? null,
        userId: user?.userId ?? null,
        userName,
        userRole: user?.role ?? null,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId ?? null,
        summary: input.summary ?? null,
        meta: (input.meta ?? undefined) as never,
        ip: req.ip ?? req.socket?.remoteAddress ?? null,
      },
    });
  } catch (error) {
    console.error("Failed to write audit log", error);
  }
}
