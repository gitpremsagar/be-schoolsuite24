/**
 * Permission keys for sub-admins (e.g. an accountant who only handles fees).
 *
 * Rules (see middleware requirePermission):
 *  - SUPER_ADMIN, the school owner, and any ADMIN with an empty permission list have full access.
 *  - Other ADMINs only pass routes whose permission key is in their list.
 *  - Non-admin roles are unaffected; they are already limited by requireRoles.
 */
export const PERMISSION_KEYS = [
  "students",
  "staff",
  "fees",
  "exams",
  "attendance",
  "admissions",
  "documents",
  "notices",
  "reports",
  "settings",
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export function isPermissionKey(value: string): value is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(value);
}

export function normalizePermissions(input: unknown): PermissionKey[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input.filter((v): v is string => typeof v === "string").filter(isPermissionKey),
    ),
  ];
}
