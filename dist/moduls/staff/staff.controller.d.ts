import type { Request, Response } from "express";
import type { StaffProfile } from "@prisma/client";
export declare function newIdCardSecret(): string;
export declare function buildIdCardQrPayload(secret: string): string;
export declare function ensureStaffIdCardSecret(staff: StaffProfile): Promise<{
    userId: string;
    schoolId: string;
    id: string;
    createdAt: Date;
    updatedAt: Date;
    staffType: import("@prisma/client").$Enums.StaffType;
    employeeCode: string;
    designation: string | null;
    department: string | null;
    joiningDate: Date | null;
    leavingDate: Date | null;
    isCurrentlyWorking: boolean;
    expectedPunchInTime: string | null;
    expectedPunchOutTime: string | null;
    dateOfBirth: Date | null;
    address: string | null;
    emergencyContact: string | null;
    idCardSecret: string | null;
    idCardRotatedAt: Date | null;
    canScanStaffIdCards: boolean;
}>;
export declare function listStaff(req: Request, res: Response): Promise<void>;
export declare function createStaff(req: Request, res: Response): Promise<void>;
export declare function getStaff(req: Request, res: Response): Promise<void>;
export declare function updateStaff(req: Request, res: Response): Promise<void>;
export declare function deleteStaff(req: Request, res: Response): Promise<void>;
/** Permanently delete staff after verifying the admin's own password. */
export declare function purgeStaff(req: Request, res: Response): Promise<void>;
export declare function getMyStaffProfile(req: Request, res: Response): Promise<void>;
export declare function listStaffIdCards(req: Request, res: Response): Promise<void>;
export declare function getStaffIdCard(req: Request, res: Response): Promise<void>;
export declare function setStaffIdCardScanAccess(req: Request, res: Response): Promise<void>;
export declare function rotateStaffIdCard(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=staff.controller.d.ts.map