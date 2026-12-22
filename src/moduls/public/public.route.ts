import { Router } from "express";
import { getPublicSchool, submitPublicAdmission } from "./public.controller.js";

/** Unauthenticated endpoints (rate limited in the controllers). */
const router = Router();

router.get("/schools/:key", getPublicSchool);
router.post("/schools/:key/admissions", submitPublicAdmission);

export default router;
