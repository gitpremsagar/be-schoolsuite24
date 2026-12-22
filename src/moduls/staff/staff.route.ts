import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  createStaff,
  deleteStaff,
  getMyStaffProfile,
  getStaff,
  getStaffIdCard,
  listStaff,
  listStaffIdCards,
  purgeStaff,
  rotateStaffIdCard,
  setStaffIdCardScanAccess,
  updateStaff,
} from "./staff.controller.js";

import { bulkCreateStaff } from "./staff-import.controller.js";

const router = Router();

router.use(requireAuth, requireSchoolAccess, requireActiveSubscription);

router.get(
  "/me",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  getMyStaffProfile,
);
router.use(requirePermission("staff"));
router.post("/bulk", requireRoles("ADMIN"), bulkCreateStaff);
router.get("/", requireRoles("ADMIN"), listStaff);
router.post("/", requireRoles("ADMIN"), createStaff);
router.get("/id-cards", requireRoles("ADMIN"), listStaffIdCards);
router.get("/:id/id-card", requireRoles("ADMIN"), getStaffIdCard);
router.post("/:id/id-card/rotate", requireRoles("ADMIN"), rotateStaffIdCard);
router.patch(
  "/:id/id-card-scan",
  requireRoles("ADMIN"),
  setStaffIdCardScanAccess,
);
router.get("/:id", requireRoles("ADMIN"), getStaff);
router.patch("/:id", requireRoles("ADMIN"), updateStaff);
router.delete("/:id", requireRoles("ADMIN"), deleteStaff);
router.post("/:id/purge", requireRoles("ADMIN"), purgeStaff);

export default router;
