import { prisma } from "./prisma.js";

/**
 * Atomically increment and return a per-school counter
 * (receipt numbers, certificate serials, ...).
 */
export async function nextSequence(
  schoolId: string,
  key: string,
): Promise<number> {
  const run = () =>
    prisma.schoolCounter.upsert({
      where: { schoolId_key: { schoolId, key } },
      create: { schoolId, key, value: 1 },
      update: { value: { increment: 1 } },
    });
  try {
    return (await run()).value;
  } catch {
    // Two first-time callers can race on the unique index; the retry hits the update path.
    return (await run()).value;
  }
}
