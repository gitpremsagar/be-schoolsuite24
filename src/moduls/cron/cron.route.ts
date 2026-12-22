import { Router } from "express";
import { runDailyJobs } from "./cron.controller.js";

const router = Router();

// Vercel Cron issues GET with `Authorization: Bearer $CRON_SECRET`.
router.get("/daily", runDailyJobs);
router.post("/daily", runDailyJobs);

export default router;
