import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import {
  getPreferences,
  listNotifications,
  markNotificationsRead,
  subscribePush,
  unsubscribePush,
  updatePreferences,
} from "./notification.controller.js";

const router = Router();

router.use(requireAuth);

router.get("/", listNotifications);
router.post("/read", markNotificationsRead);
router.get("/preferences", getPreferences);
router.patch("/preferences", updatePreferences);
router.post("/push/subscribe", subscribePush);
router.post("/push/unsubscribe", unsubscribePush);

export default router;
