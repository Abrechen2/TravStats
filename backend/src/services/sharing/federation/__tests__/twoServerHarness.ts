/**
 * Test helper (not a suite): two TravStats servers in one process (spec 2026-10-20, phases
 * F-S4a–F-S4e), shared by the `twoServers*.test.ts` suites — or three (`useThreeServers`, F-S4e:
 * A the home, B and C spokes admitted by A only). Server A on the
 * run's database, server B on a second one (`peerDatabase.ts`), each with its own identity in
 * its own admin settings and its own pins. B runs its own module graph (`jest.isolateModules`)
 * so its identity cache, settings and routes are its own, with ONE exception: the generated
 * Prisma client is shared, and B gets a second client from it on B's database. Loading the
 * generated client twice in one process breaks its WebAssembly query compiler ("memory access
 * out of bounds" on the first query), so B's graph is handed this one's `prisma`,
 * `prismaClient` and `db` modules — with `db.prisma` pointing at B's database.
 *
 * They talk over real TLS through the production `exchange()` — only the socket's destination
 * and the DNS answer are redirected to the two local servers. No external host is contacted.
 */
import https from "https";
import dnsPromises from "dns/promises";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { generateKeyPairSync, randomUUID, type KeyObject } from "crypto";
import type { AddressInfo } from "net";
import * as prismaModule from "../../../../prisma";
import * as prismaClientModule from "../../../../prismaClient";
import * as dbModule from "../../../../db";
import * as peerBodyModule from "../../../../middleware/peerBody";
import tripSharePeerRouter from "../../../../routes/tripSharePeer";
import comparisonPeerRouter from "../../../../routes/comparisonPeer";
import * as claimModule from "../claim";
import * as invitesModule from "../invites";
import * as offersModule from "../offers";
import * as offerInboxModule from "../offerInbox";
import * as offerLinkModule from "../offerLink";
import * as bulkLinkModule from "../../bulkLink";
import * as entriesModule from "../entries";
import * as tripRemoteSharingModule from "../tripRemoteSharing";
import * as outboxModule from "../outbox";
import * as inboundModule from "../inbound";
import * as conflictsModule from "../conflicts";
import * as rosterModule from "../roster";
import * as lifecycleModule from "../lifecycle";
import * as addRequestModule from "../addRequest";
import * as restoreModule from "../restore";
import * as streamsModule from "../streams";
import * as shareTripModule from "../../shareTrip";
import * as propagateModule from "../../propagate";
import * as undoModule from "../../undo";
import * as noticesModule from "../../notices";
import * as pendingViewModule from "../../pending/view";
import * as pendingDecideModule from "../../pending/decide";
import * as remoteCompanionModule from "../../remoteCompanion";
import * as receivedTripsModule from "../../receivedTrips";
import * as adaptersModule from "../../adapters";
import * as securityModule from "../../../federation/security";
import * as transportModule from "../transport";
import * as resyncModule from "../resync";
import * as resyncMissingModule from "../../resyncMissing";
import * as duplicateNoticeModule from "../../duplicateNotice";
import * as entriesUpModule from "../entriesUp";
import * as nudgeModule from "../nudge";
import * as peerFeaturesModule from "../peerFeatures";
import * as directoryModule from "../directory";
import * as offerByNameModule from "../offerByName";
import * as remoteStatsModule from "../remoteStats";
import * as remoteAchievementsModule from "../remoteAchievements";
import * as connectionActionsModule from "../connections/actions";
import * as connectionServeModule from "../connections/serve";
import * as connectionViewModule from "../connections/view";
import * as plansHostInviteModule from "../plans/hostInvite";
import * as plansMemberApiModule from "../plans/memberApi";
import * as plansRateLimitModule from "../plans/rateLimit";
import * as announcementsModule from "../connections/announcements";
import type { ConnectionSwitches } from "../../../../schemas/tripSharePeer";
import { resetIdentityCache } from "../../../federation/identity";
import { encryptApiKey } from "../../../../utils/encryption";
import { preparePeerDatabase } from "./peerDatabase";

export const A = "https://a.two-servers.test";
export const B = "https://b.two-servers.test";
/** A third server, only in `useThreeServers()`: pinned with A, never with B (A is the hub, F5). */
export const C = "https://c.two-servers.test";

/** The parts of one server a test drives. */
export interface Server {
  origin: string;
  prisma: typeof dbModule.prisma;
  claim: typeof claimModule;
  invites: typeof invitesModule;
  offers: typeof offersModule;
  offerInbox: typeof offerInboxModule;
  offerLink: typeof offerLinkModule;
  bulkLink: typeof bulkLinkModule;
  entries: typeof entriesModule;
  tripRemoteSharing: typeof tripRemoteSharingModule;
  outbox: typeof outboxModule;
  inbound: typeof inboundModule;
  conflicts: typeof conflictsModule;
  roster: typeof rosterModule;
  lifecycle: typeof lifecycleModule;
  addRequest: typeof addRequestModule;
  restore: typeof restoreModule;
  streams: typeof streamsModule;
  shareTrip: typeof shareTripModule;
  propagate: typeof propagateModule;
  undo: typeof undoModule;
  notices: typeof noticesModule;
  pendingView: typeof pendingViewModule;
  pendingDecide: typeof pendingDecideModule;
  remoteCompanion: typeof remoteCompanionModule;
  receivedTrips: typeof receivedTripsModule;
  adapters: typeof adaptersModule;
  security: typeof securityModule;
  transport: typeof transportModule;
  resync: typeof resyncModule;
  resyncMissing: typeof resyncMissingModule;
  duplicateNotice: typeof duplicateNoticeModule;
  entriesUp: typeof entriesUpModule;
  nudge: typeof nudgeModule;
  peerFeatures: typeof peerFeaturesModule;
  directory: typeof directoryModule;
  offerByName: typeof offerByNameModule;
  remoteStats: typeof remoteStatsModule;
  remoteAchievements: typeof remoteAchievementsModule;
  connections: typeof connectionActionsModule;
  connectionServe: typeof connectionServeModule;
  connectionView: typeof connectionViewModule;
  plansHost: typeof plansHostInviteModule;
  plansMember: typeof plansMemberApiModule;
  plansRateLimit: typeof plansRateLimitModule;
  announcements: typeof announcementsModule;
  resetIdentity: () => void;
  encrypt: (value: string) => string | null;
  app: express.Express;
}

function peerApp(
  trip: express.Router,
  comparison: express.Router,
  peerBody: express.RequestHandler
): express.Express {
  const app = express();
  // As in production (index.ts): an admitted peer that proves itself may send a large body, anyone
  // else meets the ordinary 10 MB parser.
  app.use("/api/v1/trip-share-peer", peerBody);
  app.use(express.json({ limit: "10mb" }));
  app.use("/api/v1/trip-share-peer", trip);
  app.use("/api/v1/comparison-peer", comparison);
  return app;
}

const serverA = (): Server => ({
  origin: A,
  prisma: dbModule.prisma,
  claim: claimModule,
  invites: invitesModule,
  offers: offersModule,
  offerInbox: offerInboxModule,
  offerLink: offerLinkModule,
  bulkLink: bulkLinkModule,
  entries: entriesModule,
  tripRemoteSharing: tripRemoteSharingModule,
  outbox: outboxModule,
  inbound: inboundModule,
  conflicts: conflictsModule,
  roster: rosterModule,
  lifecycle: lifecycleModule,
  addRequest: addRequestModule,
  restore: restoreModule,
  streams: streamsModule,
  shareTrip: shareTripModule,
  propagate: propagateModule,
  undo: undoModule,
  notices: noticesModule,
  pendingView: pendingViewModule,
  pendingDecide: pendingDecideModule,
  remoteCompanion: remoteCompanionModule,
  receivedTrips: receivedTripsModule,
  adapters: adaptersModule,
  security: securityModule,
  transport: transportModule,
  resync: resyncModule,
  resyncMissing: resyncMissingModule,
  duplicateNotice: duplicateNoticeModule,
  entriesUp: entriesUpModule,
  nudge: nudgeModule,
  peerFeatures: peerFeaturesModule,
  directory: directoryModule,
  offerByName: offerByNameModule,
  remoteStats: remoteStatsModule,
  remoteAchievements: remoteAchievementsModule,
  connections: connectionActionsModule,
  connectionServe: connectionServeModule,
  connectionView: connectionViewModule,
  plansHost: plansHostInviteModule,
  plansMember: plansMemberApiModule,
  plansRateLimit: plansRateLimitModule,
  announcements: announcementsModule,
  resetIdentity: resetIdentityCache,
  encrypt: encryptApiKey,
  app: peerApp(tripSharePeerRouter, comparisonPeerRouter, peerBodyModule.peerBodyParser),
});

function isolatedServer(origin: string, databaseUrl: string): Server {
  const prisma = prismaClientModule.createPrismaClient({ url: databaseUrl });
  const shared = ["../../../../prisma", "../../../../prismaClient", "../../../../db"];
  let server: Server | undefined;
  try {
    jest.isolateModules(() => {
      jest.doMock("../../../../prisma", () => prismaModule);
      jest.doMock("../../../../prismaClient", () => prismaClientModule);
      jest.doMock("../../../../db", () => ({ ...dbModule, prisma }));
      server = {
        origin,
        prisma: prisma as unknown as typeof dbModule.prisma,
        claim: require("../claim"),
        invites: require("../invites"),
        offers: require("../offers"),
        offerInbox: require("../offerInbox"),
        offerLink: require("../offerLink"),
        bulkLink: require("../../bulkLink"),
        entries: require("../entries"),
        tripRemoteSharing: require("../tripRemoteSharing"),
        outbox: require("../outbox"),
        inbound: require("../inbound"),
        conflicts: require("../conflicts"),
        roster: require("../roster"),
        lifecycle: require("../lifecycle"),
        addRequest: require("../addRequest"),
        restore: require("../restore"),
        streams: require("../streams"),
        shareTrip: require("../../shareTrip"),
        propagate: require("../../propagate"),
        undo: require("../../undo"),
        notices: require("../../notices"),
        pendingView: require("../../pending/view"),
        pendingDecide: require("../../pending/decide"),
        remoteCompanion: require("../../remoteCompanion"),
        receivedTrips: require("../../receivedTrips"),
        adapters: require("../../adapters"),
        security: require("../../../federation/security"),
        transport: require("../transport"),
        resync: require("../resync"),
        resyncMissing: require("../../resyncMissing"),
        duplicateNotice: require("../../duplicateNotice"),
        entriesUp: require("../entriesUp"),
        nudge: require("../nudge"),
        peerFeatures: require("../peerFeatures"),
        directory: require("../directory"),
        offerByName: require("../offerByName"),
        remoteStats: require("../remoteStats"),
        remoteAchievements: require("../remoteAchievements"),
        connections: require("../connections/actions"),
        connectionServe: require("../connections/serve"),
        connectionView: require("../connections/view"),
        plansHost: require("../plans/hostInvite"),
        plansMember: require("../plans/memberApi"),
        plansRateLimit: require("../plans/rateLimit"),
        announcements: require("../connections/announcements"),
        resetIdentity: require("../../../federation/identity").resetIdentityCache,
        encrypt: require("../../../../utils/encryption").encryptApiKey,
        app: peerApp(
          require("../../../../routes/tripSharePeer").default,
          require("../../../../routes/comparisonPeer").default,
          require("../../../../middleware/peerBody").peerBodyParser
        ),
      };
    });
  } finally {
    // The mock factories outlive the isolated registry; nothing after this may read them.
    for (const modulePath of shared) jest.dontMock(modulePath);
  }
  return server!;
}

const KEYS: Record<string, { publicKey: KeyObject; privateKey: KeyObject }> = {
  [A]: generateKeyPairSync("ed25519"),
  [B]: generateKeyPairSync("ed25519"),
  [C]: generateKeyPairSync("ed25519"),
};
const pem = (origin: string) =>
  KEYS[origin].publicKey.export({ type: "spki", format: "pem" }).toString();
const SETTINGS = [
  "betaFeaturesEnabled",
  "tripFederationEnabled",
  "federationEnabled",
  "federationOrigin",
  "federationPrivateKey",
] as const;

/** Filled in `beforeAll`; read them inside tests and hooks only (`c` with three servers only). */
export const servers = {} as { a: Server; b: Server; c: Server };
let a: Server;
let b: Server;
let all: Server[] = [];
let saved: Record<string, unknown> | null = null;
let settingsId: Record<string, number> = {};
const listening: https.Server[] = [];
const ports: Record<string, number> = {};
let certificate: Buffer;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "two-servers-"));
const users: Record<string, string[]> = { [A]: [], [B]: [], [C]: [] };
const offline = new Set<string>();

/** Take a server off the network (its socket refuses connections) or put it back. */
export function setOffline(origin: string, down: boolean): void {
  if (down) offline.add(new URL(origin).hostname);
  else offline.delete(new URL(origin).hostname);
}

async function settingsRow(s: Server): Promise<number> {
  const row = await s.prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
  return (row ?? (await s.prisma.adminSettings.create({ data: {} }))).id;
}
export async function setSwitch(s: Server, on: boolean) {
  await s.prisma.adminSettings.update({
    where: { id: settingsId[s.origin] },
    data: { tripFederationEnabled: on },
  });
}
export async function pin(
  on: Server,
  other: Server,
  data: { enabled?: boolean; verifiedAt?: Date | null } = {}
) {
  const row = { publicKey: pem(other.origin), enabled: true, verifiedAt: new Date(), ...data };
  await on.prisma.comparisonPeer.upsert({
    where: { origin: other.origin },
    create: { origin: other.origin, ...row },
    update: row,
  });
}
/** Everything off: what a connection starts from. */
export const OFF: ConnectionSwitches = {
  plans: false,
  stats: "off",
  achievements: false,
  leaderboard: false,
  tripOffers: false,
};

/**
 * Connect two people through the real request and confirmation (spec 2026-11-02): `asker` on
 * server `from` asks `target` on `to` (who opted in to being found), `target` confirms. Returns
 * both sides' connection ids.
 */
export async function connect(
  from: Server,
  asker: string,
  to: Server,
  target: string,
  switches: { asker?: Partial<ConnectionSwitches>; target?: Partial<ConnectionSwitches> } = {}
): Promise<{ onFrom: string; onTo: string }> {
  await to.prisma.user.update({ where: { id: target }, data: { federationFindable: true } });
  const username = (await to.prisma.user.findUniqueOrThrow({ where: { id: target } })).username;
  const asked = await from.connections.requestConnection(asker, {
    origin: to.origin,
    username,
    switches: { ...OFF, ...switches.asker },
  });
  const incoming = await to.prisma.remoteShareAccount.findFirstOrThrow({
    where: { userId: target, origin: from.origin, state: "pending_in" },
  });
  await to.connections.acceptConnection(target, incoming.id, { ...OFF, ...switches.target });
  return { onFrom: asked.id, onTo: incoming.id };
}

export async function user(s: Server, firstName: string): Promise<string> {
  const u = await s.prisma.user.create({
    data: { username: `two-${randomUUID().slice(0, 8)}`, passwordHash: "test-only", firstName },
  });
  users[s.origin].push(u.id);
  return u.id;
}

/** The pairs of servers whose admins admitted each other: A with every other one (the hub). */
const admitted = (): (readonly [Server, Server])[] =>
  all.slice(1).flatMap((other) => [[a, other] as const, [other, a] as const]);

/** Registers the suite's hooks: two servers up before, everything put back after. */
export function useTwoServers(): void {
  useServers(2);
}

/**
 * Three servers: A (the home), B and C, each admitted by A only — the hub topology of F5, so B
 * and C can never talk to each other directly.
 */
export function useThreeServers(): void {
  useServers(3);
}

function useServers(count: 2 | 3): void {
  beforeAll(async () => {
    for (const key of ["FEDERATION_ENABLED", "FEDERATION_PUBLIC_ORIGIN", "FEDERATION_KEY_FILE"])
      delete process.env[key];
    a = serverA();
    b = isolatedServer(B, await preparePeerDatabase("b"));
    servers.a = a;
    servers.b = b;
    all = [a, b];
    if (count === 3) {
      servers.c = isolatedServer(C, await preparePeerDatabase("c"));
      all.push(servers.c);
    }
    for (const s of all) {
      settingsId[s.origin] = await settingsRow(s);
      if (s === a)
        saved = await s.prisma.adminSettings.findUniqueOrThrow({
          where: { id: settingsId[A] },
          select: Object.fromEntries(SETTINGS.map((k) => [k, true])) as never,
        });
      await s.prisma.adminSettings.update({
        where: { id: settingsId[s.origin] },
        data: {
          betaFeaturesEnabled: true,
          tripFederationEnabled: true,
          federationEnabled: true,
          federationOrigin: s.origin,
          federationPrivateKey: s.encrypt(
            KEYS[s.origin].privateKey.export({ type: "pkcs8", format: "pem" }).toString()
          ),
        },
      });
      s.resetIdentity();
    }

    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        `${dir}/tls.key`,
        "-out",
        `${dir}/tls.crt`,
        "-days",
        "1",
        "-subj",
        "/CN=two-servers.test",
        "-addext",
        "subjectAltName=DNS:a.two-servers.test,DNS:b.two-servers.test,DNS:c.two-servers.test",
      ],
      { stdio: "ignore" }
    );
    certificate = fs.readFileSync(`${dir}/tls.crt`);
    for (const s of all) {
      const server = https.createServer(
        { key: fs.readFileSync(`${dir}/tls.key`), cert: certificate },
        s.app
      );
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      ports[new URL(s.origin).hostname] = (server.address() as AddressInfo).port;
      listening.push(server);
    }
  }, 300_000);

  beforeEach(async () => {
    // A public answer for both names, so the production address check passes as it would.
    jest
      .spyOn(dnsPromises, "lookup")
      .mockResolvedValue([{ address: "11.40.0.2", family: 4 }] as never);
    const actual = https.request.bind(https);
    // Only the physical socket moves: to the local server that plays that origin.
    jest.spyOn(https, "request").mockImplementation(((
      options: https.RequestOptions,
      callback: Parameters<typeof https.request>[1]
    ) =>
      actual(
        {
          ...options,
          // Port 1 on loopback refuses the connection: a server that is down.
          port: offline.has(String(options.hostname)) ? 1 : ports[String(options.hostname)],
          ca: certificate,
          lookup: ((_h: string, _o: object, cb: (e: null, a: string, f: number) => void) =>
            cb(null, "127.0.0.1", 4)) as never,
        },
        callback as never
      )) as typeof https.request);
    for (const [on, other] of admitted()) await pin(on, other);
    for (const s of all) await setSwitch(s, true);
  });
  afterEach(async () => {
    // Each test starts with servers that have asked nothing and been nudged by nobody, and no
    // nudge of this test still on its way into the next.
    // Every server's nudges first: one still on its way would set another server's memory again.
    for (const s of all) await s.nudge.settleNudges();
    for (const s of all) {
      s.peerFeatures.forgetPeerFeatures();
      s.nudge.forgetNudges();
      s.directory.resetDirectoryLookups();
    }
    offline.clear();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    for (const server of listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const s of all) {
      await s.prisma.user.deleteMany({ where: { id: { in: users[s.origin] } } });
      await s.prisma.comparisonPeer.deleteMany({
        where: { origin: { in: all.filter((o) => o !== s).map((o) => o.origin) } },
      });
    }
    if (saved)
      await a.prisma.adminSettings.update({ where: { id: settingsId[A] }, data: saved as never });
    for (const s of all.slice(1))
      await s.prisma.adminSettings.update({
        where: { id: settingsId[s.origin] },
        data: { federationEnabled: false, federationOrigin: null, federationPrivateKey: null },
      });
    a.resetIdentity();
    await Promise.all(all.map((s) => s.prisma.$disconnect()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
