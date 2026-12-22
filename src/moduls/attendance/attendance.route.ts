import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  correctStaffAttendance,
  getClassAttendance,
  getClassMonthlyAttendance,
  getMyStaffAttendanceToday,
  getMyStaffMonthlyAttendance,
  getMyStudentAttendance,
  getStaffMonthlyAttendance,
  getStaffAttendanceRange,
  getStaffPunchQr,
  idCardPunch,
  listStaffAttendance,
  punchIn,
  punchOut,
  qrPunch,
  rotateStaffPunchQr,
  upsertStaffDayAttendance,
  upsertStaffMonthlyAttendance,
  upsertStudentAttendance,
  upsertStudentMonthlyAttendance,
} from "./attendance.controller.js";

const router = Router();
const attPerm = requirePermission("attendance");

router.use(requireAuth, requireSchoolAccess, requireActiveSubscription);

router.get(
  "/students/month",
  requireRoles("ADMIN", "TEACHER"), attPerm,
  getClassMonthlyAttendance,
);
router.post(
  "/students/month",
  requireRoles("ADMIN", "TEACHER"), attPerm,
  upsertStudentMonthlyAttendance,
);
router.get(
  "/students",
  requireRoles("ADMIN", "TEACHER"), attPerm,
  getClassAttendance,
);
router.post(
  "/students",
  requireRoles("ADMIN", "TEACHER"), attPerm,
  upsertStudentAttendance,
);
router.get("/students/me", requireRoles("STUDENT"), getMyStudentAttendance);

router.get(
  "/staff/me/month",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  getMyStaffMonthlyAttendance,
);
router.get(
  "/staff/month",
  requireRoles("ADMIN"), attPerm,
  getStaffMonthlyAttendance,
);
router.get(
  "/staff/:staffProfileId/range",
  requireRoles("ADMIN"), attPerm,
  getStaffAttendanceRange,
);
router.post(
  "/staff/month",
  requireRoles("ADMIN"), attPerm,
  upsertStaffMonthlyAttendance,
);
router.post(
  "/staff/day",
  requireRoles("ADMIN"), attPerm,
  upsertStaffDayAttendance,
);
router.get(
  "/staff/today",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  getMyStaffAttendanceToday,
);
router.post(
  "/staff/punch-in",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  punchIn,
);
router.post(
  "/staff/punch-out",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  punchOut,
);
router.get("/staff/qr", requireRoles("ADMIN"), attPerm, getStaffPunchQr);
router.post("/staff/qr/rotate", requireRoles("ADMIN"), attPerm, rotateStaffPunchQr);
router.post(
  "/staff/qr-punch",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  qrPunch,
);
router.post(
  "/staff/id-card-punch",
  requireRoles("ADMIN", "TEACHER", "EMPLOYEE"),
  idCardPunch,
);
router.get("/staff", requireRoles("ADMIN"), attPerm, listStaffAttendance);
router.post("/staff/correct", requireRoles("ADMIN"), attPerm, correctStaffAttendance);

export default router;
