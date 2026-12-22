import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import { getReportCards, saveReportCardRemarks } from "./report.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN", "TEACHER"),
  requirePermission("documents"),
);

router.get("/report-cards", getReportCards);
router.put("/report-cards/remarks", saveReportCardRemarks);

export default router;
