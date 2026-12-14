import type { Request, Response } from "express";
export declare function getClassAttendance(req: Request, res: Response): Promise<void>;
/** Full-month student attendance register for a class, or all classes. */
export declare function getClassMonthlyAttendance(req: Request, res: Response): Promise<void>;
/** Bulk save student attendance marks across multiple days. */
export declare function upsertStudentMonthlyAttendance(req: Request, res: Response): Promise<void>;
export declare function upsertStudentAttendance(req: Request, res: Response): Promise<void>;
export declare function punchIn(req: Request, res: Response): Promise<void>;
export declare function punchOut(req: Request, res: Response): Promise<void>;
/** The school-wide QR secret staff scan to punch in/out. */
export declare function getStaffPunchQr(req: Request, res: Response): Promise<void>;
/** Issue a new secret so every previously printed poster stops working. */
export declare function rotateStaffPunchQr(req: Request, res: Response): Promise<void>;
/**
 * Punch in or out by scanning the school QR poster. The scan only proves the
 * staff member is at school; identity comes from the access token.
 */
export declare function qrPunch(req: Request, res: Response): Promise<void>;
/**
 * Admin or a delegated staff member scans a staff ID-card QR to punch that
 * staff member in or out. First scan of the day punches in; the next punches out.
 */
export declare function idCardPunch(req: Request, res: Response): Promise<void>;
export declare function getMyStaffAttendanceToday(req: Request, res: Response): Promise<void>;
/** Own staff attendance month register (teacher/employee self-service). */
export declare function getMyStaffMonthlyAttendance(req: Request, res: Response): Promise<void>;
export declare function listStaffAttendance(req: Request, res: Response): Promise<void>;
/** Full-month staff attendance register for the school. */
export declare function getStaffMonthlyAttendance(req: Request, res: Response): Promise<void>;
/** Attendance detail for one staff member across an inclusive date range. */
export declare function getStaffAttendanceRange(req: Request, res: Response): Promise<void>;
/** Bulk save staff attendance marks across multiple days. */
export declare function upsertStaffMonthlyAttendance(req: Request, res: Response): Promise<void>;
export declare function getMyStudentAttendance(req: Request, res: Response): Promise<void>;
export declare function upsertStaffDayAttendance(req: Request, res: Response): Promise<void>;
/** @deprecated Prefer upsertStaffDayAttendance */
export declare function correctStaffAttendance(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=attendance.controller.d.ts.map