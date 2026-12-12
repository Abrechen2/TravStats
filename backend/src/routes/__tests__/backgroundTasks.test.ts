import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { backgroundTasksSchema } from "../../services/openapi/paths/backgroundTasks";
import {
  etaFromRate,
  registerBackgroundTask,
  unregisterBackgroundTask,
} from "../../services/backgroundTasks/registry";
import { clearJobs, startJob, settleAllJobs } from "../../services/jobs/jobRegistry";

/** `GET /api/v1/background-tasks`: the registry's answer per account, from stored state. */

const PATH = "/api/v1/background-tasks";
const NAMES = ["bgtask_user", "bgtask_admin"];

interface Task {
  id: string;
  status: string;
  progress: { done: number; total: number } | null;
  etaSeconds: number | null;
  summary: Record<string, number | string> | null;
  finishedAt: string | null;
  startedAt: string | null;
}

describe("Background tasks API", () => {
  let userId: string;
  let cookie: string;
  let adminCookie: string;

  const tasksOf = async (c = cookie): Promise<Task[]> => {
    const res = await request(app).get(PATH).set("Cookie", c);
    expect(res.status).toBe(200);
    expect(backgroundTasksSchema.safeParse(res.body).success).toBe(true);
    return res.body.data.tasks as Task[];
  };
  const taskOf = async (id: string, c = cookie): Promise<Task> => {
    const t = (await tasksOf(c)).find((x) => x.id === id);
    if (!t) throw new Error(`no task ${id}`);
    return t;
  };

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: NAMES } } });
    const mk = async (username: string, isAdmin: boolean) =>
      prisma.user.create({
        data: { username, passwordHash: await hashPassword("password123"), isAdmin },
      });
    const user = await mk(NAMES[0], false);
    const admin = await mk(NAMES[1], true);
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
    adminCookie = `auth_token=${generateToken(admin.id)}`;
  });

  beforeEach(async () => {
    await prisma.travelDayRecut.deleteMany({ where: { userId } });
    clearJobs();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: NAMES } } });
  });

  it("needs a session and is never cached", async () => {
    expect((await request(app).get(PATH)).status).toBe(401);
    const res = await request(app).get(PATH).set("Cookie", cookie);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("lists the re-cut as idle for an account without a row, and the zone placeholder as idle", async () => {
    expect((await taskOf("travelDayRecut")).status).toBe("idle");
    expect((await taskOf("zoneCompletion")).status).toBe("idle");
  });

  it("reads a finished re-cut as done with the days it changed (the owner's Prod row)", async () => {
    await prisma.travelDayRecut.create({
      data: {
        userId,
        status: "done",
        daysChanged: 32,
        startedAt: new Date("2026-12-10T08:00:00Z"),
        finishedAt: new Date("2026-12-10T09:00:00Z"),
      },
    });
    const t = await taskOf("travelDayRecut");
    expect(t).toMatchObject({
      status: "done",
      summary: { daysChanged: 32 },
      finishedAt: "2026-12-10T09:00:00.000Z",
      progress: null,
      etaSeconds: null,
    });
  });

  it("reads a marked re-cut as running with its counter", async () => {
    await prisma.travelDayRecut.create({
      data: {
        userId,
        status: "marked",
        daysTotal: 400,
        daysDone: 100,
        startedAt: new Date(Date.now() - 100 * 60_000),
      },
    });
    const t = await taskOf("travelDayRecut");
    expect(t.status).toBe("running");
    expect(t.progress).toEqual({ done: 100, total: 400 });
    // 100 days in 100 minutes: 300 left take about 300 minutes.
    expect(t.etaSeconds).toBeGreaterThan(299 * 60);
    expect(t.etaSeconds).toBeLessThan(301 * 60);
  });

  it("says nothing about the ETA before the first day is done", () => {
    expect(etaFromRate(new Date(0), 0, 100, new Date(1000))).toBeNull();
    expect(etaFromRate(null, 5, 100, new Date(1000))).toBeNull();
    expect(etaFromRate(new Date(0), 100, 100, new Date(1000))).toBe(0);
  });

  it("shows the zone re-resolution to an admin only", async () => {
    const job = startJob("timeZones.reResolveDryRun", userId, async (progress) => {
      progress(1, 4);
      return {};
    });
    await settleAllJobs();
    expect(job.id).toBeTruthy();
    expect((await tasksOf()).some((t) => t.id === "zoneReResolve")).toBe(false);
    expect((await taskOf("zoneReResolve", adminCookie)).status).toBe("done");
  });

  it("lists a task whose reader throws as failed instead of dropping it", async () => {
    registerBackgroundTask({
      id: "brokenReader",
      read: async () => {
        throw new Error("boom");
      },
    });
    try {
      const t = await taskOf("brokenReader");
      expect(t.status).toBe("failed");
    } finally {
      unregisterBackgroundTask("brokenReader");
    }
  });
});
