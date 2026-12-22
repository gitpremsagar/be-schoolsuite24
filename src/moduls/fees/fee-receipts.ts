import { prisma } from "../../lib/prisma.js";
import { nextSequence } from "../../lib/counter.js";
import { formatClassLabel } from "../../lib/class-levels.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { normalizeFeeAmounts } from "./fee.controller.js";

export type ReceiptData = {
  receiptNumber: string;
  issuedAt: string;
  school: {
    name: string;
    address: string;
    phone: string | null;
    email: string | null;
    logoUrl: string | null;
    footer: string | null;
  };
  student: {
    name: string;
    admissionNumber: string;
    className: string;
    fatherName: string | null;
    guardianName: string | null;
  };
  item: {
    kind: "MONTHLY" | "EVENT";
    description: string;
    feeAmount: number;
    amountPaid: number;
    amountDue: number;
    status: string;
    paidAt: string | null;
    notes: string | null;
  };
};

export function formatReceiptNumber(n: number): string {
  return `RCPT-${String(n).padStart(6, "0")}`;
}

async function loadSchool(schoolId: string) {
  const school = await prisma.school.findUnique({
    where: { id: schoolId },
    select: {
      name: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      postalCode: true,
      phone: true,
      email: true,
      logoUrl: true,
      receiptFooter: true,
    },
  });
  if (!school) throw notFound("School not found");
  const address = [
    school.addressLine1,
    school.addressLine2,
    school.city,
    school.state,
    school.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    name: school.name,
    address,
    phone: school.phone,
    email: school.email,
    logoUrl: school.logoUrl,
    footer: school.receiptFooter,
  };
}

function monthLabel(year: number, month: number) {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Build (and on first call, number) the receipt for a monthly fee payment. */
export async function buildStudentFeeReceipt(
  schoolId: string,
  paymentId: string,
  opts: { studentProfileId?: string } = {},
): Promise<ReceiptData> {
  const payment = await prisma.studentFeePayment.findFirst({
    where: {
      id: paymentId,
      schoolId,
      ...(opts.studentProfileId ? { studentProfileId: opts.studentProfileId } : {}),
    },
    include: {
      class: { select: { classLevel: true, section: true, monthlyFee: true } },
      studentProfile: {
        select: {
          admissionNumber: true,
          fatherName: true,
          guardianName: true,
          user: { select: { name: true } },
        },
      },
    },
  });
  if (!payment) throw notFound("Payment not found");

  const normalized = normalizeFeeAmounts({
    status: payment.status,
    amountDue: payment.amountDue,
    amountPaid: payment.amountPaid,
    feeHint: payment.class.monthlyFee,
  });
  if (normalized.amountPaid <= 0) {
    throw badRequest("No payment has been recorded for this month yet");
  }

  let receiptNumber = payment.receiptNumber;
  let issuedAt = payment.receiptIssuedAt;
  if (!receiptNumber) {
    receiptNumber = await nextSequence(schoolId, "receipt");
    issuedAt = new Date();
    await prisma.studentFeePayment.update({
      where: { id: payment.id },
      data: { receiptNumber, receiptIssuedAt: issuedAt },
    });
  }

  return {
    receiptNumber: formatReceiptNumber(receiptNumber),
    issuedAt: (issuedAt ?? new Date()).toISOString(),
    school: await loadSchool(schoolId),
    student: {
      name: payment.studentProfile.user.name,
      admissionNumber: payment.studentProfile.admissionNumber,
      className: formatClassLabel(payment.class.classLevel, payment.class.section),
      fatherName: payment.studentProfile.fatherName,
      guardianName: payment.studentProfile.guardianName,
    },
    item: {
      kind: "MONTHLY",
      description: `Tuition fee - ${monthLabel(payment.year, payment.month)}`,
      feeAmount: normalized.feeAmount,
      amountPaid: normalized.amountPaid,
      amountDue: normalized.amountDue,
      status: normalized.status,
      paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
      notes: payment.notes,
    },
  };
}

export async function buildEventFeeReceipt(
  schoolId: string,
  paymentId: string,
  opts: { studentProfileId?: string } = {},
): Promise<ReceiptData> {
  const payment = await prisma.eventFeePayment.findFirst({
    where: {
      id: paymentId,
      schoolId,
      ...(opts.studentProfileId ? { studentProfileId: opts.studentProfileId } : {}),
    },
    include: {
      eventFee: { select: { name: true, amount: true } },
      class: { select: { classLevel: true, section: true } },
      studentProfile: {
        select: {
          admissionNumber: true,
          fatherName: true,
          guardianName: true,
          user: { select: { name: true } },
        },
      },
    },
  });
  if (!payment) throw notFound("Payment not found");
  if (payment.amountPaid <= 0) {
    throw badRequest("No payment has been recorded for this fee yet");
  }

  let receiptNumber = payment.receiptNumber;
  let issuedAt = payment.receiptIssuedAt;
  if (!receiptNumber) {
    receiptNumber = await nextSequence(schoolId, "receipt");
    issuedAt = new Date();
    await prisma.eventFeePayment.update({
      where: { id: payment.id },
      data: { receiptNumber, receiptIssuedAt: issuedAt },
    });
  }

  return {
    receiptNumber: formatReceiptNumber(receiptNumber),
    issuedAt: (issuedAt ?? new Date()).toISOString(),
    school: await loadSchool(schoolId),
    student: {
      name: payment.studentProfile.user.name,
      admissionNumber: payment.studentProfile.admissionNumber,
      className: formatClassLabel(payment.class.classLevel, payment.class.section),
      fatherName: payment.studentProfile.fatherName,
      guardianName: payment.studentProfile.guardianName,
    },
    item: {
      kind: "EVENT",
      description: payment.eventFee.name,
      feeAmount: payment.eventFee.amount,
      amountPaid: payment.amountPaid,
      amountDue: payment.amountDue,
      status: payment.status,
      paidAt: payment.paidAt ? payment.paidAt.toISOString() : null,
      notes: payment.notes,
    },
  };
}
