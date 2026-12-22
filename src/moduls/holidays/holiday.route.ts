import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  createHoliday,
  deleteHoliday,
  listHolidays,
} from "./holiday.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("attendance"),
);

router.get("/", listHolidays);
router.post("/", createHoliday);
router.delete("/:id", deleteHoliday);

export default router;
