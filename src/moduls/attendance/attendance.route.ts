import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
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

router.use(requireAuth, requireSchoolAccess, requireActiveSubscription);

router.get(
  "/students/month",
  requireRoles("ADMIN", "TEACHER"),
  getClassMonthlyAttendance,
);
router.post(
  "/students/month",
  requireRoles("ADMIN", "TEACHER"),
  upsertStudentMonthlyAttendance,
);
router.get(
  "/students",
  requireRoles("ADMIN", "TEACHER"),
  getClassAttendance,
);
router.post(
  "/students",
  requireRoles("ADMIN", "TEACHER"),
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
  requireRoles("ADMIN"),
  getStaffMonthlyAttendance,
);
router.get(
  "/staff/:staffProfileId/range",
  requireRoles("ADMIN"),
  getStaffAttendanceRange,
);
router.post(
  "/staff/month",
  requireRoles("ADMIN"),
  upsertStaffMonthlyAttendance,
);
router.post(
  "/staff/day",
  requireRoles("ADMIN"),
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
router.get("/staff/qr", requireRoles("ADMIN"), getStaffPunchQr);
router.post("/staff/qr/rotate", requireRoles("ADMIN"), rotateStaffPunchQr);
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
router.get("/staff", requireRoles("ADMIN"), listStaffAttendance);
router.post("/staff/correct", requireRoles("ADMIN"), correctStaffAttendance);

export default router;
