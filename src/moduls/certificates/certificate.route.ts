import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  getCertificate,
  issueCertificate,
  listCertificates,
} from "./certificate.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("documents"),
);

router.get("/", listCertificates);
router.post("/", issueCertificate);
router.get("/:id", getCertificate);

export default router;
