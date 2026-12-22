import { randomInt } from "node:crypto";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../../lib/prisma.js";
import { AppError, badRequest } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { requireSchoolId } from "../../middleware/auth.js";
import { handleControllerError } from "../auth/auth.controller.js";
import { newIdCardSecret } from "./staff.controller.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomPassword(length = 10) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

type StaffRow = {
  name?: string;
  email?: string;
  phone?: string;
  password?: string;
  staffType?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  joiningDate?: string;
};

/**
 * Bulk-create teachers and employees.
 * Body: { staff: StaffRow[], rowOffset?: number, dryRun?: boolean }
 * Rows without a password get a generated one, returned once in `credentials`.
 */
export async function bulkCreateStaff(req: Request, res: Response) {
  try {
    const schoolId = requireSchoolId(req);
    const { staff, rowOffset, dryRun: dryRunBody } = req.body as {
      staff?: unknown;
      rowOffset?: number;
      dryRun?: boolean;
    };
    const dryRun = dryRunBody === true || req.query.dryRun === "1";

    if (!Array.isArray(staff) || staff.length === 0) {
      throw badRequest("staff must be a non-empty array");
    }
    if (staff.length > 100) {
      throw badRequest("Cannot import more than 100 staff members at once");
    }
    const baseRow =
      typeof rowOffset === "number" && Number.isInteger(rowOffset) && rowOffset >= 0
        ? rowOffset
        : 2;

    let created = 0;
    const failed: Array<{ row: number; email?: string; error: string }> = [];
    const credentials: Array<{ name: string; email: string; password: string }> = [];
    const seenEmails = new Set<string>();
    const seenCodes = new Set<string>();

    for (let i = 0; i < staff.length; i += 1) {
      const rowNum = baseRow + i;
      const row = (staff[i] && typeof staff[i] === "object" ? staff[i] : {}) as StaffRow;
      const email = row.email?.trim().toLowerCase();

      try {
        const name = row.name?.trim();
        const employeeCode = row.employeeCode?.trim();
        const staffType = row.staffType?.trim().toUpperCase();
        if (!name || !email || !employeeCode || !staffType) {
          throw badRequest("name, email, employeeCode and staffType are required");
        }
        if (!EMAIL_PATTERN.test(email)) throw badRequest("Invalid email address");
        if (staffType !== "TEACHER" && staffType !== "EMPLOYEE") {
          throw badRequest("staffType must be TEACHER or EMPLOYEE");
        }
        if (row.password && row.password.length < 8) {
          throw badRequest("Password must be at least 8 characters");
        }
        let joiningDate: Date | null = null;
        if (row.joiningDate) {
          joiningDate = new Date(row.joiningDate);
          if (Number.isNaN(joiningDate.getTime())) {
            throw badRequest("Invalid joiningDate (use YYYY-MM-DD)");
          }
        }

        if (seenEmails.has(email)) throw badRequest("Duplicate email in this file");
        if (seenCodes.has(employeeCode.toLowerCase())) {
          throw badRequest("Duplicate employeeCode in this file");
        }
        seenEmails.add(email);
        seenCodes.add(employeeCode.toLowerCase());

        const [takenEmail, takenCode] = await Promise.all([
          prisma.user.findUnique({ where: { email }, select: { id: true } }),
          prisma.staffProfile.findFirst({
            where: { schoolId, employeeCode },
            select: { id: true },
          }),
        ]);
        if (takenEmail) throw badRequest("Email already registered");
        if (takenCode) throw badRequest("Employee code already in use");

        if (!dryRun) {
          const password = row.password || randomPassword();
          const hashed = await bcrypt.hash(password, 10);
          await prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
              data: {
                email,
                password: hashed,
                name,
                phone: row.phone?.trim() || null,
                role: staffType,
                schoolId,
                isActive: true,
              },
            });
            await tx.staffProfile.create({
              data: {
                userId: user.id,
                schoolId,
                staffType,
                employeeCode,
                designation: row.designation?.trim() || null,
                department: row.department?.trim() || null,
                joiningDate: joiningDate ?? new Date(),
                isCurrentlyWorking: true,
                idCardSecret: newIdCardSecret(),
                idCardRotatedAt: new Date(),
              },
            });
          });
          if (!row.password) credentials.push({ name, email, password });
        }
        created += 1;
      } catch (error) {
        failed.push({
          row: rowNum,
          ...(email ? { email } : {}),
          error:
            error instanceof AppError || error instanceof Error
              ? error.message
              : "Failed to create staff",
        });
      }
    }

    if (!dryRun) {
      await recordAudit(req, {
        action: "CREATE",
        entity: "staff",
        summary: `Bulk import: ${created} staff created, ${failed.length} failed`,
      });
    }

    res.status(dryRun ? 200 : 201).json({ created, failed, credentials, dryRun });
  } catch (error) {
    handleControllerError(res, error, "Failed to import staff");
  }
}
