import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import { listAuditLogs } from "./audit.controller.js";

const router = Router();

// "settings" is reserved for full-access admins, so sub-admins cannot read the trail.
router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("settings"),
);

router.get("/", listAuditLogs);

export default router;
