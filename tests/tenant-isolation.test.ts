/**
 * Tenant isolation: one school must never see or change another school's data.
 *
 * This is an integration test. It boots the real server against a throw-away database,
 * so it only runs when TEST_DATABASE_URL is set (never point it at production):
 *
 *   TEST_DATABASE_URL="mongodb+srv://.../school_suite_test" npm test
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { after, before, describe, it } from "node:test";

const TEST_DB = process.env.TEST_DATABASE_URL;
const PORT = Number(process.env.TEST_PORT ?? 4999);
const BASE = `http://127.0.0.1:${PORT}`;

type Tenant = { token: string; schoolId: string; email: string };

let server: ChildProcess | undefined;

async function api(path: string, token: string | null, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Test server did not start");
}

async function registerTenant(label: string): Promise<Tenant> {
  const email = `iso-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`;
  const res = await api("/auth/register", null, {
    method: "POST",
    body: {
      email,
      password: "Password123!",
      name: `Admin ${label}`,
      schoolName: `Isolation School ${label}`,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return { token: res.json.accessToken, schoolId: res.json.school.id, email };
}

describe("tenant isolation", { skip: !TEST_DB && "set TEST_DATABASE_URL to run" }, () => {
  let a: Tenant;
  let b: Tenant;
  let noticeId: string;
  let classId: string;

  before(async () => {
    server = spawn("npx", ["tsx", "src/server.ts"], {
      shell: true,
      stdio: "ignore",
      env: {
        ...process.env,
        DATABASE_URL: TEST_DB!,
        PORT: String(PORT),
        JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? "test-access-secret",
        JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET ?? "test-refresh-secret",
      },
    });
    await waitForServer();

    a = await registerTenant("A");
    b = await registerTenant("B");

    const notice = await api("/notices", a.token, {
      method: "POST",
      body: { title: "A-only notice", body: "Secret of school A", audience: "SCHOOL" },
    });
    assert.equal(notice.status, 201, JSON.stringify(notice.json));
    noticeId = (notice.json.notice ?? notice.json).id;

    const year = await api("/academic-years", a.token, {
      method: "POST",
      body: { name: "2026-27", startDate: "2026-04-01", endDate: "2027-03-31", isCurrent: true },
    });
    assert.equal(year.status, 201, JSON.stringify(year.json));
    const yearId = (year.json.academicYear ?? year.json).id;

    const klass = await api("/classes", a.token, {
      method: "POST",
      body: { academicYearId: yearId, classLevel: "1", section: "A", monthlyFee: 500 },
    });
    assert.equal(klass.status, 201, JSON.stringify(klass.json));
    classId = (klass.json.class ?? klass.json).id;
  });

  after(() => {
    if (!server?.pid) return;
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      server.kill();
    }
  });

  it("school A can read its own data", async () => {
    const notices = await api("/notices", a.token);
    assert.equal(notices.status, 200);
    assert.ok(JSON.stringify(notices.json).includes(noticeId));
    const klass = await api(`/classes/${classId}`, a.token);
    assert.equal(klass.status, 200);
  });

  it("school B cannot list A's notices", async () => {
    const res = await api("/notices", b.token);
    assert.equal(res.status, 200);
    assert.ok(!JSON.stringify(res.json).includes(noticeId));
  });

  it("school B cannot read, edit or delete A's records by id", async () => {
    assert.equal((await api(`/classes/${classId}`, b.token)).status, 404);
    assert.equal(
      (await api(`/notices/${noticeId}`, b.token, { method: "PATCH", body: { isPinned: true } })).status,
      404,
    );
    assert.equal((await api(`/notices/${noticeId}`, b.token, { method: "DELETE" })).status, 404);

    // ...and A's notice is still intact afterwards.
    const notices = await api("/notices", a.token);
    assert.ok(JSON.stringify(notices.json).includes(noticeId));
  });

  it("school B's exports and audit trail contain nothing from A", async () => {
    const classes = await api("/exports?dataset=classes", b.token);
    assert.equal(classes.status, 200);
    assert.equal(classes.json.count, 0);

    const audit = await api("/audit", b.token);
    assert.equal(audit.status, 200);
    assert.ok(!JSON.stringify(audit.json).includes(a.schoolId));
  });

  it("unauthenticated requests are rejected", async () => {
    assert.equal((await api("/notices", null)).status, 401);
    assert.equal((await api("/exports?dataset=students", null)).status, 401);
  });
});
