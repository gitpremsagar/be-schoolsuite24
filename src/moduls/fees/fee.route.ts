import { Router } from "express";
import {
  requireAuth,
  requireActiveSubscription,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  getFeeRegister,
  listGradeFees,
  upsertGradeFees,
  upsertStudentFeePayment,
  updateStudentFeeReceipt,
} from "./fee.controller.js";
import {
  getDefaulters,
  getEventFeeReceipt,
  getStudentFeeReceipt,
  sendFeeReminders,
} from "./fee-reports.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("fees"),
);

router.get("/register", getFeeRegister);
router.get("/grades", listGradeFees);
router.put("/grades", upsertGradeFees);
router.put("/payments", upsertStudentFeePayment);
router.patch("/payments/:paymentId/receipt", updateStudentFeeReceipt);
router.get("/defaulters", getDefaulters);
router.post("/reminders", sendFeeReminders);
router.post("/payments/:paymentId/receipt-data", getStudentFeeReceipt);
router.post("/event-payments/:paymentId/receipt-data", getEventFeeReceipt);

export default router;
