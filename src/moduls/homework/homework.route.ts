import { Router } from "express";
import {
  requireActiveSubscription,
  requireAuth,
  requirePermission,
  requireRoles,
  requireSchoolAccess,
} from "../../middleware/auth.js";
import {
  createHomework,
  deleteHomework,
  listHomework,
} from "./homework.controller.js";

const router = Router();

router.use(
  requireAuth,
  requireSchoolAccess,
  requireActiveSubscription,
  requireRoles("ADMIN", "TEACHER"),
  requirePermission("notices"),
);

router.get("/", listHomework);
router.post("/", createHomework);
router.delete("/:id", deleteHomework);

export default router;
