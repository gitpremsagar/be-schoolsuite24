import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  createNotice,
  deleteNotice,
  listNotices,
  updateNotice,
} from "./notice.controller.js";

const router = Router();

router.use(requireAuth, requireSchoolAccess, requireActiveSubscription);

router.get(
  "/",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE", "STUDENT", "PARENT"),
  listNotices,
);
router.post(
  "/",
  requireRoles("ADMIN", "TEACHER"),
  requirePermission("notices"),
  createNotice,
);
router.patch("/:id", requireRoles("ADMIN"), requirePermission("notices"), updateNotice);
router.delete(
  "/:id",
  requireRoles("ADMIN", "TEACHER"),
  requirePermission("notices"),
  deleteNotice,
);

export default router;
