import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";

/** Newest-first audit trail for the school, filterable by entity/action/date. */
export async function listAuditLogs(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const q = req.query;
    const entity = typeof q.entity === "string" && q.entity ? q.entity : undefined;
    const action = typeof q.action === "string" && q.action ? q.action : undefined;
    const userId = typeof q.userId === "string" && q.userId ? q.userId : undefined;
    const from = typeof q.from === "string" && q.from ? new Date(q.from) : undefined;
    const to = typeof q.to === "string" && q.to ? new Date(q.to) : undefined;
    const page = Math.max(Number(q.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(q.pageSize) || 50, 1), 200);

    const where = {
      schoolId,
      ...(entity ? { entity } : {}),
      ...(action ? { action } : {}),
      ...(userId ? { userId } : {}),
      ...(from && !Number.isNaN(from.getTime()) ? { createdAt: { gte: from } } : {}),
      ...(to && !Number.isNaN(to.getTime())
        ? { createdAt: { ...(from ? { gte: from } : {}), lte: to } }
        : {}),
    };

    const [total, logs, entities] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.auditLog.groupBy({
        by: ["entity"],
        where: { schoolId },
        _count: { _all: true },
      }),
    ]);

    res.json({
      logs,
      total,
      page,
      pageSize,
      entities: entities.map((e) => e.entity).sort(),
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load audit log");
  }
}
