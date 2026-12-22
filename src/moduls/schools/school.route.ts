import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  getMySchool,
  getOnboarding,
  requestDataDeletion,
  getSchoolDashboard,
  updateMySchool,
} from "./school.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE", "STUDENT", "PARENT"),
);

router.get("/me", getMySchool);
router.patch("/me", requireRoles("ADMIN"), requirePermission("settings"), updateMySchool);
router.get("/dashboard", requireRoles("ADMIN"), getSchoolDashboard);
router.get("/onboarding", requireRoles("ADMIN"), getOnboarding);
router.post("/me/deletion-request", requireRoles("ADMIN"), requestDataDeletion);

export default router;
