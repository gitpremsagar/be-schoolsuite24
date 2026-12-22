import type { Request, Response } from "express";
import { prisma } from "../../lib/prisma.js";
import { config } from "../../lib/config.js";
import { badRequest } from "../../lib/errors.js";
import { getAuthUser } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { isPushConfigured } from "./notification.service.js";

export async function listNotifications(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const unreadOnly = req.query.unread === "1" || req.query.unread === "true";

    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: auth.userId, ...(unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: "desc" },
        take: limit,
      }),
      prisma.notification.count({
        where: { userId: auth.userId, readAt: null },
      }),
    ]);
    res.json({ notifications, unreadCount });
  } catch (error) {
    handleControllerError(res, error, "Failed to load notifications");
  }
}

export async function markNotificationsRead(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const { ids, all } = req.body as { ids?: string[]; all?: boolean };
    if (!all && (!Array.isArray(ids) || ids.length === 0)) {
      throw badRequest("Provide ids or all=true");
    }
    const result = await prisma.notification.updateMany({
      where: {
        userId: auth.userId,
        readAt: null,
        ...(all ? {} : { id: { in: (ids ?? []).filter((i) => typeof i === "string") } }),
      },
      data: { readAt: new Date() },
    });
    res.json({ ok: true, updated: result.count });
  } catch (error) {
    handleControllerError(res, error, "Failed to update notifications");
  }
}

export async function getPreferences(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { notifyEmail: true, notifyPush: true },
    });
    const subscriptions = await prisma.pushSubscription.count({
      where: { userId: auth.userId },
    });
    res.json({
      notifyEmail: user?.notifyEmail ?? true,
      notifyPush: user?.notifyPush ?? true,
      pushConfigured: isPushConfigured(),
      publicKey: config.vapid.publicKey || null,
      pushDevices: subscriptions,
    });
  } catch (error) {
    handleControllerError(res, error, "Failed to load preferences");
  }
}

export async function updatePreferences(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const { notifyEmail, notifyPush } = req.body as {
      notifyEmail?: boolean;
      notifyPush?: boolean;
    };
    await prisma.user.update({
      where: { id: auth.userId },
      data: {
        ...(typeof notifyEmail === "boolean" ? { notifyEmail } : {}),
        ...(typeof notifyPush === "boolean" ? { notifyPush } : {}),
      },
    });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to update preferences");
  }
}

export async function subscribePush(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const { endpoint, keys } = req.body as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    if (!endpoint || !keys?.p256dh || !keys.auth) {
      throw badRequest("endpoint and keys are required");
    }
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: {
        userId: auth.userId,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent: req.headers["user-agent"] ?? null,
      },
      update: {
        userId: auth.userId,
        p256dh: keys.p256dh,
        auth: keys.auth,
      },
    });
    res.status(201).json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to save push subscription");
  }
}

export async function unsubscribePush(req: Request, res: Response) {
  try {
    const auth = getAuthUser(req);
    const { endpoint } = req.body as { endpoint?: string };
    if (!endpoint) throw badRequest("endpoint is required");
    await prisma.pushSubscription.deleteMany({
      where: { endpoint, userId: auth.userId },
    });
    res.json({ ok: true });
  } catch (error) {
    handleControllerError(res, error, "Failed to remove push subscription");
  }
}
