import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  getChildAttendance,
  getChildFees,
  getChildHomework,
  getChildOverview,
  getChildReceipt,
  getChildReportCard,
  getChildResults,
  getChildTimetable,
  getPortalHolidays,
  listChildren,
} from "./portal.controller.js";

/** Read-only family portal used by parents and students. */
const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("PARENT", "STUDENT"),
);

router.get("/children", listChildren);
router.get("/holidays", getPortalHolidays);
router.get("/children/:id/overview", getChildOverview);
router.get("/children/:id/attendance", getChildAttendance);
router.get("/children/:id/fees", getChildFees);
router.get("/children/:id/receipts/:kind/:paymentId", getChildReceipt);
router.get("/children/:id/results", getChildResults);
router.get("/children/:id/report-card", getChildReportCard);
router.get("/children/:id/timetable", getChildTimetable);
router.get("/children/:id/homework", getChildHomework);

export default router;
