import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@prisma/client";
import { verifyAccessToken } from "../moduls/auth/token.js";
import { prisma } from "../lib/prisma.js";
import { AppError, forbidden, unauthorized } from "../lib/errors.js";
import type { PermissionKey } from "../lib/permissions.js";

export type AuthUser = {
  userId: string;
  email: string;
  role: UserRole;
  schoolId: string | null;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Access token required" });
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    res.status(401).json({ error: "Access token required" });
    return;
  }

  try {
    const payload = verifyAccessToken(token);

    // Reject tokens issued before the credentials last changed, so a password
    // reset or similar event signs the account out everywhere immediately.
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { tokenVersion: true, isActive: true },
    });
    if (!user || !user.isActive) {
      res.status(401).json({ error: "Invalid or expired access token" });
      return;
    }
    if ((user.tokenVersion ?? 0) !== payload.tokenVersion) {
      res.status(401).json({
        error: "Your session has expired. Please sign in again.",
      });
      return;
    }

    req.user = {
      userId: payload.userId,
      email: payload.email,
      role: payload.role,
      schoolId: payload.schoolId,
    };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired access token" });
  }
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}

/**
 * Restrict sub-admins to the areas they were granted. Only affects ADMIN users:
 * the school owner and admins with no explicit permissions keep full access,
 * and other roles are already limited by requireRoles.
 */
export function requirePermission(key: PermissionKey) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = req.user;
      if (!auth) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      if (auth.role !== "ADMIN") {
        next();
        return;
      }
      const user = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { permissions: true, schoolId: true },
      });
      const permissions = user?.permissions ?? [];
      if (permissions.length === 0 || permissions.includes(key)) {
        next();
        return;
      }
      if (user?.schoolId) {
        const school = await prisma.school.findUnique({
          where: { id: user.schoolId },
          select: { ownerId: true },
        });
        if (school?.ownerId === auth.userId) {
          next();
          return;
        }
      }
      res.status(403).json({
        error: "You do not have permission to access this area",
        code: "PERMISSION_DENIED",
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to verify permissions" });
    }
  };
}

/** Ensure school users operate only within their school. Super admin bypasses. */
export function requireSchoolAccess(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (req.user.role === "SUPER_ADMIN") {
    next();
    return;
  }
  if (!req.user.schoolId) {
    res.status(403).json({ error: "School membership required" });
    return;
  }
  next();
}

/**
 * Block school users when subscription access is disabled.
 * Super admin always passes. Applied to school operational routes.
 */
export async function requireActiveSubscription(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    if (!req.user) {
      throw unauthorized();
    }
    if (req.user.role === "SUPER_ADMIN") {
      next();
      return;
    }
    if (!req.user.schoolId) {
      throw forbidden("School membership required");
    }

    const subscription = await prisma.schoolSubscription.findUnique({
      where: { schoolId: req.user.schoolId },
    });

    if (!subscription) {
      throw forbidden("No subscription found for this school");
    }

    const statusOk =
      subscription.status === "TRIAL" || subscription.status === "ACTIVE";
    if (!subscription.isAccessEnabled || !statusOk) {
      res.status(403).json({
        error: "School access is disabled. Please renew your subscription.",
        code: "SUBSCRIPTION_INACTIVE",
        subscription: {
          status: subscription.status,
          isAccessEnabled: subscription.isAccessEnabled,
          trialEndsAt: subscription.trialEndsAt,
          currentPeriodEnd: subscription.currentPeriodEnd,
        },
      });
      return;
    }

    next();
  } catch (error) {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Failed to verify subscription" });
  }
}

export function getAuthUser(req: Request): AuthUser {
  if (!req.user) {
    throw unauthorized();
  }
  return req.user;
}

export function requireSchoolId(req: Request): string {
  const user = getAuthUser(req);
  if (user.role === "SUPER_ADMIN") {
    const fromQuery = req.query.schoolId;
    if (typeof fromQuery === "string" && fromQuery) {
      return fromQuery;
    }
    const fromBody = (req.body as { schoolId?: string } | undefined)?.schoolId;
    if (fromBody) {
      return fromBody;
    }
    throw forbidden("schoolId is required for this action");
  }
  if (!user.schoolId) {
    throw forbidden("School membership required");
  }
  return user.schoolId;
}
