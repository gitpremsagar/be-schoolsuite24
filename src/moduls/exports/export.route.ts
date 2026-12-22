import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import { exportDataset } from "./export.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("reports"),
);

router.get("/", exportDataset);

export default router;
