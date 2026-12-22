import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  createAdmission,
  deleteAdmission,
  enrollAdmission,
  listAdmissions,
  updateAdmission,
} from "./admission.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("admissions"),
);

router.get("/", listAdmissions);
router.post("/", createAdmission);
router.patch("/:id", updateAdmission);
router.delete("/:id", deleteAdmission);
router.post("/:id/enroll", enrollAdmission);

export default router;
