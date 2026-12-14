import { randomBytes } from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { config } from "../../lib/config.js";
import { toUtcDay, utcDayKey, utcMonthRange, addDays } from "../../lib/dates.js";
import { listHolidayKeysForMonth, listHolidayKeysForRange } from "../../lib/holidays.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { getAuthUser, requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
function parseYearMonth(req) {
    const year = Number(req.query.year);
    const month = Number(req.query.month);
    if (!Number.isInteger(year) || !Number.isInteger(month)) {
        throw badRequest("year and month are required (month is 1-12)");
    }
    if (month < 1 || month > 12) {
        throw badRequest("month must be between 1 and 12");
    }
    return { year, month };
}
/** Fallback staff work window when the school has not configured one. */
const DEFAULT_STAFF_WORK_START = "09:00";
const DEFAULT_STAFF_WORK_END = "17:00";
const MIN_PUNCH_GAP_MS = 5 * 60 * 1000;
function assertMinPunchGap(punchIn, punchOut) {
    if (punchOut.getTime() - punchIn.getTime() < MIN_PUNCH_GAP_MS) {
        throw badRequest("Punch out must be at least 5 minutes after punch in");
    }
}
export async function getClassAttendance(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const classId = typeof req.query.classId === "string" ? req.query.classId : undefined;
        const dateStr = typeof req.query.date === "string" ? req.query.date : undefined;
        if (!classId || !dateStr) {
            throw badRequest("classId and date are required");
        }
        const date = toUtcDay(dateStr);
        const klass = await prisma.class.findFirst({
            where: { id: classId, schoolId },
        });
        if (!klass) {
            throw notFound("Class not found");
        }
        const enrollments = await prisma.enrollment.findMany({
            where: {
                schoolId,
                classId,
                isActive: true,
                academicYearId: klass.academicYearId,
            },
            include: {
                studentProfile: {
                    include: {
                        user: { select: { id: true, name: true, email: true } },
                    },
                },
            },
            orderBy: { rollNumber: "asc" },
        });
        const existing = await prisma.studentAttendance.findMany({
            where: { schoolId, classId, date },
        });
        const byStudent = new Map(existing.map((row) => [row.studentProfileId, row]));
        res.json({
            classId,
            date,
            academicYearId: klass.academicYearId,
            records: enrollments.map((e) => ({
                enrollmentId: e.id,
                studentProfileId: e.studentProfileId,
                rollNumber: e.rollNumber,
                student: e.studentProfile,
                attendance: byStudent.get(e.studentProfileId) ?? null,
            })),
            summary: {
                present: existing.filter((r) => r.status === "PRESENT").length,
                absent: existing.filter((r) => r.status === "ABSENT").length,
                unmarked: enrollments.length - existing.length,
            },
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load class attendance");
    }
}
/** Full-month student attendance register for a class, or all classes. */
export async function getClassMonthlyAttendance(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const classId = typeof req.query.classId === "string" && req.query.classId.trim()
            ? req.query.classId
            : undefined;
        const { year, month } = parseYearMonth(req);
        const { start, end, daysInMonth } = utcMonthRange(year, month);
        const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
        let enrollments;
        if (classId) {
            const klass = await prisma.class.findFirst({
                where: { id: classId, schoolId },
            });
            if (!klass) {
                throw notFound("Class not found");
            }
            enrollments = await prisma.enrollment.findMany({
                where: {
                    schoolId,
                    classId,
                    isActive: true,
                    academicYearId: klass.academicYearId,
                },
                include: {
                    class: { select: { id: true, classLevel: true, section: true } },
                    studentProfile: {
                        include: {
                            user: { select: { id: true, name: true, email: true } },
                        },
                    },
                },
                orderBy: { rollNumber: "asc" },
            });
        }
        else {
            const currentYear = await prisma.academicYear.findFirst({
                where: { schoolId, isCurrent: true },
            });
            enrollments = await prisma.enrollment.findMany({
                where: {
                    schoolId,
                    isActive: true,
                    ...(currentYear ? { academicYearId: currentYear.id } : {}),
                },
                include: {
                    class: { select: { id: true, classLevel: true, section: true } },
                    studentProfile: {
                        include: {
                            user: { select: { id: true, name: true, email: true } },
                        },
                    },
                },
                orderBy: [{ class: { classLevel: "asc" } }, { rollNumber: "asc" }],
            });
        }
        const existing = await prisma.studentAttendance.findMany({
            where: {
                schoolId,
                date: { gte: start, lte: end },
                ...(classId ? { classId } : {}),
            },
        });
        const byStudentDay = new Map();
        for (const row of existing) {
            byStudentDay.set(`${row.studentProfileId}:${utcDayKey(row.date)}`, row.status);
        }
        const holidays = await listHolidayKeysForMonth(schoolId, year, month);
        res.json({
            classId: classId ?? null,
            year,
            month,
            daysInMonth,
            days,
            holidays,
            students: enrollments.map((e) => {
                const dayMarks = {};
                for (const day of days) {
                    const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                    dayMarks[String(day)] =
                        byStudentDay.get(`${e.studentProfileId}:${key}`) ?? null;
                }
                return {
                    enrollmentId: e.id,
                    studentProfileId: e.studentProfileId,
                    classId: e.classId,
                    classLevel: e.class.classLevel,
                    className: formatClassLabel(e.class.classLevel, e.class.section),
                    section: e.class.section,
                    rollNumber: e.rollNumber,
                    name: e.studentProfile.user.name,
                    email: e.studentProfile.user.email,
                    isCurrentlyStudying: e.studentProfile.isCurrentlyStudying,
                    days: dayMarks,
                };
            }),
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load monthly attendance");
    }
}
/** Bulk save student attendance marks across multiple days. */
export async function upsertStudentMonthlyAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const schoolId = requireSchoolId(req);
        const { classId: bodyClassId, records } = req.body;
        if (!Array.isArray(records) || records.length === 0) {
            throw badRequest("non-empty records are required");
        }
        for (const record of records) {
            if (!record.studentProfileId ||
                !record.date ||
                (record.status !== "PRESENT" && record.status !== "ABSENT")) {
                throw badRequest("Each record needs studentProfileId, date, and status PRESENT|ABSENT");
            }
            if (!bodyClassId && !record.classId) {
                throw badRequest("classId is required on the body or each record");
            }
        }
        const classIds = [
            ...new Set(records.map((r) => r.classId ?? bodyClassId).filter(Boolean)),
        ];
        const classes = await prisma.class.findMany({
            where: { schoolId, id: { in: classIds } },
        });
        if (classes.length !== classIds.length) {
            throw notFound("One or more classes were not found");
        }
        const classById = new Map(classes.map((c) => [c.id, c]));
        if (auth.role === "TEACHER") {
            const staff = await prisma.staffProfile.findUnique({
                where: { userId: auth.userId },
            });
            if (!staff) {
                throw forbidden();
            }
            for (const cid of classIds) {
                const klass = classById.get(cid);
                const assigned = await prisma.classTeacher.findFirst({
                    where: { classId: cid, staffProfileId: staff.id },
                });
                const isHomeroom = klass.classTeacherId === auth.userId;
                if (!assigned && !isHomeroom) {
                    throw forbidden("You are not assigned to one of these classes");
                }
            }
        }
        const uniqueMonths = new Map();
        for (const record of records) {
            const d = toUtcDay(record.date);
            const y = d.getUTCFullYear();
            const m = d.getUTCMonth() + 1;
            uniqueMonths.set(`${y}-${m}`, { year: y, month: m });
        }
        const holidayKeySet = new Set();
        for (const { year, month } of uniqueMonths.values()) {
            const monthHolidays = await listHolidayKeysForMonth(schoolId, year, month);
            for (const h of monthHolidays)
                holidayKeySet.add(h);
        }
        const writableRecords = records.filter((r) => !holidayKeySet.has(utcDayKey(toUtcDay(r.date))));
        if (writableRecords.length === 0) {
            res.json({ count: 0, records: [], skippedHolidays: records.length });
            return;
        }
        const saved = await prisma.$transaction(writableRecords.map((record) => {
            const cid = record.classId ?? bodyClassId;
            const klass = classById.get(cid);
            const date = toUtcDay(record.date);
            return prisma.studentAttendance.upsert({
                where: {
                    studentProfileId_date: {
                        studentProfileId: record.studentProfileId,
                        date,
                    },
                },
                create: {
                    schoolId,
                    academicYearId: klass.academicYearId,
                    classId: cid,
                    studentProfileId: record.studentProfileId,
                    date,
                    status: record.status,
                    markedById: auth.userId,
                },
                update: {
                    status: record.status,
                    markedById: auth.userId,
                    classId: cid,
                    academicYearId: klass.academicYearId,
                },
            });
        }));
        res.json({
            count: saved.length,
            records: saved,
            skippedHolidays: records.length - writableRecords.length,
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to save monthly attendance");
    }
}
export async function upsertStudentAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const schoolId = requireSchoolId(req);
        const { classId, date: dateStr, records } = req.body;
        if (!classId || !dateStr || !Array.isArray(records)) {
            throw badRequest("classId, date, and records are required");
        }
        const date = toUtcDay(dateStr);
        const klass = await prisma.class.findFirst({
            where: { id: classId, schoolId },
        });
        if (!klass) {
            throw notFound("Class not found");
        }
        if (auth.role === "TEACHER") {
            const staff = await prisma.staffProfile.findUnique({
                where: { userId: auth.userId },
            });
            if (!staff) {
                throw forbidden();
            }
            const assigned = await prisma.classTeacher.findFirst({
                where: { classId, staffProfileId: staff.id },
            });
            const isHomeroom = klass.classTeacherId === auth.userId;
            if (!assigned && !isHomeroom) {
                throw forbidden("You are not assigned to this class");
            }
        }
        const saved = await prisma.$transaction(records.map((record) => prisma.studentAttendance.upsert({
            where: {
                studentProfileId_date: {
                    studentProfileId: record.studentProfileId,
                    date,
                },
            },
            create: {
                schoolId,
                academicYearId: klass.academicYearId,
                classId,
                studentProfileId: record.studentProfileId,
                date,
                status: record.status,
                markedById: auth.userId,
                notes: record.notes ?? null,
            },
            update: {
                status: record.status,
                markedById: auth.userId,
                notes: record.notes ?? null,
                classId,
                academicYearId: klass.academicYearId,
            },
        })));
        res.json({ records: saved });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to save student attendance");
    }
}
async function requireOwnStaffProfile(req) {
    const auth = getAuthUser(req);
    const staff = await prisma.staffProfile.findUnique({
        where: { userId: auth.userId },
    });
    if (!staff) {
        throw notFound("Staff profile not found");
    }
    return staff;
}
function findTodayStaffAttendance(staffProfileId, date) {
    return prisma.staffAttendance.findUnique({
        where: { staffProfileId_date: { staffProfileId, date } },
    });
}
async function createPunchIn(staff, schoolId, method, markedById) {
    const date = toUtcDay(new Date());
    const existing = await findTodayStaffAttendance(staff.id, date);
    if (existing) {
        throw badRequest("Already punched in today");
    }
    return prisma.staffAttendance.create({
        data: {
            schoolId,
            staffProfileId: staff.id,
            date,
            status: "PRESENT",
            punchInAt: new Date(),
            punchInMethod: method,
            ...(markedById ? { markedById } : {}),
        },
    });
}
async function applyPunchOut(staff, method, markedById) {
    const date = toUtcDay(new Date());
    const existing = await findTodayStaffAttendance(staff.id, date);
    if (!existing) {
        throw badRequest("Punch in first");
    }
    if (!existing.punchInAt || existing.status === "ABSENT") {
        throw badRequest("Cannot punch out without a present punch-in");
    }
    if (existing.punchOutAt) {
        throw badRequest("Already punched out today");
    }
    assertMinPunchGap(existing.punchInAt, new Date());
    return prisma.staffAttendance.update({
        where: { id: existing.id },
        data: {
            punchOutAt: new Date(),
            punchOutMethod: method,
            ...(markedById ? { markedById } : {}),
        },
    });
}
export async function punchIn(req, res) {
    try {
        const auth = getAuthUser(req);
        if (auth.role === "TEACHER") {
            throw badRequest("Teachers must punch in by scanning the school QR code");
        }
        const schoolId = requireSchoolId(req);
        const staff = await requireOwnStaffProfile(req);
        const record = await createPunchIn(staff, schoolId, "MANUAL");
        res.status(201).json({ attendance: record });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to punch in");
    }
}
export async function punchOut(req, res) {
    try {
        const staff = await requireOwnStaffProfile(req);
        const record = await applyPunchOut(staff, "MANUAL");
        res.json({ attendance: record });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to punch out");
    }
}
function buildQrPunchLink(secret) {
    return `${config.staffPunchQrLinkBase}?token=${encodeURIComponent(secret)}`;
}
function newQrSecret() {
    return randomBytes(24).toString("base64url");
}
async function getOrCreateStaffPunchQr(schoolId) {
    const existing = await prisma.staffPunchQr.findUnique({
        where: { schoolId },
    });
    if (existing) {
        return existing;
    }
    return prisma.staffPunchQr.create({
        data: { schoolId, secret: newQrSecret() },
    });
}
/** The school-wide QR secret staff scan to punch in/out. */
export async function getStaffPunchQr(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const qr = await getOrCreateStaffPunchQr(schoolId);
        res.json({
            qr: {
                token: qr.secret,
                link: buildQrPunchLink(qr.secret),
                rotatedAt: qr.rotatedAt,
            },
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load the punch QR code");
    }
}
/** Issue a new secret so every previously printed poster stops working. */
export async function rotateStaffPunchQr(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        await getOrCreateStaffPunchQr(schoolId);
        const secret = newQrSecret();
        const qr = await prisma.staffPunchQr.update({
            where: { schoolId },
            data: { secret, rotatedAt: new Date() },
        });
        res.json({
            qr: {
                token: qr.secret,
                link: buildQrPunchLink(qr.secret),
                rotatedAt: qr.rotatedAt,
            },
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to regenerate the punch QR code");
    }
}
/**
 * Punch in or out by scanning the school QR poster. The scan only proves the
 * staff member is at school; identity comes from the access token.
 */
export async function qrPunch(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const { token } = (req.body ?? {});
        if (typeof token !== "string" || !token.trim()) {
            throw badRequest("token is required");
        }
        const qr = await prisma.staffPunchQr.findUnique({ where: { schoolId } });
        if (!qr || qr.secret !== token.trim()) {
            throw badRequest("This QR code is not valid for your school");
        }
        const staff = await requireOwnStaffProfile(req);
        const date = toUtcDay(new Date());
        const existing = await findTodayStaffAttendance(staff.id, date);
        if (!existing) {
            const record = await createPunchIn(staff, schoolId, "QR");
            res.status(201).json({ action: "PUNCH_IN", attendance: record });
            return;
        }
        if (existing.punchOutAt) {
            throw badRequest("You have already punched in and out today");
        }
        const record = await applyPunchOut(staff, "QR");
        res.json({ action: "PUNCH_OUT", attendance: record });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to record the QR punch");
    }
}
function parseIdCardSecret(raw) {
    const value = raw.trim();
    if (!value)
        return null;
    const prefix = "schoolsuite-staff-id:";
    if (value.startsWith(prefix)) {
        const secret = value.slice(prefix.length).trim();
        return secret || null;
    }
    if (value.includes("://") || value.includes("token=") || /\s/.test(value)) {
        return null;
    }
    return value;
}
async function requireIdCardScanner(req, schoolId) {
    const auth = getAuthUser(req);
    if (auth.role === "ADMIN") {
        return auth;
    }
    const scanner = await prisma.staffProfile.findUnique({
        where: { userId: auth.userId },
        include: { user: { select: { isActive: true } } },
    });
    if (!scanner ||
        scanner.schoolId !== schoolId ||
        !scanner.canScanStaffIdCards ||
        !scanner.user.isActive ||
        !scanner.isCurrentlyWorking) {
        throw forbidden("You are not allowed to scan staff ID cards");
    }
    const today = await findTodayStaffAttendance(scanner.id, toUtcDay(new Date()));
    if (!today ||
        today.status !== "PRESENT" ||
        !today.punchInAt ||
        today.punchOutAt) {
        throw badRequest("Punch in yourself before scanning other staff");
    }
    return auth;
}
/**
 * Admin or a delegated staff member scans a staff ID-card QR to punch that
 * staff member in or out. First scan of the day punches in; the next punches out.
 */
export async function idCardPunch(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const auth = await requireIdCardScanner(req, schoolId);
        const { token } = (req.body ?? {});
        if (typeof token !== "string" || !token.trim()) {
            throw badRequest("token is required");
        }
        const secret = parseIdCardSecret(token);
        if (!secret) {
            throw badRequest("This QR code is not a staff ID card");
        }
        const staff = await prisma.staffProfile.findFirst({
            where: { idCardSecret: secret, schoolId },
            include: {
                user: { select: { id: true, name: true, isActive: true, role: true } },
            },
        });
        if (!staff) {
            throw badRequest("This ID card is not valid for your school");
        }
        if (!staff.user.isActive || !staff.isCurrentlyWorking) {
            throw badRequest("This staff member is not currently working");
        }
        if (staff.userId === auth.userId) {
            throw badRequest("You cannot scan your own ID card");
        }
        const date = toUtcDay(new Date());
        const existing = await findTodayStaffAttendance(staff.id, date);
        const staffSummary = {
            staffProfileId: staff.id,
            name: staff.user.name,
            employeeCode: staff.employeeCode,
            staffType: staff.staffType,
        };
        if (!existing) {
            const record = await createPunchIn(staff, schoolId, "ID_CARD", auth.userId);
            res.status(201).json({
                action: "PUNCH_IN",
                attendance: record,
                staff: staffSummary,
            });
            return;
        }
        if (existing.punchOutAt) {
            throw badRequest("This staff member has already punched in and out today");
        }
        const record = await applyPunchOut(staff, "ID_CARD", auth.userId);
        res.json({
            action: "PUNCH_OUT",
            attendance: record,
            staff: staffSummary,
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to record the ID card punch");
    }
}
export async function getMyStaffAttendanceToday(req, res) {
    try {
        const auth = getAuthUser(req);
        const staff = await prisma.staffProfile.findUnique({
            where: { userId: auth.userId },
        });
        if (!staff) {
            throw notFound("Staff profile not found");
        }
        const date = toUtcDay(new Date());
        const attendance = await prisma.staffAttendance.findUnique({
            where: {
                staffProfileId_date: {
                    staffProfileId: staff.id,
                    date,
                },
            },
        });
        res.json({ attendance, date });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to fetch attendance");
    }
}
/** Own staff attendance month register (teacher/employee self-service). */
export async function getMyStaffMonthlyAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const schoolId = requireSchoolId(req);
        const { year, month } = parseYearMonth(req);
        const { start, end, daysInMonth } = utcMonthRange(year, month);
        const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
        const staff = await prisma.staffProfile.findUnique({
            where: { userId: auth.userId },
            include: {
                user: { select: { id: true, name: true, email: true, role: true } },
            },
        });
        if (!staff || staff.schoolId !== schoolId) {
            throw notFound("Staff profile not found");
        }
        const records = await prisma.staffAttendance.findMany({
            where: {
                schoolId,
                staffProfileId: staff.id,
                date: { gte: start, lte: end },
            },
        });
        const byDay = new Map();
        for (const row of records) {
            byDay.set(utcDayKey(row.date), {
                status: row.status ?? "PRESENT",
                punchInAt: row.punchInAt,
                punchOutAt: row.punchOutAt,
                punchInMethod: row.punchInMethod ?? null,
                punchOutMethod: row.punchOutMethod ?? null,
                notes: row.notes ?? null,
            });
        }
        const dayMarks = {};
        for (const day of days) {
            const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
            const hit = byDay.get(key);
            dayMarks[String(day)] = hit
                ? {
                    status: hit.status,
                    punchInAt: hit.punchInAt ? hit.punchInAt.toISOString() : null,
                    punchOutAt: hit.punchOutAt ? hit.punchOutAt.toISOString() : null,
                    punchInMethod: hit.punchInMethod,
                    punchOutMethod: hit.punchOutMethod,
                    notes: hit.notes,
                }
                : null;
        }
        const school = await prisma.school.findUnique({
            where: { id: schoolId },
            select: { staffWorkStartTime: true, staffWorkEndTime: true },
        });
        res.json({
            year,
            month,
            daysInMonth,
            days,
            holidays: await listHolidayKeysForMonth(schoolId, year, month),
            workStartTime: staff.expectedPunchInTime ??
                school?.staffWorkStartTime ??
                DEFAULT_STAFF_WORK_START,
            workEndTime: staff.expectedPunchOutTime ??
                school?.staffWorkEndTime ??
                DEFAULT_STAFF_WORK_END,
            expectedPunchInTime: staff.expectedPunchInTime ?? null,
            expectedPunchOutTime: staff.expectedPunchOutTime ?? null,
            staff: {
                staffProfileId: staff.id,
                employeeCode: staff.employeeCode,
                staffType: staff.staffType,
                name: staff.user.name,
                email: staff.user.email,
                role: staff.user.role,
                days: dayMarks,
            },
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load your monthly attendance");
    }
}
export async function listStaffAttendance(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const from = typeof req.query.from === "string"
            ? toUtcDay(req.query.from)
            : toUtcDay(new Date());
        const to = typeof req.query.to === "string" ? toUtcDay(req.query.to) : from;
        const records = await prisma.staffAttendance.findMany({
            where: {
                schoolId,
                date: { gte: from, lte: to },
            },
            include: {
                staffProfile: {
                    omit: { idCardSecret: true },
                    include: {
                        user: { select: { id: true, name: true, email: true, role: true } },
                    },
                },
            },
            orderBy: [{ date: "desc" }, { punchInAt: "desc" }],
        });
        res.json({ records });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to list staff attendance");
    }
}
/** Full-month staff attendance register for the school. */
export async function getStaffMonthlyAttendance(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const { year, month } = parseYearMonth(req);
        const { start, end, daysInMonth } = utcMonthRange(year, month);
        const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
        const staff = await prisma.staffProfile.findMany({
            where: { schoolId },
            include: {
                user: { select: { id: true, name: true, email: true, role: true } },
            },
            orderBy: { employeeCode: "asc" },
        });
        const records = await prisma.staffAttendance.findMany({
            where: {
                schoolId,
                date: { gte: start, lte: end },
            },
        });
        const byStaffDay = new Map();
        for (const row of records) {
            byStaffDay.set(`${row.staffProfileId}:${utcDayKey(row.date)}`, {
                status: row.status ?? "PRESENT",
                punchInAt: row.punchInAt,
                punchOutAt: row.punchOutAt,
            });
        }
        res.json({
            year,
            month,
            daysInMonth,
            days,
            holidays: await listHolidayKeysForMonth(schoolId, year, month),
            staff: staff.map((s) => {
                const dayMarks = {};
                for (const day of days) {
                    const key = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                    const hit = byStaffDay.get(`${s.id}:${key}`);
                    dayMarks[String(day)] = hit
                        ? {
                            status: hit.status,
                            punchInAt: hit.punchInAt ? hit.punchInAt.toISOString() : null,
                            punchOutAt: hit.punchOutAt
                                ? hit.punchOutAt.toISOString()
                                : null,
                        }
                        : null;
                }
                return {
                    staffProfileId: s.id,
                    employeeCode: s.employeeCode,
                    staffType: s.staffType,
                    name: s.user.name,
                    email: s.user.email,
                    role: s.user.role,
                    days: dayMarks,
                };
            }),
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load staff monthly attendance");
    }
}
/** Parse an inclusive from/to day range from the query string. */
function parseDayRange(req) {
    const fromStr = typeof req.query.from === "string" ? req.query.from : "";
    const toStr = typeof req.query.to === "string" ? req.query.to : "";
    if (!fromStr || !toStr) {
        throw badRequest("from and to are required");
    }
    let from;
    let to;
    try {
        from = toUtcDay(fromStr);
        to = toUtcDay(toStr);
    }
    catch {
        throw badRequest("from and to must be valid dates");
    }
    if (from.getTime() > to.getTime()) {
        throw badRequest("from must be before or equal to to");
    }
    const dayCount = Math.floor((to.getTime() - from.getTime()) / 86400000) + 1;
    if (dayCount > 366) {
        throw badRequest("Date range cannot exceed 366 days");
    }
    return { from, to };
}
/** Attendance detail for one staff member across an inclusive date range. */
export async function getStaffAttendanceRange(req, res) {
    try {
        const schoolId = requireSchoolId(req);
        const rawStaffId = req.params.staffProfileId;
        const staffProfileId = Array.isArray(rawStaffId)
            ? rawStaffId[0]
            : rawStaffId;
        if (!staffProfileId) {
            throw badRequest("staffProfileId is required");
        }
        const { from, to } = parseDayRange(req);
        const staff = await prisma.staffProfile.findFirst({
            where: { id: staffProfileId, schoolId },
            include: {
                user: { select: { id: true, name: true, email: true, role: true } },
            },
        });
        if (!staff) {
            throw notFound("Staff member not found");
        }
        const records = await prisma.staffAttendance.findMany({
            where: { schoolId, staffProfileId, date: { gte: from, lte: to } },
            orderBy: { date: "asc" },
        });
        const byDay = new Map(records.map((row) => [utcDayKey(row.date), row]));
        const holidayKeys = await listHolidayKeysForRange(schoolId, from, to);
        const holidaySet = new Set(holidayKeys);
        const school = await prisma.school.findUnique({
            where: { id: schoolId },
            select: { staffWorkStartTime: true, staffWorkEndTime: true },
        });
        const staffOptions = await prisma.staffProfile.findMany({
            where: { schoolId },
            include: { user: { select: { name: true } } },
            orderBy: { employeeCode: "asc" },
        });
        const days = [];
        for (let cursor = from; cursor.getTime() <= to.getTime(); cursor = addDays(cursor, 1)) {
            const key = utcDayKey(cursor);
            const hit = byDay.get(key);
            days.push({
                date: key,
                day: cursor.getUTCDate(),
                weekday: cursor.getUTCDay(),
                isHoliday: holidaySet.has(key),
                status: hit?.status ?? null,
                punchInAt: hit?.punchInAt ? hit.punchInAt.toISOString() : null,
                punchOutAt: hit?.punchOutAt ? hit.punchOutAt.toISOString() : null,
                punchInMethod: hit?.punchInMethod ?? null,
                punchOutMethod: hit?.punchOutMethod ?? null,
                notes: hit?.notes ?? null,
            });
        }
        res.json({
            from: utcDayKey(from),
            to: utcDayKey(to),
            holidays: holidayKeys,
            workStartTime: staff.expectedPunchInTime ??
                school?.staffWorkStartTime ??
                DEFAULT_STAFF_WORK_START,
            workEndTime: staff.expectedPunchOutTime ??
                school?.staffWorkEndTime ??
                DEFAULT_STAFF_WORK_END,
            expectedPunchInTime: staff.expectedPunchInTime ?? null,
            expectedPunchOutTime: staff.expectedPunchOutTime ?? null,
            staffOptions: staffOptions.map((option) => ({
                staffProfileId: option.id,
                employeeCode: option.employeeCode,
                name: option.user.name,
                staffType: option.staffType,
            })),
            staff: {
                staffProfileId: staff.id,
                employeeCode: staff.employeeCode,
                staffType: staff.staffType,
                name: staff.user.name,
                email: staff.user.email,
                role: staff.user.role,
            },
            days,
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to load staff attendance detail");
    }
}
/** Bulk save staff attendance marks across multiple days. */
export async function upsertStaffMonthlyAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const schoolId = requireSchoolId(req);
        const { records } = req.body;
        if (!Array.isArray(records) || records.length === 0) {
            throw badRequest("non-empty records are required");
        }
        const staffIds = [...new Set(records.map((r) => r.staffProfileId))];
        const staffCount = await prisma.staffProfile.count({
            where: { schoolId, id: { in: staffIds } },
        });
        if (staffCount !== staffIds.length) {
            throw badRequest("One or more staff profiles are invalid for this school");
        }
        for (const record of records) {
            if (!record.staffProfileId || !record.date) {
                throw badRequest("Each record needs staffProfileId and date");
            }
            if (record.status != null &&
                record.status !== "PRESENT" &&
                record.status !== "ABSENT") {
                throw badRequest("status must be PRESENT, ABSENT, or null to clear");
            }
            if (record.status === "PRESENT") {
                if (!record.punchInAt) {
                    throw badRequest("punchInAt is required when status is PRESENT");
                }
                const punchIn = new Date(record.punchInAt);
                if (Number.isNaN(punchIn.getTime())) {
                    throw badRequest("Invalid punchInAt");
                }
                if (record.punchOutAt) {
                    const punchOut = new Date(record.punchOutAt);
                    if (Number.isNaN(punchOut.getTime())) {
                        throw badRequest("Invalid punchOutAt");
                    }
                    if (punchOut.getTime() < punchIn.getTime()) {
                        throw badRequest("punchOutAt must be after punchInAt");
                    }
                    assertMinPunchGap(punchIn, punchOut);
                }
            }
        }
        const uniqueMonths = new Map();
        for (const record of records) {
            const d = toUtcDay(record.date);
            const y = d.getUTCFullYear();
            const m = d.getUTCMonth() + 1;
            uniqueMonths.set(`${y}-${m}`, { year: y, month: m });
        }
        const holidayKeySet = new Set();
        for (const { year, month } of uniqueMonths.values()) {
            const monthHolidays = await listHolidayKeysForMonth(schoolId, year, month);
            for (const h of monthHolidays)
                holidayKeySet.add(h);
        }
        const writableRecords = records.filter((r) => !holidayKeySet.has(utcDayKey(toUtcDay(r.date))));
        if (writableRecords.length === 0) {
            res.json({ count: 0, records: [], skippedHolidays: records.length });
            return;
        }
        const saved = await prisma.$transaction(async (tx) => {
            const results = [];
            for (const record of writableRecords) {
                const date = toUtcDay(record.date);
                if (record.status == null) {
                    await tx.staffAttendance.deleteMany({
                        where: { staffProfileId: record.staffProfileId, date },
                    });
                    continue;
                }
                if (record.status === "ABSENT") {
                    const row = await tx.staffAttendance.upsert({
                        where: {
                            staffProfileId_date: {
                                staffProfileId: record.staffProfileId,
                                date,
                            },
                        },
                        create: {
                            schoolId,
                            staffProfileId: record.staffProfileId,
                            date,
                            status: "ABSENT",
                            punchInAt: null,
                            punchOutAt: null,
                            markedById: auth.userId,
                        },
                        update: {
                            status: "ABSENT",
                            punchInAt: null,
                            punchOutAt: null,
                            markedById: auth.userId,
                        },
                    });
                    results.push(row);
                    continue;
                }
                const punchInAt = new Date(record.punchInAt);
                const punchOutAt = record.punchOutAt
                    ? new Date(record.punchOutAt)
                    : null;
                const row = await tx.staffAttendance.upsert({
                    where: {
                        staffProfileId_date: {
                            staffProfileId: record.staffProfileId,
                            date,
                        },
                    },
                    create: {
                        schoolId,
                        staffProfileId: record.staffProfileId,
                        date,
                        status: "PRESENT",
                        punchInAt,
                        punchOutAt,
                        markedById: auth.userId,
                    },
                    update: {
                        status: "PRESENT",
                        punchInAt,
                        punchOutAt,
                        markedById: auth.userId,
                    },
                });
                results.push(row);
            }
            return results;
        });
        res.json({
            count: saved.length,
            records: saved,
            skippedHolidays: records.length - writableRecords.length,
        });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to save staff monthly attendance");
    }
}
export async function getMyStudentAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const profile = await prisma.studentProfile.findUnique({
            where: { userId: auth.userId },
        });
        if (!profile) {
            throw notFound("Student profile not found");
        }
        const records = await prisma.studentAttendance.findMany({
            where: { studentProfileId: profile.id },
            include: { class: true },
            orderBy: { date: "desc" },
            take: 90,
        });
        res.json({ records });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to fetch attendance");
    }
}
export async function upsertStaffDayAttendance(req, res) {
    try {
        const auth = getAuthUser(req);
        const schoolId = requireSchoolId(req);
        const { staffProfileId, date: dateStr, status, punchInAt, punchOutAt, notes, } = req.body;
        if (!staffProfileId || !dateStr) {
            throw badRequest("staffProfileId and date are required");
        }
        if (status !== undefined &&
            status !== null &&
            status !== "PRESENT" &&
            status !== "ABSENT") {
            throw badRequest("status must be PRESENT, ABSENT, or null to clear");
        }
        const staff = await prisma.staffProfile.findFirst({
            where: { id: staffProfileId, schoolId },
        });
        if (!staff) {
            throw notFound("Staff not found");
        }
        const date = toUtcDay(dateStr);
        if (status == null) {
            await prisma.staffAttendance.deleteMany({
                where: { staffProfileId, date },
            });
            res.json({ deleted: true, staffProfileId, date: dateStr });
            return;
        }
        if (status === "ABSENT") {
            const record = await prisma.staffAttendance.upsert({
                where: {
                    staffProfileId_date: { staffProfileId, date },
                },
                create: {
                    schoolId,
                    staffProfileId,
                    date,
                    status: "ABSENT",
                    punchInAt: null,
                    punchOutAt: null,
                    markedById: auth.userId,
                    notes: notes ?? null,
                },
                update: {
                    status: "ABSENT",
                    punchInAt: null,
                    punchOutAt: null,
                    markedById: auth.userId,
                    notes: notes ?? null,
                },
            });
            res.json({ attendance: record });
            return;
        }
        if (!punchInAt) {
            throw badRequest("punchInAt is required when status is PRESENT");
        }
        const punchIn = new Date(punchInAt);
        if (Number.isNaN(punchIn.getTime())) {
            throw badRequest("Invalid punchInAt");
        }
        let punchOut = null;
        if (punchOutAt) {
            punchOut = new Date(punchOutAt);
            if (Number.isNaN(punchOut.getTime())) {
                throw badRequest("Invalid punchOutAt");
            }
            if (punchOut.getTime() < punchIn.getTime()) {
                throw badRequest("punchOutAt must be after punchInAt");
            }
            assertMinPunchGap(punchIn, punchOut);
        }
        const record = await prisma.staffAttendance.upsert({
            where: {
                staffProfileId_date: { staffProfileId, date },
            },
            create: {
                schoolId,
                staffProfileId,
                date,
                status: "PRESENT",
                punchInAt: punchIn,
                punchOutAt: punchOut,
                markedById: auth.userId,
                notes: notes ?? null,
            },
            update: {
                status: "PRESENT",
                punchInAt: punchIn,
                punchOutAt: punchOut,
                markedById: auth.userId,
                notes: notes ?? null,
            },
        });
        res.json({ attendance: record });
    }
    catch (error) {
        handleControllerError(res, error, "Failed to save staff attendance");
    }
}
/** @deprecated Prefer upsertStaffDayAttendance */
export async function correctStaffAttendance(req, res) {
    if (req.body && typeof req.body === "object" && !("status" in req.body)) {
        req.body.status = "PRESENT";
    }
    return upsertStaffDayAttendance(req, res);
}
//# sourceMappingURL=attendance.controller.js.map