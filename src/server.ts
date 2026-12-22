import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import type { NextFunction, Request, Response } from "express";
import authRoutes from "./moduls/auth/auth.route.js";
import userRoutes from "./moduls/users/user.route.js";
import platformRoutes from "./moduls/platform/platform.route.js";
import schoolRoutes from "./moduls/schools/school.route.js";
import academicYearRoutes from "./moduls/academic-years/academic-year.route.js";
import classRoutes from "./moduls/classes/class.route.js";
import chapterRoutes from "./moduls/chapters/chapter.route.js";
import subjectRoutes from "./moduls/subjects/subject.route.js";
import studentRoutes from "./moduls/students/student.route.js";
import staffRoutes from "./moduls/staff/staff.route.js";
import attendanceRoutes from "./moduls/attendance/attendance.route.js";
import billingRoutes from "./moduls/billing/billing.route.js";
import feeRoutes from "./moduls/fees/fee.route.js";
import eventFeeRoutes from "./moduls/event-fees/event-fee.route.js";
import holidayRoutes from "./moduls/holidays/holiday.route.js";
import examRoutes from "./moduls/exams/exam.route.js";
import notificationRoutes from "./moduls/notifications/notification.route.js";
import portalRoutes from "./moduls/parent/portal.route.js";
import parentAdminRoutes from "./moduls/parent/parent-admin.route.js";
import noticeRoutes from "./moduls/notices/notice.route.js";
import reportRoutes from "./moduls/reports/report.route.js";
import certificateRoutes from "./moduls/certificates/certificate.route.js";
import admissionRoutes from "./moduls/admissions/admission.route.js";
import publicRoutes from "./moduls/public/public.route.js";
import cronRoutes from "./moduls/cron/cron.route.js";
import auditRoutes from "./moduls/audit/audit.route.js";
import homeworkRoutes from "./moduls/homework/homework.route.js";
import exportRoutes from "./moduls/exports/export.route.js";
import { AppError } from "./lib/errors.js";
import { config } from "./lib/config.js";

const app = express();

// Behind Vercel/proxies: needed so req.ip (rate limiting) is the real client address.
app.set("trust proxy", 1);

app.use(
  cors({
    origin: [process.env.FRONTEND_ORIGIN ?? "http://localhost:3000", "https://www.schoolsuite24.com", "https://schoolsuite24.com"],
    credentials: true,
  }),
);
// Bulk imports (hundreds of students) exceed the 100kb default.
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/", (_req, res) => {
  res.json({ name: "School ERP API", status: "ok" });
});

app.use("/auth", authRoutes);
app.use("/platform", platformRoutes);
app.use("/schools", schoolRoutes);
app.use("/academic-years", academicYearRoutes);
app.use(
  "/classes/:id/subjects/:subjectId/chapters",
  chapterRoutes,
);
app.use("/classes", classRoutes);
app.use("/subjects", subjectRoutes);
app.use("/students", studentRoutes);
app.use("/staff", staffRoutes);
app.use("/attendance", attendanceRoutes);
app.use("/billing", billingRoutes);
app.use("/fees", feeRoutes);
app.use("/event-fees", eventFeeRoutes);
app.use("/holidays", holidayRoutes);
app.use("/exams", examRoutes);
app.use("/users", userRoutes);
app.use("/notifications", notificationRoutes);
app.use("/portal", portalRoutes);
app.use("/parents", parentAdminRoutes);
app.use("/notices", noticeRoutes);
app.use("/reports", reportRoutes);
app.use("/certificates", certificateRoutes);
app.use("/admissions", admissionRoutes);
app.use("/public", publicRoutes);
app.use("/cron", cronRoutes);
app.use("/audit", auditRoutes);
app.use("/homework", homeworkRoutes);
app.use("/exports", exportRoutes);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`Server is running on port ${port}\nhttp://localhost:${port}`);
});

void config;
