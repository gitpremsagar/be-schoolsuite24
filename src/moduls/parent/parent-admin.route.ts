import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  inviteParents,
  linkParent,
  listParentLinks,
  resetParentPassword,
  unlinkParent,
} from "./parent-admin.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN"),
  requirePermission("students"),
);

router.get("/", listParentLinks);
router.post("/invite", inviteParents);
router.post("/students/:id/link", linkParent);
router.delete("/students/:id/links/:parentUserId", unlinkParent);
router.post("/:parentUserId/reset-password", resetParentPassword);

export default router;
