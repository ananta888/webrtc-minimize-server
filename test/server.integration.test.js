import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { exerciseNativeSceneHttp } from "./helpers/native-scene-http.mjs";
import { exerciseNativeAudioHttp, exerciseNativeAudioOutputHttp } from "./helpers/native-audio-http.mjs";
import { WebSocket } from "ws";

import { createAppServer } from "../src/server.js";
import { NativePackagerInstallerService } from "../src/native-packager-installers.js";
import { artifactFilename, buildNativePackagerRelease, RELEASE_FILENAME, RELEASE_TARGETS } from "../src/native-packager-release.js";
import { deviceFingerprint, deviceProofMessage } from "../src/device-proof.js";
import {
  mediaAgentAuthProof,
  mediaAgentEnrollmentProofMessage,
  mediaAgentSignatureMessage,
} from "../src/media-agent-protocol.js";
import { AuthenticationError } from "../src/oidc-verifier.js";
import { MediaMtxExternalAuthError } from "../src/mediamtx-external-auth.js";
import { BroadcastHlsProxyError } from "../src/broadcast-hls-proxy.js";
import { BroadcastRuntimeError, BroadcastRuntimeRegistry } from "../src/broadcast-runtime-registry.js";
import { broadcastSubjectRef, broadcastTenantRef } from "../src/broadcast-identifiers.js";
import {
  NativePackagerControlRegistry,
  nativePackagerAuthMessage,
} from "../src/native-packager-control.js";

async function startTestServer(overrides = {}, serverOptions = {}) {
  const config = {
    host: "127.0.0.1",
    port: 0,
    publicOrigin: "",
    stunUrls: ["stun:stun.test:3478"],
    turnServers: [],
    maxRoomParticipants: 20,
    roomIdleTtlMs: 60_000,
    signalRateLimit: 120,
    pairWorkspaceEnabled: false,
    ...overrides,
  };
  const app = createAppServer({ config,
    ...(process.env.MEET_TEST_PUBLIC_DIR ? { publicDir: process.env.MEET_TEST_PUBLIC_DIR } : {}), ...serverOptions });
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(0, "127.0.0.1", resolve);
  });
  const port = app.server.address().port;
  return {
    ...app,
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}`,
    async close() {
      for (const server of [app.webSocketServer, app.nativePackagerWebSocketServer, app.mediaAgentWebSocketServer]) {
        for (const socket of server.clients) socket.terminate();
      }
      await new Promise((resolve) => app.server.close(resolve));
    },
  };
}

test("native release endpoint preserves exact provenance bytes and fails closed without metadata or capability", async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "native-release-http-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const target of RELEASE_TARGETS) fs.writeFileSync(path.join(directory, artifactFilename(target)), `synthetic:${target}`);
  const bytes = buildNativePackagerRelease(directory, { revision: "a".repeat(40), builtAt: "2026-09-06T10:00:00Z", agentVersion: "0.7.0", goVersion: "go1.24.13" });
  const file = path.join(directory, RELEASE_FILENAME); fs.writeFileSync(file, bytes);
  const service = new NativePackagerInstallerService({ directory });
  const enabled = await startTestServer({ nativePackagerSelfServiceEnabled: true }, { nativePackagerInstallerService: service });
  const disabled = await startTestServer({}, { nativePackagerInstallerService: service });
  context.after(async () => { await enabled.close(); await disabled.close(); });
  const resource = "/downloads/native-packager/release.json";
  const response = await fetch(enabled.httpUrl + resource);
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  const binary = await fetch(enabled.httpUrl + "/downloads/native-packager/linux-amd64");
  assert.equal(binary.status, 200); assert.equal(binary.headers.get("cache-control"), "no-store");
  assert.equal(await binary.text(), "synthetic:linux-amd64");
  assert.equal((await fetch(disabled.httpUrl + resource)).status, 404);
  assert.equal((await fetch(enabled.httpUrl + resource + "?other=1")).status, 404);
  fs.writeFileSync(file, "{}");
  assert.equal((await fetch(enabled.httpUrl + resource)).status, 503);
  assert.equal((await fetch(enabled.httpUrl + "/healthz")).status, 200);
});

test("native migration download enforces owner, idle assignment, exact release and closed contract without enrollment", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "native-migration-http-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const target of RELEASE_TARGETS) fs.writeFileSync(path.join(directory, artifactFilename(target)), `synthetic:${target}`);
  const bytes = buildNativePackagerRelease(directory, { revision: "a".repeat(40), builtAt: "2026-09-06T10:00:00Z", agentVersion: "0.7.0", goVersion: "go1.24.13" });
  fs.writeFileSync(path.join(directory, RELEASE_FILENAME), bytes);
  const service = new NativePackagerInstallerService({ directory });
  const issuer = "https://identity.test/realms/ananta", id = "pkr_0123456789abcdef", origin = "https://webrtc.example";
  let revokedAt = 0, active = false;
  const app = await startTestServer({ publicOrigin: origin, authMode: "required", oidcIssuer: issuer,
    oidcJwksUrl: "https://identity.test/certs", oidcAudience: "webrtc-room-server", nativePackagerSelfServiceEnabled: true }, {
    nativePackagerInstallerService: service,
    nativePackagerEnrollmentStore: { definitions: () => [], list: principal => principal === `${issuer}|owner` ? [{ id, platform: "linux", revokedAt }] : [],
      createEnrollment() { assert.fail("Migration must never enroll"); } },
    oidcVerifier: { async verify(token) {
      if (!["owner", "other"].includes(token)) throw new AuthenticationError("invalid_access_token");
      return { issuer, subject: token, displayName: "Synthetic" };
    } },
  });
  t.after(() => app.close());
  app.nativePackagerAssignments.activeForPackager = () => active ? { assignmentId: "synthetic" } : null;
  const request = { target: "linux-amd64", revision: "a".repeat(40), sha256: service.target("linux-amd64").sha256 };
  const post = (body = request, token = "owner", requestOrigin = origin, suffix = "") => fetch(`${app.httpUrl}/api/native-packagers/${id}/migration${suffix}`, {
    method: "POST", headers: { "content-type": "application/json", origin: requestOrigin, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  const response = await post(); assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  const migration = await response.json();
  const schema = JSON.parse(fs.readFileSync(new URL("../contracts/native-packager/migration.v1.schema.json", import.meta.url), "utf8"));
  const ajv = new Ajv2020({ strict: true }); const valid = ajv.compile(schema);
  assert.equal(valid(migration), true, JSON.stringify(valid.errors));
  const validRequest = ajv.compile({ ...schema, $id: `${schema.$id}/request`, ...schema.$defs.request });
  assert.equal(validRequest(request), true); assert.equal(validRequest({ ...request, consent: true }), false);
  assert.equal(valid({ ...migration, enrollmentToken: "forbidden" }), false);
  assert.equal(migration.filename, `migrate-${id}.sh`); assert.doesNotMatch(migration.script, /unused-migration-render-only|\"\$binary\" enroll/);
  assert.equal((await post(request, "")).status, 401);
  assert.equal((await post(request, "invalid")).status, 401);
  assert.equal((await post(request, "other")).status, 404);
  revokedAt = 1; assert.equal((await post()).status, 404); revokedAt = 0;
  for (const body of [{ ...request, revision: "c".repeat(40) }, { ...request, sha256: "d".repeat(64) },
    { ...request, target: "windows-amd64" }]) assert.equal((await post(body)).status, 409);
  assert.equal((await post({ ...request, consent: true })).status, 400);
  for (const body of [{ ...request, target: ["linux-amd64"] }, { ...request, sha256: null }, { ...request, revision: "invalid" }]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal((await post(request, "owner", "https://foreign.example")).status, 400);
  assert.equal((await post(request, "owner", origin, "?extra=1")).status, 404);
  active = true; assert.equal((await post()).status, 409); active = false;
  fs.writeFileSync(path.join(directory, RELEASE_FILENAME), "{}"); assert.equal((await post()).status, 503);
});

function connect(url, origin) {
  const socket = new WebSocket(url, { origin });
  const messages = [];
  const waiters = new Set();
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    messages.push(message);
    for (const waiter of waiters) waiter();
  });
  return {
    socket,
    async next(predicate = () => true, timeoutMs = 2000) {
      const existing = messages.findIndex(predicate);
      if (existing >= 0) return messages.splice(existing, 1)[0];
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          waiters.delete(check);
          reject(new Error("timed out waiting for WebSocket message"));
        }, timeoutMs);
        function check() {
          const index = messages.findIndex(predicate);
          if (index < 0) return;
          clearTimeout(timeout);
          waiters.delete(check);
          resolve(messages.splice(index, 1)[0]);
        }
        waiters.add(check);
      });
    },
  };
}

function createDevice() {
  return crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

function signedDeviceProof(device, { roomId, displayName, mode = "room" }, overrides = {}) {
  const timestamp = overrides.timestamp ?? Date.now();
  const nonce = overrides.nonce || crypto.randomBytes(24).toString("base64url");
  const signature = crypto.sign(
    "sha256",
    Buffer.from(deviceProofMessage({ roomId, displayName, mode, timestamp, nonce })),
    { key: device.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  return {
    publicKey: device.publicKey.export({ format: "jwk" }),
    timestamp,
    nonce,
    signature,
    ...overrides,
  };
}

async function authorize(app, roomId, displayName, options = {}) {
  const mode = options.mode || "room";
  const device = options.device || createDevice();
  const response = await fetch(`${app.httpUrl}/api/sessions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: options.origin || app.httpUrl,
      ...(options.authorization ? { authorization: options.authorization } : {}),
    },
    body: JSON.stringify({
      roomId,
      displayName,
      mode,
      deviceProof: signedDeviceProof(device, { roomId, displayName, mode }, options.proofOverrides),
      ...(options.workspaceInvite ? { workspaceInvite: options.workspaceInvite } : {}),
    }),
  });
  const body = await response.json();
  return { response, body, device };
}

async function connectAuthorized(app, roomId, displayName, options = {}) {
  const authorization = await authorize(app, roomId, displayName, options);
  assert.equal(authorization.response.status, 201, JSON.stringify(authorization.body));
  return {
    ...connect(`${app.wsUrl}${authorization.body.signalingPath}`, options.wsOrigin || app.httpUrl),
    authorization,
  };
}

test("HTTP surface serves health, runtime config, rooms and app", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());

  const health = await fetch(`${app.httpUrl}/healthz`).then((response) => response.json());
  assert.deepEqual(health, { status: "ok", rooms: 0, participants: 0 });
  const readiness = await fetch(`${app.httpUrl}/readyz`).then((response) => response.json());
  assert.deepEqual(readiness, {
    status: "ok", controlPlane: "ready", broadcast: "disabled",
    dependencies: {
      "trusted-packager": "disabled", "media-gateway": "disabled",
      "origin-cdn": "disabled", "moq-adapter": "disabled",
    },
  });

  const configResponse = await fetch(`${app.httpUrl}/config`);
  assert.deepEqual(await configResponse.json(), {
    iceServers: [{ urls: "stun:stun.test:3478" }],
    maxRoomParticipants: 20,
    auth: {
      mode: "disabled", issuer: "", clientId: "webrtc-browser", audience: "webrtc-room-server",
    },
    pairParticipants: 2,
    turnConfigured: false,
    edgeRelayConfigured: false,
    mediaE2ee: {
      mode: "required",
      cipherSuite: "AES_128_GCM_SHA256_128",
      frameEnvelope: "codec-prefix-v1",
    },
    mediaAgents: {
      configured: false,
      selfService: false,
      targets: [],
      unsignedArtifacts: false,
      leaseMs: 30_000,
      maxStandbys: 2,
      minimumParticipants: 3,
      shardMinParticipants: 6,
    },
    nativePackagers: {
      selfService: false,
      configured: false,
      publicationEnabled: false,
      endpoint: "",
      targets: [],
      unsignedArtifacts: false,
    },
    broadcast: {
      whip: {
        configurationVersion: 1,
        compatibilityProfile: "rfc9725",
        enabled: false,
        endpointUrl: "",
        allowedRedirectOrigins: [],
        trickleIce: true,
        simulcast: { enabled: false, sendEncodings: [] },
        codecPreferences: {
          audio: ["audio/opus"],
          video: ["video/vp8", "video/h264"],
        },
        requestTimeoutMs: 8_000,
        iceGatheringTimeoutMs: 10_000,
        connectionTimeoutMs: 20_000,
        maximumResponseBytes: 128 * 1024,
        maximumSdpBytes: 64 * 1024,
        maximumIceFragmentBytes: 16 * 1024,
        maximumCandidates: 64,
        retryBudget: 1,
      },
    },
    optimization: {
      activeSpeakerLimit: 5,
      peerRelayEnabled: true,
      peerRelayMinParticipants: 3,
      peerRelayMaxChildren: 3,
      peerRelayMaxHops: 3,
      routeLeaseMs: 60_000,
      dataOverlayEnabled: true,
    },
    pairWorkspaceEnabled: false,
  });
  assert.match(configResponse.headers.get("content-security-policy"), /default-src 'self'/);
  assert.match(configResponse.headers.get("content-security-policy"), /script-src 'self' 'wasm-unsafe-eval'/);
  assert.doesNotMatch(configResponse.headers.get("content-security-policy"), /'unsafe-eval'/);
  assert.match(configResponse.headers.get("content-security-policy"), /worker-src 'self' blob:/);
  assert.match(configResponse.headers.get("content-security-policy"), /connect-src[^;]+https:\/\/raw\.githubusercontent\.com/);
  assert.doesNotMatch(configResponse.headers.get("content-security-policy"), /connect-src[^;]+blob:/);

  const roomResponse = await fetch(`${app.httpUrl}/api/rooms`, { method: "POST" });
  assert.equal(roomResponse.status, 201);
  const room = await roomResponse.json();
  assert.match(room.roomId, /^room-[a-f0-9]{18}$/);
  assert.equal(room.mode, "room");
  assert.equal(room.inviteUrl, `${app.httpUrl}/?room=${room.roomId}&mode=room`);

  const indexResponse = await fetch(app.httpUrl);
  assert.equal(indexResponse.status, 200);
  assert.match(await indexResponse.text(), /<app-root>/);

  const workerResponse = await fetch(`${app.httpUrl}/assets/vosk-worker.js`);
  assert.equal(workerResponse.status, 200);
  assert.match(workerResponse.headers.get("content-security-policy"), /script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'/);
  assert.match(workerResponse.headers.get("content-security-policy"), /connect-src[^;]+blob:/);
  assert.match(await workerResponse.text(), /new RecognizerWorker\(\)/);
});

test("native broadcast readiness probes both the authenticated packager and internal origin", async (context) => {
  const now = Date.now();
  const ownerPrincipal = "issuer|owner";
  const packagerId = "pkr_0123456789abcdef";
  const keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const nativePackagers = new NativePackagerControlRegistry({ definitions: [{
    id: packagerId,
    ownerPrincipal,
    label: "Packager",
    platform: "linux",
    publicKey: { ...keys.publicKey.export({ format: "jwk" }), ext: true },
    keyFingerprint: "A".repeat(43),
  }] });
  const socket = {};
  const challenge = nativePackagers.issueChallenge(socket, now);
  nativePackagers.authenticate(socket, {
    version: 1,
    type: "authenticate",
    packagerId,
    timestamp: now,
    proof: crypto.sign("sha256", Buffer.from(nativePackagerAuthMessage(packagerId, challenge.nonce, now)), {
      key: keys.privateKey, dsaEncoding: "ieee-p1363",
    }).toString("base64url"),
  }, now);
  nativePackagers.setCapability(socket, {
    capabilityVersion: 1,
    agentId: packagerId,
    tenantId: "tn_0123456789abcdef",
    ownerSubjectRef: "sub_0123456789abcdef",
    deviceRef: "dev_0123456789abcdef",
    agentVersion: "1.0.0",
    ffmpegVersion: "6.1.1",
    videoEncoders: ["libx264"],
    audioEncoders: ["aac"],
    hardwareClass: "medium",
    cpuClass: "medium",
    gpuClass: "integrated",
    uploadClass: "5-15mbit",
    energyClass: "ac",
    health: "healthy",
    maximumRenditions: 2,
    maximumPixelsPerSecond: 1280 * 720 * 30,
    consentedRoomIds: [],
    observedAt: now,
    expiresAt: now + 30_000,
  }, { tenantId: "tn_0123456789abcdef", ownerSubjectRef: "sub_0123456789abcdef" }, now);

  const origin = http.createServer((request, response) => {
    if (request.method === "GET" && request.url === "/healthz") response.writeHead(204).end();
    else response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    origin.once("error", reject);
    origin.listen(0, "127.0.0.1", resolve);
  });
  let originOpen = true;
  context.after(async () => {
    if (originOpen) await new Promise((resolve) => origin.close(resolve));
  });
  const gatewayOrigin = `http://127.0.0.1:${origin.address().port}`;
  const app = await startTestServer({
    broadcastNativeOutputEnabled: true,
    broadcastGatewayOrigin: gatewayOrigin,
    nativePackagerSelfServiceEnabled: true,
  }, { nativePackagers, broadcastRuntime: {} });
  context.after(() => app.close());

  const ready = await fetch(`${app.httpUrl}/readyz`).then((response) => response.json());
  assert.equal(ready.broadcast, "ready");
  assert.equal(ready.dependencies["trusted-packager"], "healthy");
  assert.equal(ready.dependencies["origin-cdn"], "healthy");

  await new Promise((resolve) => origin.close(resolve));
  originOpen = false;
  const degraded = await fetch(`${app.httpUrl}/readyz`).then((response) => response.json());
  assert.equal(degraded.status, "ok");
  assert.equal(degraded.broadcast, "degraded");
  assert.equal(degraded.dependencies["origin-cdn"], "unavailable");
});

test("internal MediaMTX callback is default-deny, IP-bound and content-free", async (context) => {
  const disabled = await startTestServer();
  context.after(() => disabled.close());
  assert.equal((await fetch(`${disabled.httpUrl}/internal/broadcast/mediamtx-auth`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  })).status, 404);

  const requests = [];
  const service = {
    async authorize(value) {
      requests.push(value);
      if (value.token === "denied-token-value") throw new MediaMtxExternalAuthError("inactive_broadcast_grant", 401);
      return {};
    },
  };
  const enabled = await startTestServer({
    broadcastGatewayAuthEnabled: true,
    broadcastGatewayAuthAddresses: ["127.0.0.1"],
  }, { mediaMtxExternalAuthService: service });
  context.after(() => enabled.close());
  const body = {
    user: "", password: "", token: "valid-synthetic-token", ip: "172.30.40.3",
    action: "publish", path: "res_aaaaaaaaaaaaaaaa", protocol: "webrtc",
    id: "6ba7b810-9dad-41d1-80b4-00c04fd430c8", query: "", userAgent: "MediaMTX/1.20.1",
  };
  const accepted = await fetch(`${enabled.httpUrl}/internal/broadcast/mediamtx-auth`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(accepted.status, 204);
  assert.equal(await accepted.text(), "");
  assert.deepEqual(requests, [body]);

  assert.equal((await fetch(`${enabled.httpUrl}/internal/broadcast/mediamtx-auth`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.test" },
    body: JSON.stringify(body),
  })).status, 404);
  assert.equal((await fetch(`${enabled.httpUrl}/internal/broadcast/mediamtx-auth`, {
    method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(body),
  })).status, 404);
  assert.equal((await fetch(`${enabled.httpUrl}/internal/broadcast/mediamtx-auth?token=forbidden`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).status, 404);
  const denied = await fetch(`${enabled.httpUrl}/internal/broadcast/mediamtx-auth`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, token: "denied-token-value" }),
  });
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), { error: "inactive_broadcast_grant" });
});

test("private broadcast delivery exchanges a bearer for HttpOnly cookie and proxies only scoped media", async (context) => {
  const calls = [];
  const broadcastHlsProxy = {
    async createSession(input) {
      calls.push({ kind: "create", input });
      if (input.authorizationHeader !== "Bearer playback-grant") {
        throw new BroadcastHlsProxyError("broadcast_playback_not_found", 404);
      }
      return {
        playbackSessionId: "pbs_aaaaaaaaaaaaaaaaaaaaaaaa",
        manifestUrl: "/broadcast/play/res_aaaaaaaaaaaaaaaa/index.m3u8",
        expiresAt: Date.now() + 60_000,
        setCookie: "__Secure-webrtc-broadcast-aaaaaaaaaaaa=pbs_aaaaaaaaaaaaaaaaaaaaaaaa; Path=/broadcast/play/res_aaaaaaaaaaaaaaaa/; Max-Age=60; Secure; HttpOnly; SameSite=Strict",
      };
    },
    async renewSession(input) {
      calls.push({ kind: "renew", input });
      if (input.authorizationHeader !== "Bearer renewed-playback-grant"
        || input.resourceRef !== "res_aaaaaaaaaaaaaaaa") {
        throw new BroadcastHlsProxyError("broadcast_playback_not_found", 404);
      }
      return {
        playbackSessionId: "pbs_aaaaaaaaaaaaaaaaaaaaaaaa",
        manifestUrl: "/broadcast/play/res_aaaaaaaaaaaaaaaa/index.m3u8",
        expiresAt: Date.now() + 60_000,
        setCookie: "__Secure-webrtc-broadcast-aaaaaaaaaaaa=pbs_aaaaaaaaaaaaaaaaaaaaaaaa; Path=/broadcast/play/res_aaaaaaaaaaaaaaaa/; Max-Age=60; Secure; HttpOnly; SameSite=Strict",
      };
    },
    async fetchMedia(input) {
      calls.push({ kind: "media", input });
      return {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl", "cache-control": "private, no-store" },
        body: new Response("#EXTM3U\n").body,
      };
    },
    closeSession(input) {
      calls.push({ kind: "close", input });
      return "__Secure-webrtc-broadcast-aaaaaaaaaaaa=; Path=/broadcast/play/res_aaaaaaaaaaaaaaaa/; Max-Age=0; Secure; HttpOnly; SameSite=Strict";
    },
  };
  const app = await startTestServer({ publicOrigin: "https://webrtc.ananta.de" }, { broadcastHlsProxy });
  context.after(() => app.close());

  const opened = await fetch(`${app.httpUrl}/api/broadcast/playback-sessions`, {
    method: "POST",
    headers: {
      authorization: "Bearer playback-grant", "content-type": "application/json",
      origin: "https://webrtc.ananta.de",
    },
    body: JSON.stringify({ resourceRef: "res_aaaaaaaaaaaaaaaa" }),
  });
  assert.equal(opened.status, 201);
  assert.match(opened.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  const session = await opened.json();
  assert.doesNotMatch(session.manifestUrl, /token|grant/i);
  const cookie = opened.headers.get("set-cookie").split(";", 1)[0];
  const manifest = await fetch(`${app.httpUrl}${session.manifestUrl}?_HLS_msn=3`, {
    headers: { cookie, origin: "https://webrtc.ananta.de" },
  });
  assert.equal(manifest.status, 200);
  assert.equal(await manifest.text(), "#EXTM3U\n");
  assert.equal(manifest.headers.get("cache-control"), "private, no-store");
  const nestedSegment = await fetch(
    `${app.httpUrl}/broadcast/play/res_aaaaaaaaaaaaaaaa/low/segment_000000001.m4s`, {
      headers: { cookie, origin: "https://webrtc.ananta.de" },
    },
  );
  assert.equal(nestedSegment.status, 200);
  assert.equal(calls[2].input.file, "low/segment_000000001.m4s");

  const renewed = await fetch(`${app.httpUrl}/api/broadcast/playback-sessions/${session.playbackSessionId}`, {
    method: "PUT",
    headers: {
      authorization: "Bearer renewed-playback-grant", "content-type": "application/json",
      cookie, origin: "https://webrtc.ananta.de",
    },
    body: JSON.stringify({ resourceRef: "res_aaaaaaaaaaaaaaaa" }),
  });
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.equal(calls[3].kind, "renew");
  assert.equal(calls[3].input.cookieHeader, cookie);

  const closed = await fetch(`${app.httpUrl}/api/broadcast/playback-sessions/${session.playbackSessionId}`, {
    method: "DELETE", headers: { cookie, origin: "https://webrtc.ananta.de" },
  });
  assert.equal(closed.status, 204);
  assert.match(closed.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(calls[1].input.query, "?_HLS_msn=3");
  assert.equal(calls[4].input.cookieHeader, cookie);

  assert.equal((await fetch(`${app.httpUrl}/api/broadcast/playback-sessions`, {
    method: "POST",
    headers: { authorization: "Bearer playback-grant", "content-type": "application/json", origin: "https://evil.test" },
    body: JSON.stringify({ resourceRef: "res_aaaaaaaaaaaaaaaa" }),
  })).status, 404);
});

test("broadcast directory and device challenge APIs are default-deny and use verified identities", async (context) => {
  const disabled = await startTestServer();
  context.after(() => disabled.close());
  assert.equal((await fetch(`${disabled.httpUrl}/api/broadcasts/public`)).status, 404);

  const calls = [];
  const program = {
    directoryVersion: 1,
    programId: "prg_aaaaaaaaaaaaaaaa",
    title: "Pilot",
    ownerLabel: "Ada",
    ownerVisibility: "shown",
    visibility: "public",
    availability: "live",
    viewerCount: 0,
    latencyMode: "ll-hls",
    captions: false,
    programEpoch: 1,
    policyRevision: 1,
    playback: "grant-required",
  };
  const identity = {
    issuer: "https://identity.example/realms/ananta",
    subject: "owner",
    audience: "webrtc-room-server",
    algorithm: "RS256",
    issuedAt: Date.now() - 1_000,
    expiresAt: Date.now() + 60_000,
    displayName: "Ada",
  };
  const runtime = {
    listPublic(tenantId) { calls.push(["public", tenantId]); return [program]; },
    listMine(actual) { calls.push(["mine", actual]); return { authorized: [], owned: [program] }; },
    async createPlaybackChallenge(actual, programId) {
      calls.push(["challenge", actual, programId]);
      return { challengeVersion: 1, challengeId: `bpc_${"a".repeat(24)}`, proofContext: {}, expiresAt: Date.now() + 30_000 };
    },
    async authorizePlayback(actual, programId, input) {
      assert.equal(programId, program.programId);
      calls.push(["playback", actual, programId, input]);
      return {
        bootstrapVersion: 1, program, resourceRef: "res_aaaaaaaaaaaaaaaa",
        playbackGrant: "test-grant-not-logged", expiresAt: Date.now() + 30_000,
      };
    },
    changeVisibility(actual, programId, input) {
      calls.push(["visibility", actual, programId, input]);
      return { ...program, visibility: input.visibility };
    },
    stopProgram(actual, programId) {
      calls.push(["stop", actual, programId]);
      return { ...program, availability: "ended" };
    },
  };
  const enabled = await startTestServer({
    authMode: "required",
    oidcIssuer: identity.issuer,
    oidcAudience: identity.audience,
    oidcClientId: "webrtc-browser",
  }, {
    broadcastRuntime: runtime,
    oidcVerifier: { async verify(token) {
      if (token !== "access-token") throw new AuthenticationError("invalid_access_token");
      return identity;
    } },
  });
  context.after(() => enabled.close());

  const publicResponse = await fetch(`${enabled.httpUrl}/api/broadcasts/public`);
  assert.equal(publicResponse.status, 200);
  assert.deepEqual(await publicResponse.json(), { programs: [program] });
  assert.equal((await fetch(`${enabled.httpUrl}/api/broadcasts/mine`)).status, 401);
  const headers = { authorization: "Bearer access-token", "content-type": "application/json", origin: enabled.httpUrl };
  const mine = await fetch(`${enabled.httpUrl}/api/broadcasts/mine`, { headers });
  assert.equal(mine.status, 200);
  assert.deepEqual(await mine.json(), { authorized: [], owned: [program] });

  const challenge = await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}/playback-challenges`, {
    method: "POST", headers, body: JSON.stringify({ requestVersion: 1 }),
  });
  assert.equal(challenge.status, 201);
  const challengeBody = await challenge.json();
  const playback = await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}/playback`, {
    method: "POST", headers, body: JSON.stringify({
      requestVersion: 1,
      challengeId: challengeBody.challengeId,
      deviceProof: { test: true },
    }),
  });
  assert.equal(playback.status, 201);
  assert.equal((await playback.json()).resourceRef, "res_aaaaaaaaaaaaaaaa");
  const anonymousHeaders = { "content-type": "application/json", origin: enabled.httpUrl };
  const anonymousChallenge = await fetch(
    `${enabled.httpUrl}/api/broadcasts/${program.programId}/playback-challenges`,
    { method: "POST", headers: anonymousHeaders, body: JSON.stringify({ requestVersion: 1 }) },
  );
  assert.equal(anonymousChallenge.status, 201);
  const anonymousChallengeBody = await anonymousChallenge.json();
  const anonymousPlayback = await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}/playback`, {
    method: "POST", headers: anonymousHeaders, body: JSON.stringify({
      requestVersion: 1,
      challengeId: anonymousChallengeBody.challengeId,
      deviceProof: { test: true },
    }),
  });
  assert.equal(anonymousPlayback.status, 201);
  const invalidBearer = await fetch(
    `${enabled.httpUrl}/api/broadcasts/${program.programId}/playback-challenges`,
    {
      method: "POST",
      headers: { ...anonymousHeaders, authorization: "Bearer invalid" },
      body: JSON.stringify({ requestVersion: 1 }),
    },
  );
  assert.equal(invalidBearer.status, 401);
  const visibility = await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}`, {
    method: "PATCH", headers, body: JSON.stringify({ requestVersion: 1, visibility: "unlisted" }),
  });
  assert.equal(visibility.status, 200);
  assert.equal((await visibility.json()).program.visibility, "unlisted");
  const stop = await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}`, {
    method: "DELETE", headers,
  });
  assert.equal(stop.status, 200);
  assert.equal((await stop.json()).program.availability, "ended");
  assert.equal(calls.map(([kind]) => kind).join(","),
    "public,mine,challenge,playback,challenge,playback,visibility,stop");
  assert.equal((await fetch(`${enabled.httpUrl}/api/broadcasts/${program.programId}/playback-challenges`, {
    method: "POST",
    headers: { ...headers, origin: "https://evil.test" },
    body: JSON.stringify({ requestVersion: 1 }),
  })).status, 404);
});

test("explicit complete broadcast configuration wires grants, directory, gateway auth and HLS proxy", async (context) => {
  const signing = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const app = await startTestServer({
    publicOrigin: "https://webrtc.example",
    authMode: "required",
    oidcIssuer: "https://identity.example/realms/ananta",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    oidcJwksUrl: "https://identity.example/realms/ananta/certs",
    broadcastWhipEndpoint: "https://webrtc.example/broadcast/ingest/pilot/whip",
    broadcastWhipResourceBase: "https://webrtc.example/broadcast/ingest",
    broadcastGatewayAuthEnabled: true,
    broadcastGatewayAuthAddresses: ["127.0.0.1"],
    broadcastGatewayOrigin: "http://127.0.0.1:18888",
    broadcastSigningPrivateKey: signing.privateKey.export({ type: "pkcs8", format: "pem" }),
    broadcastSigningKeyId: "integration-key",
  });
  context.after(() => app.close());
  assert.ok(app.broadcastGrantAuthority);
  assert.ok(app.broadcastRuntime);
  assert.ok(app.broadcastPlaybackSessions);
  assert.ok(app.broadcastAbuseGuard);
  const runtime = await fetch(`${app.httpUrl}/config`).then((response) => response.json());
  assert.equal(runtime.broadcast.whip.enabled, true);
  assert.equal(runtime.broadcast.whip.endpointUrl, "https://webrtc.example/broadcast/ingest/pilot/whip");
});

test("two room peers receive membership and target-bound signals", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const origin = app.httpUrl;
  const ada = await connectAuthorized(app, "room-alpha", "Ada");
  const adaWelcome = await ada.next((message) => message.type === "welcome");
  const grace = await connectAuthorized(app, "room-alpha", "Grace");
  const graceWelcome = await grace.next((message) => message.type === "welcome");
  const joined = await ada.next((message) => message.type === "peer-joined");
  assert.equal(joined.peer.id, graceWelcome.peerId);
  assert.deepEqual(graceWelcome.peers, [{ id: adaWelcome.peerId, name: "Ada" }]);

  grace.socket.send(JSON.stringify({
    type: "signal",
    to: adaWelcome.peerId,
    description: { type: "offer", sdp: "v=0\r\n" },
  }));
  const signal = await ada.next((message) => message.type === "signal");
  assert.equal(signal.from, graceWelcome.peerId);
  assert.equal(signal.fromName, "Grace");
  assert.deepEqual(signal.description, { type: "offer", sdp: "v=0\r\n" });
  assert.equal(Object.hasOwn(signal, "to"), false);

  const coordinate = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  grace.socket.send(JSON.stringify({
    type: "overlay-key",
    key: { kty: "EC", crv: "P-256", x: coordinate, y: coordinate, ext: true },
  }));
  const overlayKey = await ada.next((message) => message.type === "overlay-key");
  assert.equal(overlayKey.from, graceWelcome.peerId);
  assert.ok(overlayKey.membershipEpoch >= 2);

  grace.socket.close();
  const left = await ada.next((message) => message.type === "peer-left");
  assert.equal(left.peerId, graceWelcome.peerId);
  ada.socket.close();
});

test("explicit leave releases membership before the transport close completes", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const observer = await connectAuthorized(app, "room-leave", "Observer");
  await observer.next((message) => message.type === "welcome");
  const leaving = await connectAuthorized(app, "room-leave", "Leaving");
  const leavingWelcome = await leaving.next((message) => message.type === "welcome");
  await observer.next((message) => message.type === "peer-joined");

  leaving.socket.send(JSON.stringify({ type: "leave" }));

  const left = await observer.next((message) => message.type === "peer-left");
  assert.equal(left.peerId, leavingWelcome.peerId);
  const health = await fetch(`${app.httpUrl}/healthz`).then((response) => response.json());
  assert.equal(health.participants, 1);
  observer.socket.close();
});

test("control plane publishes epoch-bound relay trees only after enough explicit consent", async (context) => {
  const app = await startTestServer({ mediaE2eeMode: "disabled" });
  context.after(() => app.close());
  const peers = [];
  const peerIds = [];
  for (let index = 0; index < 6; index += 1) {
    const peer = await connectAuthorized(app, "room-relay", `Peer ${index + 1}`);
    peerIds.push((await peer.next((message) => message.type === "welcome")).peerId);
    peers.push(peer);
  }
  const mesh = await peers[0].next((message) => message.type === "topology-state"
    && message.routes.length === 6
    && message.routes.every((route) => route.mode === "adaptive_mesh"));
  peers[0].socket.send(JSON.stringify({ type: "relay-consent", enabled: true }));
  peers[1].socket.send(JSON.stringify({ type: "relay-consent", enabled: true }));
  const relayed = await peers[0].next((message) => message.type === "topology-state"
    && message.routes.length === 6
    && message.routes.every((route) => route.mode === "trusted_peer_relay"));
  assert.ok(relayed.topologyEpoch > mesh.topologyEpoch);
  assert.ok(relayed.routeEpoch > mesh.routeEpoch);
  assert.equal(relayed.membershipEpoch, mesh.membershipEpoch);
  for (const route of relayed.routes) {
    assert.equal(route.edges.length, 5);
    assert.ok(route.edges.every((edge) => edge.depth >= 1 && edge.depth <= 3));
    assert.equal(new Set(route.edges.map((edge) => edge.childPeerId)).size, 5);
  }
  const unhealthyRelayId = peerIds[0];
  const badObservation = {
    type: "relay-observation",
    relayPeerId: unhealthyRelayId,
    routeEpoch: relayed.routeEpoch,
    sampleCount: 8,
    deliveryRatio: 0.4,
    delayMs: 4_000,
    observedCapacity: 20,
  };
  for (const observer of peers.slice(2, 5)) observer.socket.send(JSON.stringify(badObservation));
  const failedOver = await peers[1].next((message) => message.type === "topology-state"
    && message.routeEpoch > relayed.routeEpoch);
  assert.ok(failedOver.routes
    .filter((route) => route.rootPeerId !== unhealthyRelayId)
    .every((route) => route.edges.every((edge) => edge.parentPeerId !== unhealthyRelayId)));

  peers[5].socket.close();
  await peers[0].next((message) => message.type === "peer-left");
  const degraded = await peers[0].next((message) => message.type === "topology-state"
    && message.routes.length === 5 && message.topologyEpoch > relayed.topologyEpoch);
  assert.ok(degraded.topologyEpoch > relayed.topologyEpoch);
  assert.ok(degraded.membershipEpoch > relayed.membershipEpoch);
  assert.ok(degraded.routes.some((route) => route.mode === "trusted_peer_relay"));
  assert.ok(degraded.routes.filter((route) => route.mode === "trusted_peer_relay")
    .every((route) => route.edges.filter((edge) => edge.parentPeerId === route.rootPeerId).length <= 3));
  for (const peer of peers.slice(0, 5)) peer.socket.close();
});

test("required SFrame never authorizes the decrypting browser relay", async (context) => {
  const app = await startTestServer({ mediaE2eeMode: "required" });
  context.after(() => app.close());
  const peers = [];
  for (let index = 0; index < 5; index += 1) {
    const peer = await connectAuthorized(app, "room-required-relay", `Peer ${index + 1}`);
    await peer.next((message) => message.type === "welcome");
    peers.push(peer);
  }
  const initial = await peers[0].next((message) => (
    message.type === "topology-state" && message.routes.length === 5
  ));
  peers[0].socket.send(JSON.stringify({ type: "relay-consent", enabled: true }));
  const firstConsent = await peers[0].next((message) => (
    message.type === "topology-state" && message.routeEpoch > initial.routeEpoch
  ));
  peers[1].socket.send(JSON.stringify({ type: "relay-consent", enabled: true }));
  const secondConsent = await peers[0].next((message) => (
    message.type === "topology-state" && message.routeEpoch > firstConsent.routeEpoch
  ));
  assert.ok(secondConsent.routes.every((route) => (
    route.mode === "adaptive_mesh" && route.edges.length === 0
  )));
  for (const peer of peers) peer.socket.close();
});

test("signaling admits 20 peers, rejects peer 21 and isolates another room", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const peers = [];
  for (let index = 1; index <= 20; index += 1) {
    const peer = await connectAuthorized(app, "room-twenty", `Peer ${index}`);
    const welcome = await peer.next((message) => message.type === "welcome");
    assert.equal(welcome.maxParticipants, 20);
    assert.equal(welcome.peers.length, index - 1);
    peers.push(peer);
  }

  const overflow = await connectAuthorized(app, "room-twenty", "Peer 21");
  const overflowError = await overflow.next((message) => message.type === "error");
  assert.equal(overflowError.code, "room_full");

  const otherRoom = await connectAuthorized(app, "room-other", "Independent");
  const otherWelcome = await otherRoom.next((message) => message.type === "welcome");
  assert.deepEqual(otherWelcome.peers, []);
  assert.equal(app.registry.participantCount, 21);
  assert.equal(app.registry.roomCount, 2);

  for (const peer of peers) peer.socket.close();
  overflow.socket.close();
  otherRoom.socket.close();
});

test("signaling rejects cross-origin browsers and caps rooms", async (context) => {
  const app = await startTestServer({ maxRoomParticipants: 2 });
  context.after(() => app.close());
  const eve = await authorize(app, "room-alpha", "Eve");
  const invalid = new WebSocket(`${app.wsUrl}${eve.body.signalingPath}`, {
    origin: "https://evil.example",
  });
  const invalidStatus = await new Promise((resolve) => invalid.on("unexpected-response", (_request, response) => resolve(response.statusCode)));
  assert.equal(invalidStatus, 403);

  const first = await connectAuthorized(app, "room-alpha", "Ada");
  await first.next((message) => message.type === "welcome");
  const second = await connectAuthorized(app, "room-alpha", "Grace");
  await second.next((message) => message.type === "welcome");
  const third = await connectAuthorized(app, "room-alpha", "Linus");
  const error = await third.next((message) => message.type === "error");
  assert.equal(error.code, "room_full");
  first.socket.close();
  second.socket.close();
  third.socket.close();
});

test("session authorization requires a fresh device proof and tickets cannot be replayed", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const missingProof = await fetch(`${app.httpUrl}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl },
    body: JSON.stringify({ roomId: "room-alpha", displayName: "Ada", mode: "room" }),
  });
  assert.equal(missingProof.status, 400);
  assert.deepEqual(await missingProof.json(), { error: "device_proof_required" });

  const unknownDevice = createDevice();
  const unknownField = await fetch(`${app.httpUrl}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl },
    body: JSON.stringify({
      roomId: "room-alpha",
      displayName: "Ada",
      mode: "room",
      deviceProof: signedDeviceProof(unknownDevice, {
        roomId: "room-alpha", displayName: "Ada", mode: "room",
      }),
      authority: "client-supplied",
    }),
  });
  assert.equal(unknownField.status, 400);
  assert.deepEqual(await unknownField.json(), { error: "unknown_request_field" });

  const authorization = await authorize(app, "room-alpha", "Ada");
  assert.equal(authorization.response.status, 201);
  const first = connect(`${app.wsUrl}${authorization.body.signalingPath}`, app.httpUrl);
  await first.next((message) => message.type === "welcome");
  const replay = new WebSocket(`${app.wsUrl}${authorization.body.signalingPath}`, { origin: app.httpUrl });
  const replayStatus = await new Promise((resolve) => replay.on("unexpected-response", (_request, response) => resolve(response.statusCode)));
  assert.equal(replayStatus, 401);
  first.socket.close();
});

test("pair sessions admit two distinct devices and reject duplicate device or room mode", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const firstDevice = createDevice();
  const first = await connectAuthorized(app, "pair-alpha", "Ada", { mode: "pair", device: firstDevice });
  await first.next((message) => message.type === "welcome");
  const duplicate = await connectAuthorized(app, "pair-alpha", "Ada second tab", { mode: "pair", device: firstDevice });
  const duplicateError = await duplicate.next((message) => message.type === "error");
  assert.equal(duplicateError.code, "duplicate_pair_device");

  const second = await connectAuthorized(app, "pair-alpha", "Grace", { mode: "pair" });
  const secondWelcome = await second.next((message) => message.type === "welcome");
  assert.equal(secondWelcome.maxParticipants, 2);
  assert.equal(secondWelcome.mode, "pair");

  const wrongMode = await connectAuthorized(app, "pair-alpha", "Wrong mode", { mode: "room" });
  const modeError = await wrongMode.next((message) => message.type === "error");
  assert.equal(modeError.code, "room_mode_mismatch");
  first.socket.close();
  duplicate.socket.close();
  second.socket.close();
  wrongMode.socket.close();
});

test("required OIDC mode denies missing tokens and binds verified identity to a session", async (context) => {
  const oidcVerifier = {
    async verify(token) {
      if (token !== "valid-token") throw new AuthenticationError("invalid_access_token");
      return { issuer: "https://identity.test/realms/webrtc", subject: "user-123", displayName: "Ada" };
    },
  };
  const app = await startTestServer({
    authMode: "required",
    oidcIssuer: "https://identity.test/realms/webrtc",
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
  }, { oidcVerifier });
  context.after(() => app.close());
  const denied = await authorize(app, "room-auth", "Ada");
  assert.equal(denied.response.status, 401);
  assert.equal(denied.body.error, "authentication_required");
  const invalid = await authorize(app, "room-auth", "Ada", { authorization: "Bearer wrong-token" });
  assert.equal(invalid.response.status, 401);
  assert.equal(invalid.body.error, "invalid_access_token");
  const allowed = await authorize(app, "room-auth", "Ada", { authorization: "Bearer valid-token" });
  assert.equal(allowed.response.status, 201);
  assert.deepEqual(allowed.body.identity, { authenticated: true, displayName: "Ada" });
});

test("operator-bound media agent uses challenge auth, creator preference and epoch-bound signaling", async (context) => {
  const issuer = "https://identity.test/realms/webrtc";
  const principal = `${issuer}|owner`;
  const sharedSecret = "native-media-agent-secret-0123456789";
  const oidcVerifier = {
    async verify(token) {
      if (token !== "owner") throw new AuthenticationError("invalid_access_token");
      return { issuer, subject: "owner", displayName: "Owner" };
    },
  };
  const app = await startTestServer({
    authMode: "required",
    oidcIssuer: issuer,
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    mediaAgents: [{ id: "owner-edge", ownerPrincipal: principal, sharedSecret }],
    mediaAgentLeaseMs: 30_000,
    mediaAgentRenewMs: 10_000,
  }, { oidcVerifier });
  context.after(() => app.close());

  const agent = connect(`${app.wsUrl}/media-agent`);
  const challenge = await agent.next((message) => message.type === "agent-challenge");
  assert.equal(challenge.version, 1);
  const timestamp = Date.now();
  agent.socket.send(JSON.stringify({
    type: "authenticate",
    agentId: "owner-edge",
    timestamp,
    proof: mediaAgentAuthProof(sharedSecret, "owner-edge", challenge.nonce, timestamp),
  }));
  assert.equal((await agent.next((message) => message.type === "agent-authenticated")).version, 1);
  agent.socket.send(JSON.stringify({
    type: "capability",
    visible: true,
    battery: "mains",
    network: "fast",
    capacity: 90,
    load: 5,
    maxRooms: 8,
    maxPeers: 20,
    maxTracks: 80,
  }));

  const create = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ mode: "room", title: "Agent room", visibility: "private" }),
  });
  const room = await create.json();
  const browser = await connectAuthorized(app, room.roomId, "ignored", { authorization: "Bearer owner" });
  const welcome = await browser.next((message) => message.type === "welcome");
  assert.equal(welcome.roomCreator, true);
  assert.deepEqual(welcome.mediaAgents, [{ id: "owner-edge", online: true }]);
  const observerA = await connectAuthorized(app, room.roomId, "Observer A", { authorization: "Bearer owner" });
  await observerA.next((message) => message.type === "welcome");
  const observerB = await connectAuthorized(app, room.roomId, "Observer B", { authorization: "Bearer owner" });
  await observerB.next((message) => message.type === "welcome");

  browser.socket.send(JSON.stringify({
    type: "media-agent-consent",
    enabled: true,
    agentId: "owner-edge",
    automaticTakeover: false,
  }));
  const route = await browser.next((message) => message.type === "media-agent-state" && message.primary?.id === "owner-edge");
  assert.equal(route.version, 3);
  assert.equal(route.primary.creatorPreferred, true);
  assert.ok(route.leaseExpiresAt > Date.now());
  const sync = await agent.next((message) => message.type === "agent-sync"
    && message.leases.some((lease) => lease.roomId === room.roomId));
  assert.equal(sync.version, 1);
  assert.equal(sync.leases.find((lease) => lease.roomId === room.roomId).role, "primary");
  assert.equal(sync.leases.find((lease) => lease.roomId === room.roomId).version, 3);
  assert.equal(sync.leases.find((lease) => lease.roomId === room.roomId).peers[0].publish, true);

  browser.socket.send(JSON.stringify({
    type: "media-agent-signal",
    agentId: "owner-edge",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    description: { type: "offer", sdp: "v=0\r\n" },
  }));
  const peerSignal = await agent.next((message) => message.type === "peer-signal");
  assert.equal(peerSignal.version, 1);
  assert.equal(peerSignal.peerId, welcome.peerId);
  assert.equal(JSON.stringify(peerSignal).includes("owner-edge"), false);

  agent.socket.send(JSON.stringify({
    type: "media-agent-signal",
    peerId: welcome.peerId,
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    description: { type: "answer", sdp: "v=0\r\n" },
  }));
  const answer = await browser.next((message) => message.type === "media-agent-signal");
  assert.equal(answer.version, 1);
  assert.equal(answer.agentId, "owner-edge");
  assert.equal(answer.routeEpoch, route.routeEpoch);

  agent.socket.send(JSON.stringify({
    type: "media-agent-signal",
    peerId: welcome.peerId,
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    negotiationSequence: 3,
    description: { type: "offer", sdp: "v=0\r\n" },
  }));
  const grantedOffer = await browser.next((message) => (
    message.type === "media-agent-signal" && message.description?.type === "offer"
  ));
  assert.equal(grantedOffer.negotiationSequence, 3);
  assert.equal(grantedOffer.agentId, "owner-edge");

  agent.socket.send(JSON.stringify({
    type: "media-agent-signal",
    peerId: welcome.peerId,
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    description: { type: "offer", sdp: "v=0\r\n" },
  }));
  assert.equal((await agent.next((message) => message.type === "agent-error")).code,
    "invalid_agent_negotiation_sequence");

  browser.socket.send(JSON.stringify({
    type: "media-agent-peer-state",
    agentId: "owner-edge",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    connected: true,
  }));
  agent.socket.send(JSON.stringify({
    type: "peer-state",
    roomId: room.roomId,
    peerId: welcome.peerId,
    routeEpoch: route.routeEpoch,
    connected: true,
  }));
  const ready = await browser.next((message) => message.type === "media-agent-state"
    && message.readiness.some((entry) => entry.readyPeerIds.includes(welcome.peerId)));
  assert.deepEqual(ready.readiness[0].readyPeerIds, [welcome.peerId]);

  browser.socket.send(JSON.stringify({
    type: "media-agent-signal",
    agentId: "owner-edge",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch - 1,
    candidate: null,
  }));
  assert.equal((await browser.next((message) => message.type === "error")).code, "stale_agent_route");
  agent.socket.close();
  const availability = await browser.next((message) => message.type === "media-agent-availability");
  assert.equal(availability.version, 1);
  assert.deepEqual(availability.agents, [{ id: "owner-edge", online: false }]);
  const fallback = await browser.next((message) => message.type === "media-agent-state"
    && message.primary === null && message.routeEpoch > route.routeEpoch);
  assert.ok(fallback.routeEpoch > route.routeEpoch);
  browser.socket.close();
  observerA.socket.close();
  observerB.socket.close();
});

test("OIDC owner downloads, enrolls, authenticates and revokes a self-service media agent", async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "media-agent-self-service-"));
  fs.writeFileSync(path.join(directory, "media-edge-agent-linux-amd64"), "verified agent artifact");
  const issuer = "https://identity.test/realms/ananta";
  const oidcVerifier = {
    async verify(token) {
      if (token === "owner-token") {
        return { issuer, subject: "owner", displayName: "Owner" };
      }
      if (token === "other-token") {
        return { issuer, subject: "other", displayName: "Other" };
      }
      throw new AuthenticationError("invalid_token");
    },
  };
  const publicOrigin = "https://webrtc.example";
  const app = await startTestServer({
    publicOrigin,
    authMode: "required",
    oidcIssuer: issuer,
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    mediaAgentSelfServiceEnabled: true,
    mediaAgentRegistrationDb: path.join(directory, "registrations.sqlite"),
    mediaAgentArtifactDir: directory,
    mediaAgents: [{
      id: "minipc-edge",
      ownerPrincipal: `${issuer}|owner`,
      sharedSecret: "operator-agent-secret-material-32-characters",
    }],
  }, { oidcVerifier });
  context.after(async () => {
    await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const runtime = await fetch(`${app.httpUrl}/config`).then((response) => response.json());
  assert.equal(runtime.mediaAgents.selfService, true);
  assert.deepEqual(runtime.mediaAgents.targets.map(({ id }) => id), ["linux-amd64"]);

  const unauthenticated = await fetch(`${app.httpUrl}/api/media-agents`);
  assert.equal(unauthenticated.status, 401);
  const unknownField = await fetch(`${app.httpUrl}/api/media-agents/enrollments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: publicOrigin,
      authorization: "Bearer owner-token",
    },
    body: JSON.stringify({ label: "Arbeitszimmer", target: "linux-amd64", authority: "room-owner" }),
  });
  assert.equal(unknownField.status, 400);
  assert.equal((await unknownField.json()).error, "unknown_request_field");
  const enrollmentResponse = await fetch(`${app.httpUrl}/api/media-agents/enrollments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: publicOrigin,
      authorization: "Bearer owner-token",
    },
    body: JSON.stringify({ label: "Arbeitszimmer", target: "linux-amd64" }),
  });
  assert.equal(enrollmentResponse.status, 201);
  const enrollment = await enrollmentResponse.json();
  assert.match(enrollment.agentId, /^edge-[a-f0-9]{16}$/);
  assert.match(enrollment.artifactSha256, /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(enrollment, "enrollmentToken"), false);
  assert.match(enrollment.installer, new RegExp(enrollment.agentId));
  assert.doesNotMatch(enrollment.installer, /owner-token/);

  const artifact = await fetch(`${app.httpUrl}/downloads/media-edge-agent/linux-amd64`);
  assert.equal(artifact.status, 200);
  assert.equal(artifact.headers.get("x-content-sha256"), enrollment.artifactSha256);
  assert.equal(await artifact.text(), "verified agent artifact");

  const tokenMatch = enrollment.installer.match(/enrollment_token='([A-Za-z0-9_-]{43})'/);
  assert.ok(tokenMatch);
  const enrollmentToken = tokenMatch[1];
  const keyPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = { ...keyPair.publicKey.export({ format: "jwk" }), ext: true };
  const enrollingAgent = connect(`${app.wsUrl}/media-agent`);
  const enrollmentChallenge = await enrollingAgent.next((message) => message.type === "agent-challenge");
  const enrollmentTimestamp = Date.now();
  const enrollmentProof = crypto.sign(
    "sha256",
    Buffer.from(mediaAgentEnrollmentProofMessage(
      enrollment.agentId,
      enrollmentChallenge.nonce,
      enrollmentTimestamp,
      enrollmentToken,
      publicKey,
    )),
    { key: keyPair.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  enrollingAgent.socket.send(JSON.stringify({
    version: 1,
    type: "enroll",
    agentId: enrollment.agentId,
    enrollmentToken,
    timestamp: enrollmentTimestamp,
    publicKey,
    proof: enrollmentProof,
  }));
  const enrolled = await enrollingAgent.next((message) => message.type === "agent-enrolled");
  assert.equal(enrolled.agentId, enrollment.agentId);
  assert.match(enrolled.keyFingerprint, /^[A-Za-z0-9_-]{43}$/);

  const registeredAgent = connect(`${app.wsUrl}/media-agent`);
  const authChallenge = await registeredAgent.next((message) => message.type === "agent-challenge");
  const timestamp = Date.now();
  const proof = crypto.sign(
    "sha256",
    Buffer.from(mediaAgentSignatureMessage(enrollment.agentId, authChallenge.nonce, timestamp)),
    { key: keyPair.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  registeredAgent.socket.send(JSON.stringify({
    version: 2,
    type: "authenticate",
    agentId: enrollment.agentId,
    timestamp,
    proof,
  }));
  const authenticated = await registeredAgent.next((message) => message.type === "agent-authenticated");
  assert.equal(authenticated.agentId, enrollment.agentId);

  const ownerList = await fetch(`${app.httpUrl}/api/media-agents`, {
    headers: { authorization: "Bearer owner-token" },
  }).then((response) => response.json());
  assert.deepEqual(ownerList.agents.map(({ id, label, platform, online, revokedAt }) => ({
    id, label, platform, online, revokedAt,
  })), [{
    id: enrollment.agentId,
    label: "Arbeitszimmer",
    platform: "linux",
    online: true,
    revokedAt: 0,
  }]);
  assert.deepEqual(ownerList.operatorAgents, [{ id: "minipc-edge", online: false }]);
  const otherList = await fetch(`${app.httpUrl}/api/media-agents`, {
    headers: { authorization: "Bearer other-token" },
  }).then((response) => response.json());
  assert.deepEqual(otherList.operatorAgents, []);

  const forbiddenRevocation = await fetch(`${app.httpUrl}/api/media-agents/${enrollment.agentId}`, {
    method: "DELETE",
    headers: { origin: publicOrigin, authorization: "Bearer other-token" },
  });
  assert.equal(forbiddenRevocation.status, 404);
  const closed = new Promise((resolve) => registeredAgent.socket.once("close", resolve));
  const revocation = await fetch(`${app.httpUrl}/api/media-agents/${enrollment.agentId}`, {
    method: "DELETE",
    headers: { origin: publicOrigin, authorization: "Bearer owner-token" },
  });
  assert.equal(revocation.status, 200);
  await closed;
  const revokedList = await fetch(`${app.httpUrl}/api/media-agents`, {
    headers: { authorization: "Bearer owner-token" },
  }).then((response) => response.json());
  assert.equal(revokedList.agents[0].revokedAt > 0, true);
  assert.equal(revokedList.agents[0].online, false);
});

test("one browser atomically authorizes two owned agents for federation and cross-shard readiness", async (context) => {
  const issuer = "https://identity.test/realms/webrtc";
  const identities = Object.fromEntries(["owner", "helper", "two", "three", "four", "five"].map((subject) => [
    subject,
    { issuer, subject, displayName: subject },
  ]));
  const oidcVerifier = {
    async verify(token) {
      const identity = identities[token];
      if (!identity) throw new AuthenticationError("invalid_access_token");
      return identity;
    },
  };
  const agentDefinitions = [
    {
      id: "owner-edge",
      ownerPrincipal: `${issuer}|owner`,
      sharedSecret: "owner-edge-federation-secret-0123456789",
    },
    {
      id: "helper-edge",
      ownerPrincipal: `${issuer}|owner`,
      sharedSecret: "helper-edge-federation-secret-01234567",
    },
  ];
  const app = await startTestServer({
    authMode: "required",
    oidcIssuer: issuer,
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    mediaAgents: agentDefinitions,
    mediaAgentLeaseMs: 30_000,
    mediaAgentRenewMs: 10_000,
    mediaAgentShardMinParticipants: 6,
  }, { oidcVerifier });
  context.after(() => app.close());

  const agents = new Map();
  for (const definition of agentDefinitions) {
    const client = connect(`${app.wsUrl}/media-agent`);
    agents.set(definition.id, client);
    const challenge = await client.next((message) => message.type === "agent-challenge");
    const timestamp = Date.now();
    client.socket.send(JSON.stringify({
      type: "authenticate",
      agentId: definition.id,
      timestamp,
      proof: mediaAgentAuthProof(definition.sharedSecret, definition.id, challenge.nonce, timestamp),
    }));
    await client.next((message) => message.type === "agent-authenticated");
    client.socket.send(JSON.stringify({
      type: "capability",
      visible: true,
      battery: "mains",
      network: "fast",
      capacity: 90,
      load: 5,
      maxRooms: 8,
      maxPeers: 20,
      maxTracks: 80,
    }));
  }

  const create = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ mode: "room", title: "Federated room", visibility: "private" }),
  });
  const room = await create.json();
  const browsers = [];
  for (const subject of Object.keys(identities)) {
    if (subject !== "owner") {
      // The fixture uses a real registered private room; a raw code no longer
      // grants access. Authorize each synthetic federation peer explicitly.
      const invitation = await fetch(app.httpUrl + "/api/rooms/" + room.roomId + "/invite", {
        method: "POST", headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" }, body: "{}",
      });
      assert.equal(invitation.status, 201);
      const token = new URLSearchParams(new URL((await invitation.json()).inviteUrl).hash.slice(1)).get("roomInvite");
      const claim = await fetch(app.httpUrl + "/api/rooms/" + room.roomId + "/claim", {
        method: "POST", headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer " + subject }, body: JSON.stringify({ token }),
      });
      assert.equal(claim.status, 200);
    }
    const client = await connectAuthorized(app, room.roomId, subject, { authorization: `Bearer ${subject}` });
    const welcome = await client.next((message) => message.type === "welcome");
    browsers.push({ subject, client, peerId: welcome.peerId });
  }
  const owner = browsers.find(({ subject }) => subject === "owner");
  owner.client.socket.send(JSON.stringify({
    version: 1,
    type: "media-agent-consent-set",
    agentIds: ["owner-edge", "helper-edge"],
    automaticTakeover: false,
  }));
  const route = await owner.client.next((message) => (
    message.type === "media-agent-state" && message.forwarderIds?.length === 2
      && message.federationLinks?.length === 1
  ), 5_000);
  assert.equal(route.version, 3);
  const link = route.federationLinks[0];
  const senderAgentId = link.leftAgentId;
  const recipientAgentId = link.rightAgentId;
  const senderAgent = agents.get(senderAgentId);
  const recipientAgent = agents.get(recipientAgentId);
  await Promise.all([...agents.values()].map((client) => client.next((message) => (
    message.type === "agent-sync" && message.leases.some((lease) => (
      lease.roomId === room.roomId && lease.routeEpoch === route.routeEpoch
        && lease.federationLinks.some(({ linkId }) => linkId === link.linkId)
    ))
  ), 5_000)));

  senderAgent.socket.send(JSON.stringify({
    version: 1,
    type: "federation-signal",
    recipientAgentId,
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    linkId: link.linkId,
    candidate: null,
  }));
  const brokered = await recipientAgent.next((message) => message.type === "federation-peer-signal");
  assert.equal(brokered.fromAgentId, senderAgentId);
  assert.equal(brokered.recipientAgentId, undefined);
  assert.equal(brokered.linkId, link.linkId);
  senderAgent.socket.send(JSON.stringify({
    version: 1,
    type: "federation-signal",
    recipientAgentId,
    roomId: room.roomId,
    routeEpoch: route.routeEpoch - 1,
    linkId: link.linkId,
    candidate: null,
  }));
  assert.equal((await senderAgent.next((message) => message.type === "agent-error")).code, "stale_federation_link");

  for (const [agentId, remoteAgentId] of [
    [senderAgentId, recipientAgentId],
    [recipientAgentId, senderAgentId],
  ]) {
    agents.get(agentId).socket.send(JSON.stringify({
      version: 1,
      type: "federation-state",
      roomId: room.roomId,
      routeEpoch: route.routeEpoch,
      linkId: link.linkId,
      remoteAgentId,
      connected: true,
    }));
  }
  const federated = await owner.client.next((message) => (
    message.type === "media-agent-state"
      && message.routeEpoch === route.routeEpoch
      && message.federationLinks?.some((candidate) => (
        candidate.linkId === link.linkId && candidate.readyAgentIds.length === 2
      ))
  ), 5_000);
  assert.deepEqual(
    federated.federationLinks.find(({ linkId }) => linkId === link.linkId).readyAgentIds,
    [senderAgentId, recipientAgentId].sort(),
  );

  const publisherAssignment = route.publisherAssignments.find(({ agentId }) => agentId === "owner-edge");
  const subscriberAssignment = route.subscriberAssignments.find(({ agentId, peerId }) => (
    agentId === "helper-edge" && publisherAssignment.peerId !== peerId
  ));
  const publisher = browsers.find(({ peerId }) => peerId === publisherAssignment.peerId);
  const subscriber = browsers.find(({ peerId }) => peerId === subscriberAssignment.peerId);
  publisher.client.socket.send(JSON.stringify({
    type: "media-state",
    source: "camera",
    active: true,
    trackId: "camera-track",
  }));
  await subscriber.client.next((message) => (
    message.type === "media-state" && message.from === publisher.peerId
      && message.trackId === "camera-track"
  ));
  agents.get("owner-edge").socket.send(JSON.stringify({
    version: 2,
    type: "track-state",
    roomId: room.roomId,
    peerId: publisher.peerId,
    routeEpoch: route.routeEpoch,
    publicationId: "camera-track",
    layer: "high",
    rid: "f",
    active: true,
  }));
  await subscriber.client.next((message) => (
    message.type === "media-agent-track-state"
      && message.peerId === publisher.peerId
      && message.publicationId === "camera-track"
      && message.layer === "high"
  ));
  subscriber.client.socket.send(JSON.stringify({
    version: 1,
    type: "media-agent-subscription-intent",
    agentId: "helper-edge",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    publisherPeerId: publisher.peerId,
    publicationId: "camera-track",
    enabled: true,
    preferredLayer: "high",
    maximumLayer: "high",
  }));
  const pending = await publisher.client.next((message) => (
    message.type === "media-agent-subscription-state"
      && message.publicationId === "camera-track"
      && message.subscriberPeerId === subscriber.peerId
      && message.ready === false
  ));
  assert.equal(pending.selectedLayer, "high");
  assert.equal(pending.revision, 1);
  const helperSync = await agents.get("helper-edge").next((message) => (
    message.type === "agent-sync" && message.leases.some((lease) => (
      lease.roomId === room.roomId
        && lease.subscriptions.some(({ publicationId }) => publicationId === "camera-track")
        && lease.federationDemands.some(({ publicationId }) => publicationId === "camera-track")
    ))
  ), 5_000);
  const helperLease = helperSync.leases.find((lease) => lease.roomId === room.roomId);
  assert.equal(helperLease.subscriptions[0].subscriberPeerId, subscriber.peerId);
  assert.equal(helperLease.federationDemands[0].layer, "high");
  agents.get("helper-edge").socket.send(JSON.stringify({
    version: 2,
    type: "subscription-state",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    publisherPeerId: publisher.peerId,
    publicationId: "camera-track",
    subscriberPeerId: subscriber.peerId,
    selectedLayer: "high",
    revision: helperLease.subscriptions[0].revision,
    ready: true,
  }));
  const subscriberReady = await subscriber.client.next((message) => (
    message.type === "media-agent-subscription-state"
      && message.publicationId === "camera-track"
      && message.subscriberPeerId === subscriber.peerId
      && message.revision === helperLease.subscriptions[0].revision
      && message.ready === true
  ));
  subscriber.client.socket.send(JSON.stringify({
    version: 1,
    type: "media-agent-subscription-ack",
    agentId: "helper-edge",
    roomId: room.roomId,
    routeEpoch: route.routeEpoch,
    publisherPeerId: publisher.peerId,
    publicationId: "camera-track",
    revision: subscriberReady.revision,
    ready: true,
  }));
  const ready = await publisher.client.next((message) => (
    message.type === "media-agent-subscription-state"
      && message.publicationId === "camera-track" && message.ready === true
  ));
  assert.equal(ready.agentId, "helper-edge");
  assert.equal(ready.subscriberPeerId, subscriber.peerId);
  assert.equal(ready.revision, helperLease.subscriptions[0].revision);

  owner.client.socket.send(JSON.stringify({
    version: 1,
    type: "media-agent-consent-set",
    agentIds: [],
    automaticTakeover: false,
  }));
  const revoked = await owner.client.next((message) => (
    message.type === "media-agent-state" && message.forwarderIds?.length === 0
  ), 5_000);
  assert.equal(revoked.primary, null);

  for (const { client } of browsers) client.socket.close();
  for (const client of agents.values()) client.socket.close();
});

test("room directory keeps a public room id listed across a room-server restart", async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "room-directory-http-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const oidcVerifier = {
    async verify(token) {
      if (token !== "bot") throw new AuthenticationError("invalid_access_token");
      return { issuer: "https://identity.test/realms/webrtc", subject: "ananta-meet-bot", displayName: "Bot" };
    },
  };
  const config = {
    authMode: "required",
    oidcIssuer: "https://identity.test/realms/webrtc",
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    roomDirectoryDb: path.join(directory, "room-directory.sqlite"),
  };
  const first = await startTestServer(config, { oidcVerifier });
  const created = await fetch(`${first.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: first.httpUrl, authorization: "Bearer bot" },
    body: JSON.stringify({ mode: "room", title: "Ananta ai-snake", visibility: "public" }),
  }).then((response) => response.json());
  await first.close();

  const second = await startTestServer(config, { oidcVerifier });
  context.after(() => second.close());
  const anonymous = await fetch(`${second.httpUrl}/api/rooms`).then((response) => response.json());
  assert.deepEqual(anonymous.publicRooms.map(({ roomId, title }) => ({ roomId, title })), [
    { roomId: created.roomId, title: "Ananta ai-snake" },
  ]);
  const owner = await fetch(`${second.httpUrl}/api/rooms`, { headers: { authorization: "Bearer bot" } })
    .then((response) => response.json());
  assert.deepEqual(owner.ownRooms.map(({ roomId, owned }) => ({ roomId, owned })), [{ roomId: created.roomId, owned: true }]);
  const patched = await fetch(`${second.httpUrl}/api/rooms/${created.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: second.httpUrl, authorization: "Bearer bot" },
    body: JSON.stringify({ visibility: "public", title: "Ananta ai-snake" }),
  });
  assert.equal(patched.status, 200);
});

test("room directory separates public and owned rooms and enforces owner-only visibility changes", async (context) => {
  const identities = {
    owner: { issuer: "https://identity.test/realms/webrtc", subject: "owner", displayName: "Owner" },
    stranger: { issuer: "https://identity.test/realms/webrtc", subject: "stranger", displayName: "Stranger" },
  };
  const oidcVerifier = {
    async verify(token) {
      const identity = identities[token];
      if (!identity) throw new AuthenticationError("invalid_access_token");
      return identity;
    },
  };
  const app = await startTestServer({
    authMode: "required",
    oidcIssuer: "https://identity.test/realms/webrtc",
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
  }, { oidcVerifier });
  context.after(() => app.close());

  const create = async (title, visibility) => {
    const response = await fetch(`${app.httpUrl}/api/rooms`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
      body: JSON.stringify({ mode: "room", title, visibility }),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const publicRoom = await create("Offene Runde", "public");
  const privateRoom = await create("Nur per Einladung", "private");

  const participant = await connectAuthorized(app, publicRoom.roomId, "ignored", {
    authorization: "Bearer owner",
  });
  await participant.next((message) => message.type === "welcome");

  const anonymousList = await fetch(`${app.httpUrl}/api/rooms`).then((response) => response.json());
  assert.deepEqual(anonymousList.publicRooms.map((room) => room.roomId), [publicRoom.roomId]);
  assert.equal(anonymousList.publicRooms[0].participantCount, 1);
  assert.deepEqual(anonymousList.ownRooms, []);
  assert.equal(JSON.stringify(anonymousList).includes("issuer|owner"), false);

  const ownerList = await fetch(`${app.httpUrl}/api/rooms`, {
    headers: { authorization: "Bearer owner" },
  }).then((response) => response.json());
  assert.deepEqual(new Set(ownerList.ownRooms.map((room) => room.roomId)), new Set([
    publicRoom.roomId,
    privateRoom.roomId,
  ]));

  const strangerList = await fetch(`${app.httpUrl}/api/rooms`, {
    headers: { authorization: "Bearer stranger" },
  }).then((response) => response.json());
  assert.deepEqual(strangerList.ownRooms, []);
  const forbidden = await fetch(`${app.httpUrl}/api/rooms/${publicRoom.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer stranger" },
    body: JSON.stringify({ visibility: "private" }),
  });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: "room_owner_required" });

  const hidden = await fetch(`${app.httpUrl}/api/rooms/${publicRoom.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ visibility: "private" }),
  });
  assert.equal(hidden.status, 200);
  assert.equal((await hidden.json()).room.visibility, "private");
  assert.deepEqual((await fetch(`${app.httpUrl}/api/rooms`).then((response) => response.json())).publicRooms, []);

  const shown = await fetch(`${app.httpUrl}/api/rooms/${publicRoom.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ title: "Wieder sichtbar", visibility: "public" }),
  });
  assert.equal(shown.status, 200);
  const finalPublic = await fetch(`${app.httpUrl}/api/rooms`).then((response) => response.json());
  assert.deepEqual(finalPublic.publicRooms.map(({ title, visibility }) => ({ title, visibility })), [
    { title: "Wieder sichtbar", visibility: "public" },
  ]);

  const unauthenticatedUpdate = await fetch(`${app.httpUrl}/api/rooms/${publicRoom.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: app.httpUrl },
    body: JSON.stringify({ visibility: "private" }),
  });
  assert.equal(unauthenticatedUpdate.status, 401);
  const invalidUpdate = await fetch(`${app.httpUrl}/api/rooms/${publicRoom.roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ visibility: "listed" }),
  });
  assert.equal(invalidUpdate.status, 400);
  assert.deepEqual(await invalidUpdate.json(), { error: "invalid_room_visibility" });

  const unknownCreateField = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ mode: "room", title: "Unknown", visibility: "private", owner: "client" }),
  });
  assert.equal(unknownCreateField.status, 400);
  assert.deepEqual(await unknownCreateField.json(), { error: "unknown_request_field" });
  const publicPair = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ mode: "pair", visibility: "public" }),
  });
  assert.equal(publicPair.status, 400);
  assert.deepEqual(await publicPair.json(), { error: "room_visibility_requires_room" });
  const invalidTokenList = await fetch(`${app.httpUrl}/api/rooms`, {
    headers: { authorization: "Bearer invalid" },
  });
  assert.equal(invalidTokenList.status, 401);
  assert.deepEqual(await invalidTokenList.json(), { error: "invalid_access_token" });
  participant.socket.close();
});

test("persistent Pair Workspace binds two OIDC members and exposes an idempotent timeline", async (context) => {
  const identities = {
    owner: { issuer: "https://identity.test/realms/webrtc", subject: "owner", displayName: "Owner" },
    editor: { issuer: "https://identity.test/realms/webrtc", subject: "editor", displayName: "Editor" },
  };
  const oidcVerifier = {
    async verify(token) {
      const identity = identities[token];
      if (!identity) throw new AuthenticationError("invalid_access_token");
      return identity;
    },
  };
  const app = await startTestServer({
    authMode: "required",
    oidcIssuer: "https://identity.test/realms/webrtc",
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    pairWorkspaceEnabled: true,
    pairWorkspaceDb: ":memory:",
  }, { oidcVerifier });
  context.after(() => app.close());
  const createdResponse = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer owner" },
    body: JSON.stringify({ mode: "pair", persistent: true, title: "Pair Dev" }),
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.persistent, true);
  const invite = new URL(created.inviteUrl).searchParams.get("workspaceInvite");
  assert.ok(invite);
  const owner = await authorize(app, created.roomId, "ignored", {
    mode: "pair", authorization: "Bearer owner",
  });
  assert.equal(owner.response.status, 201);
  assert.deepEqual(owner.body.workspace, { workspaceId: created.workspaceId, role: "owner" });
  const editor = await authorize(app, created.roomId, "ignored", {
    mode: "pair", authorization: "Bearer editor", workspaceInvite: invite,
  });
  assert.equal(editor.response.status, 201);
  assert.equal(editor.body.workspace.role, "editor");

  const eventInput = { eventId: "decision-001", kind: "decision", payload: { text: "Ship it" } };
  const eventResponse = await fetch(`${app.httpUrl}/api/workspaces/${created.workspaceId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer editor" },
    body: JSON.stringify(eventInput),
  });
  assert.equal(eventResponse.status, 201);
  const event = await eventResponse.json();
  const repeated = await fetch(`${app.httpUrl}/api/workspaces/${created.workspaceId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, authorization: "Bearer editor" },
    body: JSON.stringify(eventInput),
  }).then((response) => response.json());
  assert.equal(repeated.idempotent, true);
  assert.equal(repeated.sequence, event.sequence);
  const timeline = await fetch(`${app.httpUrl}/api/workspaces/${created.workspaceId}/events`, {
    headers: { origin: app.httpUrl, authorization: "Bearer owner" },
  }).then((response) => response.json());
  assert.equal(timeline.events.length, 1);
  assert.deepEqual(timeline.events[0].payload, { text: "Ship it" });
});

test("authorized sessions receive ephemeral TURN credentials", async (context) => {
  const app = await startTestServer({
    turnUrls: ["turn:turn.test:3478?transport=udp"],
    turnSharedSecret: "integration-secret",
    turnCredentialTtlMs: 600_000,
  });
  context.after(() => app.close());
  const authorization = await authorize(app, "room-turn", "Ada");
  assert.equal(authorization.response.status, 201);
  assert.equal(authorization.body.iceServers.length, 2);
  assert.deepEqual(authorization.body.icePolicy.directIceServers, [{ urls: "stun:stun.test:3478" }]);
  assert.deepEqual(authorization.body.icePolicy.peerRelayIceServers, []);
  assert.equal(authorization.body.icePolicy.infrastructureRelayIceServers.length, 1);
  assert.equal(authorization.body.icePolicy.peerRelayAfterMs, 4_000);
  assert.equal(authorization.body.icePolicy.infrastructureRelayAfterMs, 9_000);
  assert.match(authorization.body.iceServers[1].username, /^\d+:[a-f0-9]{20}$/);
  assert.equal(authorization.body.iceServers[1].credentialType, "password");
});

test("authorized sessions keep Edge-TURN credentials in the second ICE tier", async (context) => {
  const app = await startTestServer({
    edgeTurnServers: [{
      id: "edge-one",
      urls: ["turn:edge.test:3478?transport=udp"],
      sharedSecret: "0123456789abcdef0123456789abcdef",
      realm: "edge.test",
    }],
    turnCredentialTtlMs: 600_000,
  });
  context.after(() => app.close());
  const authorization = await authorize(app, "room-edge", "Ada");
  assert.equal(authorization.response.status, 201);
  assert.equal(authorization.body.icePolicy.peerRelayIceServers.length, 1);
  assert.match(authorization.body.icePolicy.peerRelayIceServers[0].username, /^\d+:[a-f0-9]{20}$/);
  assert.deepEqual(authorization.body.icePolicy.infrastructureRelayIceServers, []);
  assert.equal(JSON.stringify(authorization.body).includes("0123456789abcdef0123456789abcdef"), false);
});

test("membership-bound ICE refresh re-issues TURN credentials only for a live session", async (context) => {
  const app = await startTestServer({
    turnUrls: ["turn:turn.test:3478?transport=udp"],
    turnSharedSecret: "integration-secret",
    turnCredentialTtlMs: 600_000,
  });
  context.after(() => app.close());
  const refresh = (body, headers = {}) => fetch(`${app.httpUrl}/api/ice-credentials`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.httpUrl, ...headers },
    body: JSON.stringify(body),
  });
  const ada = await connectAuthorized(app, "room-ice-refresh", "Ada");
  const grant = ada.authorization.body.iceRefresh;
  assert.equal(grant.path, "/api/ice-credentials");
  assert.match(grant.token, /^[A-Za-z0-9_-]{43}$/);
  const admittedUsername = ada.authorization.body.icePolicy.infrastructureRelayIceServers[0].username;
  assert.equal(grant.expiresAt, Number(admittedUsername.split(":")[0]) * 1000);
  await ada.next((message) => message.type === "welcome");

  const startedAt = Date.now();
  const response = await refresh({ refreshToken: grant.token });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["expiresAt", "icePolicy"]);
  const [server] = body.icePolicy.infrastructureRelayIceServers;
  assert.match(server.username, /^\d+:[a-f0-9]{20}$/);
  assert.equal(server.username.split(":")[1], admittedUsername.split(":")[1], "same opaque principal");
  assert.equal(server.credential, crypto.createHmac("sha1", "integration-secret").update(server.username).digest("base64"));
  const expiresAt = Number(server.username.split(":")[0]) * 1000;
  assert.equal(body.expiresAt, expiresAt);
  assert.ok(expiresAt >= Math.floor((startedAt + 600_000) / 1000) * 1000 && expiresAt <= Date.now() + 600_000);
  assert.deepEqual(body.icePolicy.directIceServers, [{ urls: "stun:stun.test:3478" }]);

  assert.equal((await refresh({})).status, 401);
  assert.equal((await refresh({ refreshToken: "a".repeat(43) })).status, 401);
  assert.equal((await refresh({ refreshToken: grant.token, extra: 1 })).status, 400);
  assert.equal((await refresh({ refreshToken: grant.token }, { origin: "https://evil.test" })).status, 400);
  const get = await fetch(`${app.httpUrl}/api/ice-credentials`, { headers: { origin: app.httpUrl } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("cache-control"), "no-store");

  // A grant is not usable before its WebSocket joined, nor after it left.
  const pending = await authorize(app, "room-ice-refresh", "Grace");
  assert.equal((await refresh({ refreshToken: pending.body.iceRefresh.token })).status, 401);
  const closed = new Promise((resolve) => ada.socket.once("close", resolve));
  ada.socket.close();
  await closed;
  for (let attempt = 0; attempt < 50 && app.registry.members("room-ice-refresh").length > 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await refresh({ refreshToken: grant.token })).status, 401);
});

test("sessions without ephemeral TURN credentials carry no ICE refresh grant", async (context) => {
  const app = await startTestServer();
  context.after(() => app.close());
  const authorization = await authorize(app, "room-no-turn", "Ada");
  assert.equal(authorization.response.status, 201);
  assert.equal(Object.hasOwn(authorization.body, "iceRefresh"), false);
});

for (const variant of ["normal", "reject", "handoff", "handoff-http-abort", "source-program", "source-program-audio", "source-program-video", "source-program-video-audio"]) test(variant.startsWith("source-program-video")
  ? `native source program HTTP v3 selects video strategy (${variant})`
  : variant === "source-program-audio"
  ? "native source program HTTP v5 selects mono output and fences v3 control across capability loss"
  : variant === "source-program"
  ? "native source program HTTP start emits a membership-bound v4 slate assignment without legacy ingress"
  : variant === "reject"
  ? "native output rejected by program authority is never advertised ready to the publisher"
  : variant === "handoff-http-abort" ? "aborted HTTP handoff cannot start a successor after a late stop ACK"
  : variant === "handoff" ? "two authenticated native packagers hand off one program only after the old stop ACK"
  : "native packager assignment is owner-, room-, device- and fence-bound end to end", async (context) => {
  const rejectOutput = variant === "reject";
  const sourceProgram = variant.startsWith("source-program");
  const videoOutput = variant.startsWith("source-program-video") ? { profile: "screen-v1" } : null;
  const audioOutput = variant.endsWith("-audio")
    ? { codec: "aac", sampleRate: 48000, channels: 1, targetBitsPerSecond: 48000 } : null;
  const issuer = "https://identity.test/realms/ananta";
  const identity = { issuer, subject: "owner", displayName: "Owner" };
  const ownerPrincipal = `${issuer}|owner`;
  const publicOrigin = "https://webrtc.example";
  const packagerId = "pkr_0123456789abcdef";
  const keyPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = { ...keyPair.publicKey.export({ format: "jwk" }), ext: true };
  const definition = {
    id: packagerId,
    ownerPrincipal,
    label: "Mini-PC Packager",
    platform: "linux",
    publicKey,
    keyFingerprint: "A".repeat(43),
  };
  const secondId = "pkr_fedcba9876543210";
  const secondKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const secondDefinition = { ...definition, id: secondId, label: "Second packager",
    publicKey: { ...secondKeys.publicKey.export({ format: "jwk" }), ext: true }, keyFingerprint: "C".repeat(43) };
  const definitions = [definition, secondDefinition];
  const nativePackagers = new NativePackagerControlRegistry({ definitions });
  const enrollmentStore = {
    list(principal) {
      return principal === ownerPrincipal ? definitions.map(definition => ({
        ...definition,
        createdAt: 1,
        lastAuthenticatedAt: 1,
        revokedAt: 0,
      })) : [];
    },
  };
  const broadcastRuntime = new BroadcastRuntimeRegistry({
    grantAuthority: {
      issue() { throw new Error("not_used"); },
      issueAnonymousPlayback() { throw new Error("not_used"); },
      revokeProgramEpoch() {},
    },
  });
  const oidcVerifier = {
    async verify(token) {
      if (token === "handoff-foreign-token") return { ...identity, subject: "handoff-foreign" };
      if (token !== "owner-token") throw new AuthenticationError("invalid_access_token");
      return identity;
    },
  };
  const app = await startTestServer({
    publicOrigin,
    authMode: "required",
    oidcIssuer: issuer,
    oidcJwksUrl: "https://identity.test/certs",
    oidcAudience: "webrtc-room-server",
    oidcClientId: "webrtc-browser",
    nativePackagerSelfServiceEnabled: true,
    broadcastNativeResourceLimits: ["handoff", "handoff-http-abort"].includes(variant) ? { encoderSlots: 2 } : undefined,
  }, { oidcVerifier, nativePackagers, nativePackagerEnrollmentStore: enrollmentStore, broadcastRuntime });
  context.after(() => app.close());

  const agent = connect(`${app.wsUrl}/native-packager`);
  context.after(() => agent.socket.terminate());
  const challenge = await agent.next((message) => message.type === "packager-challenge");
  const authenticationTimestamp = Date.now();
  const authenticationProof = crypto.sign(
    "sha256",
    Buffer.from(nativePackagerAuthMessage(packagerId, challenge.nonce, authenticationTimestamp)),
    { key: keyPair.privateKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  agent.socket.send(JSON.stringify({
    version: 1,
    type: "authenticate",
    packagerId,
    timestamp: authenticationTimestamp,
    proof: authenticationProof,
  }));
  assert.equal((await agent.next((message) => message.type === "packager-authenticated")).packagerId, packagerId);
  await agent.next((message) => message.type === "room-consent-sync");

  const roomResponse = await fetch(`${app.httpUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" },
    body: JSON.stringify({ mode: "room", title: "Native Broadcast", visibility: "private" }),
  });
  assert.equal(roomResponse.status, 201);
  const room = await roomResponse.json();
  const browser = await connectAuthorized(app, room.roomId, "ignored", {
    authorization: "Bearer owner-token", origin: publicOrigin, wsOrigin: publicOrigin,
  });
  const welcome = await browser.next((message) => message.type === "welcome");
  assert.equal(welcome.roomCreator, true);

  const consentResponse = await fetch(
    `${app.httpUrl}/api/native-packagers/${packagerId}/room-consents/${room.roomId}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" },
      body: JSON.stringify({ enabled: true }),
    },
  );
  assert.equal(consentResponse.status, 200);
  await agent.next((message) => message.type === "room-consent-sync" && message.roomIds.includes(room.roomId));

  const now = Date.now();
  agent.socket.send(JSON.stringify({
    version: 1,
    type: "capability",
    capability: {
      capabilityVersion: sourceProgram ? 2 : 1,
      ...(sourceProgram ? { sourcePrograms: true } : {}),
      agentId: packagerId,
      tenantId: broadcastTenantRef(issuer),
      ownerSubjectRef: broadcastSubjectRef(identity),
      deviceRef: `dev_${"B".repeat(43)}`,
      agentVersion: "0.7.0",
      ffmpegVersion: "6.1.1",
      videoEncoders: ["libx264"],
      audioEncoders: ["aac"],
      hardwareClass: "medium",
      cpuClass: "medium",
      gpuClass: "integrated",
      uploadClass: "5-15mbit",
      energyClass: "ac",
      health: "healthy",
      maximumRenditions: 2,
      maximumPixelsPerSecond: 1280 * 720 * 30,
      consentedRoomIds: [room.roomId],
      observedAt: now,
      expiresAt: now + 30_000,
    },
  }));
  await agent.next((message) => message.type === "capability-accepted");

  const programResponse = await fetch(`${app.httpUrl}/api/broadcasts`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" },
    body: JSON.stringify({
      requestVersion: 1, roomId: room.roomId, title: "Native Broadcast", visibility: "private",
    }),
  });
  assert.equal(programResponse.status, 201);
  const program = await programResponse.json();
  const fingerprint = deviceFingerprint(browser.authorization.device.publicKey.export({ format: "jwk" }));
  if (sourceProgram) {
    const start = { requestVersion: 1, trigger: "user-action", inputMode: "trusted-sframe-v1", packagerId,
      requestedRenditions: 2, allowHardwareAcceleration: false, deviceFingerprint: fingerprint };
    const validate = new Ajv2020({ strict: true }).compile(JSON.parse(fs.readFileSync(
      new URL("../contracts/native-packager/source-program-start.v1.schema.json", import.meta.url), "utf8")));
    assert.equal(validate(start), true);
    const post = body => fetch(`${app.httpUrl}/api/broadcasts/${program.control.programId}/native-source-programs`, {
      method: "POST", headers: { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" },
      body: JSON.stringify(body),
    });
    for (const patch of [{ sourceIds: ["src_0123456789abcdef"] }, { roomEpoch: 99 },
      { inputMode: "legacy" }, { requestVersion: 2 }]) {
      assert.equal(validate({ ...start, ...patch }), false);
      assert.equal((await post({ ...start, ...patch })).status, 400);
    }
    assert.equal((await post({ ...start, deviceFingerprint: "z".repeat(43) })).status, 403);
    const capability = nativePackagers.candidate(ownerPrincipal, packagerId).capability;
    agent.socket.send(JSON.stringify({ version: 1, type: "capability", capability: { ...capability, sourcePrograms: false } }));
    await agent.next(message => message.type === "capability-accepted");
    assert.equal((await post(start)).status, 409);
    assert.equal(app.nativePackagerAssignments.activeForProgram(program.control.programId), null);
    agent.socket.send(JSON.stringify({ version: 1, type: "capability", capability: { ...capability, sourcePrograms: true } }));
    await agent.next(message => message.type === "capability-accepted");
    if (audioOutput) {
      assert.equal((await post({ ...start, requestVersion: 2, audioOutput })).status, 409, "output requires explicit capability before allocating writer");
      assert.equal(app.nativePackagerAssignments.activeForProgram(program.control.programId), null);
      agent.socket.send(JSON.stringify({ version: 1, type: "capability", capability: { ...capability,
        capabilityVersion: 5, sourcePrograms: true, sourceAudioControlVersion: 3, sourceAudioEncodingVersion: 1 } }));
      await agent.next(message => message.type === "capability-accepted");
      for (const bad of [null, { ...audioOutput, channels: 3 }, { ...audioOutput, targetBitsPerSecond: 192001 }, { ...audioOutput, extra: true }]) {
        assert.equal((await post({ ...start, requestVersion: 2, audioOutput: bad })).status, 400);
        assert.equal(app.nativePackagerAssignments.activeForProgram(program.control.programId), null);
      }
    }
    if (videoOutput) {
      for (const patch of [{ videoOutput: null }, { videoOutput: { profile: "screen-v2" } },
        { videoOutput: { profile: "screen-v1", framesPerSecond: 60 } }, { audioOutput: undefined }]) {
        assert.equal((await post({ ...start, requestVersion: 3, videoOutput, audioOutput, ...patch })).status, 400);
        assert.equal(app.nativePackagerAssignments.activeForProgram(program.control.programId), null);
      }
    }
  }
  const assignmentResponse = await fetch(
    `${app.httpUrl}/api/broadcasts/${program.control.programId}/${sourceProgram ? "native-source-programs" : "native-assignments"}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" },
      body: JSON.stringify({
        requestVersion: videoOutput ? 3 : audioOutput ? 2 : 1,
        ...(videoOutput ? { videoOutput, audioOutput } : audioOutput ? { audioOutput } : {}),
        trigger: "user-action",
        packagerId,
        ...(sourceProgram ? { inputMode: "trusted-sframe-v1" } : { sourceIds: ["src_0123456789abcdef"] }),
        requestedRenditions: 2,
        allowHardwareAcceleration: false,
        deviceFingerprint: fingerprint,
      }),
    },
  );
  assert.equal(assignmentResponse.status, 201, JSON.stringify(await assignmentResponse.clone().json()));
  const assignmentBody = await assignmentResponse.json();
  const prepare = await agent.next((message) => message.type === "assignment-prepare");
  assert.equal(prepare.assignmentId, assignmentBody.assignment.assignmentId);
  assert.equal(prepare.roomId, room.roomId);
  assert.equal(prepare.programId, program.control.programId);
  assert.equal(prepare.publisherPeerId, sourceProgram ? undefined : welcome.peerId);
  assert.equal(prepare.version, audioOutput ? 5 : sourceProgram ? 4 : 3);
  assert.deepEqual(prepare.iceServers, [{ urls: ["stun:stun.test:3478"] }]);
  assert.equal(Object.hasOwn(prepare, "accessToken"), false);
  assert.equal(Object.hasOwn(prepare, "sdp"), false);
  if (videoOutput) {
    assert.deepEqual(prepare.profile.renditions.map(r => [r.width, r.height, r.framesPerSecond, r.videoBitsPerSecond]),
      [[640, 360, 10, 400000], [960, 540, 10, 800000]]);
    assert.equal(Object.hasOwn(prepare, "videoOutput"), false);
  }

  if (sourceProgram) {
    const validate = new Ajv2020({ strict: true }).compile(JSON.parse(fs.readFileSync(
      new URL(`../contracts/native-packager/assignment-prepare.v${audioOutput ? 5 : 4}.schema.json`, import.meta.url), "utf8")));
    assert.equal(validate(prepare), true, JSON.stringify(validate.errors));
    assert.equal(prepare.inputMode, "trusted-sframe-v1");
    assert.equal(prepare.sourceContext.roomEpoch, app.membershipEpoch(room.roomId));
    assert.equal(prepare.sourceContext.tenantId, broadcastTenantRef(issuer));
    assert.equal(prepare.sourceContext.granteeDeviceRef, `dev_${definition.keyFingerprint}`);
    assert.equal(assignmentBody.assignment.inputMode, "trusted-sframe-v1");
    for (const state of ["ready", "starting", "running"]) {
      agent.socket.send(JSON.stringify({ version: 1, type: "assignment-status", assignmentId: prepare.assignmentId,
        programEpoch: prepare.programEpoch, fencingRevision: prepare.fencingRevision,
        state, reasonCode: state === "running" ? "OUTPUT_READY" : "PREPARING", observedAt: Date.now() }));
      await browser.next(message => message.type === "native-packager-status" && message.state === state);
    }
    // Legacy ingress cannot be activated for this source-program assignment.
    if (audioOutput) {
      assert.deepEqual(prepare.audioOutput, audioOutput);
      assert.ok(prepare.profile.renditions.every(r => r.audioBitsPerSecond === audioOutput.targetBitsPerSecond));
      await exerciseNativeAudioOutputHttp({ app, agent, identity, ownerPrincipal, publicOrigin, packagerId,
        programId: program.control.programId, fingerprint, nativePackagers, broadcastRuntime, audioOutput });
    } else {
    await exerciseNativeSceneHttp({ app, agent, identity, ownerPrincipal, publicOrigin, packagerId,
      programId: program.control.programId, fingerprint, nativePackagers, broadcastRuntime });
    await exerciseNativeAudioHttp({ app, agent, identity, ownerPrincipal, publicOrigin, packagerId,
      programId: program.control.programId, fingerprint, nativePackagers, broadcastRuntime });
    }
    agent.socket.send(JSON.stringify({ version: 1, type: "assignment-signal", assignmentId: prepare.assignmentId,
      programEpoch: prepare.programEpoch, fencingRevision: prepare.fencingRevision,
      description: { type: "answer", sdp: "v=0\r\n" } }));
    assert.equal((await agent.next(message => message.type === "packager-error")).code, "stale_native_packager_signal");
    browser.socket.close(); return;
  }

  browser.socket.send(JSON.stringify({
    version: 1,
    type: "native-packager-signal",
    packagerId,
    assignmentId: prepare.assignmentId,
    programId: prepare.programId,
    programEpoch: prepare.programEpoch,
    fencingRevision: prepare.fencingRevision,
    description: { type: "offer", sdp: "v=0\r\n" },
  }));
  const relayedOffer = await agent.next((message) => message.type === "assignment-peer-signal");
  assert.equal(relayedOffer.publisherPeerId, welcome.peerId);
  assert.equal(relayedOffer.description.type, "offer");
  agent.socket.send(JSON.stringify({
    version: 1,
    type: "assignment-signal",
    assignmentId: prepare.assignmentId,
    programEpoch: prepare.programEpoch,
    fencingRevision: prepare.fencingRevision,
    description: { type: "answer", sdp: "v=0\r\n" },
  }));
  const relayedAnswer = await browser.next((message) => message.type === "native-packager-signal");
  assert.equal(relayedAnswer.packagerId, packagerId);
  assert.equal(relayedAnswer.description.type, "answer");

  agent.socket.send(JSON.stringify({
    version: 1,
    type: "assignment-status",
    assignmentId: prepare.assignmentId,
    programEpoch: prepare.programEpoch,
    fencingRevision: prepare.fencingRevision,
    state: "ready",
    reasonCode: "CAPABILITY_READY",
    observedAt: Date.now(),
  }));
  const listed = await fetch(`${app.httpUrl}/api/native-packagers`, {
    headers: { authorization: "Bearer owner-token" },
  }).then((response) => response.json());
  assert.equal(listed.assignments[0].state, "ready");

  const sendStatus = (state, reasonCode) => agent.socket.send(JSON.stringify({
    version: 1, type: "assignment-status", assignmentId: prepare.assignmentId,
    programEpoch: prepare.programEpoch, fencingRevision: prepare.fencingRevision,
    state, reasonCode, observedAt: Date.now(),
  }));
  sendStatus("starting", "INGRESS_STARTING");
  await browser.next((message) => message.type === "native-packager-status" && message.state === "starting");
  if (rejectOutput) {
    broadcastRuntime.markNativeOutputReady = () => {
      throw new BroadcastRuntimeError("stale_broadcast_packager_output", 409);
    };
    sendStatus("running", "OUTPUT_READY");
    const error = await agent.next((message) => message.type === "packager-error");
    assert.equal(error.code, "stale_broadcast_packager_output");
    await assert.rejects(browser.next((message) => message.type === "native-packager-status"
      && message.reasonCode === "OUTPUT_READY", 150), /timed out/);
    browser.socket.close();
    return;
  }
  sendStatus("running", "OUTPUT_READY");
  await browser.next((message) => message.type === "native-packager-status" && message.reasonCode === "OUTPUT_READY");

  if (variant.startsWith("handoff")) {
    const nextAgent = connect(`${app.wsUrl}/native-packager`);
    context.after(() => nextAgent.socket.terminate());
    const nextChallenge = await nextAgent.next(message => message.type === "packager-challenge");
    const timestamp = Date.now();
    nextAgent.socket.send(JSON.stringify({ version: 1, type: "authenticate", packagerId: secondId, timestamp,
      proof: crypto.sign("sha256", Buffer.from(nativePackagerAuthMessage(secondId, nextChallenge.nonce, timestamp)),
        { key: secondKeys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url") }));
    await nextAgent.next(message => message.type === "packager-authenticated");
    await nextAgent.next(message => message.type === "room-consent-sync");
    const headers = { "content-type": "application/json", origin: publicOrigin, authorization: "Bearer owner-token" };
    const consent = await fetch(`${app.httpUrl}/api/native-packagers/${secondId}/room-consents/${room.roomId}`, {
      method: "PUT", headers, body: JSON.stringify({ enabled: true }),
    });
    assert.equal(consent.status, 200);
    await nextAgent.next(message => message.type === "room-consent-sync" && message.roomIds.includes(room.roomId));
    nextAgent.socket.send(JSON.stringify({ version: 1, type: "capability", capability: {
      ...nativePackagers.candidate(ownerPrincipal, packagerId).capability, agentId: secondId,
      deviceRef: `dev_${"C".repeat(43)}`, observedAt: Date.now(), expiresAt: Date.now() + 30_000,
    } }));
    await nextAgent.next(message => message.type === "capability-accepted");
    const base = `${app.httpUrl}/api/broadcasts/${program.control.programId}`;
    const standbyReadBody = { requestVersion: 1, deviceFingerprint: fingerprint };
    const readStandbys = () => fetch(`${base}/native-standby-control`, { method: "POST", headers,
      body: JSON.stringify(standbyReadBody) }).then(response => {
      assert.equal(response.status, 200); return response.json();
    });
    const standbyBefore = await readStandbys();
    const standbyBody = { ...standbyReadBody, trigger: "user-action",
      expectedProgramRevision: standbyBefore.programRevision, expectedProgramEpoch: standbyBefore.programEpoch,
      expectedStandbyRevision: standbyBefore.standbyRevision, standbyPackagerIds: [secondId],
      requestedRenditions: 2, allowHardwareAcceleration: false };
    const standbyRequestSchema = new Ajv2020({ strict: true }).compile(JSON.parse(fs.readFileSync(
      new URL("../contracts/native-packager/standby-selection.v1.schema.json", import.meta.url), "utf8")));
    const standbyControlSchema = new Ajv2020({ strict: true }).compile(JSON.parse(fs.readFileSync(
      new URL("../contracts/native-packager/standby-control.v1.schema.json", import.meta.url), "utf8")));
    assert.equal(standbyRequestSchema(standbyBody), true);
    assert.equal(standbyRequestSchema({ ...standbyBody, extra: true }), false);
    for (const [body, expectedStatus] of [
      [{ ...standbyBody, extra: true }, 400],
      [{ ...standbyBody, standbyPackagerIds: [packagerId] }, 400],
      [{ ...standbyBody, deviceFingerprint: "z".repeat(43) }, 403],
      [{ ...standbyBody, expectedProgramEpoch: standbyBody.expectedProgramEpoch + 1 }, 409],
    ]) {
      const rejected = await fetch(`${base}/native-standbys`, { method: "PUT", headers, body: JSON.stringify(body) });
      assert.equal(rejected.status, expectedStatus);
    }
    for (const [changedHeaders, expectedStatus] of [
      [{ ...headers, authorization: "Bearer handoff-foreign-token" }, 404],
      [{ ...headers, origin: "https://foreign.example" }, 404],
      [{ ...headers, authorization: "" }, 401],
    ]) {
      const rejected = await fetch(`${base}/native-standbys`, { method: "PUT", headers: changedHeaders, body: JSON.stringify(standbyBody) });
      assert.equal(rejected.status, expectedStatus);
    }
    const standbyResponse = await fetch(`${base}/native-standbys`, { method: "PUT", headers, body: JSON.stringify(standbyBody) });
    assert.equal(standbyResponse.status, 200);
    const standbyAfter = await standbyResponse.json();
    assert.equal(standbyControlSchema(standbyAfter), true);
    assert.deepEqual(standbyAfter.standbyPackagerIds, [secondId]);
    assert.equal(standbyAfter.standbyRevision, standbyBefore.standbyRevision + 1);
    assert.deepEqual(await readStandbys(), standbyAfter);
    await assert.rejects(nextAgent.next(message => message.type === "assignment-prepare", 100), /timed out/);
    const staleStandbys = await fetch(`${base}/native-standbys`, { method: "PUT", headers, body: JSON.stringify(standbyBody) });
    assert.equal(staleStandbys.status, 409);
    const controlResponse = await fetch(`${base}/native-handoff-control`, { method: "POST", headers,
      body: JSON.stringify({ requestVersion: 1, deviceFingerprint: fingerprint }) });
    assert.equal(controlResponse.status, 200);
    const current = await controlResponse.json();
    const validateHandoff = new Ajv2020({ strict: true }).compile(JSON.parse(fs.readFileSync(
      new URL("../contracts/native-packager/handoff.v1.schema.json", import.meta.url), "utf8")));
    assert.equal(validateHandoff(current), true, JSON.stringify(validateHandoff.errors));
    assert.equal(current.writer.packagerId, packagerId);
    const body = { requestVersion: 1, trigger: "user-action", packagerId: secondId, deviceFingerprint: fingerprint,
      expectedProgramRevision: current.programRevision, expectedProgramEpoch: current.programEpoch,
      expectedFencingRevision: current.writer.fencingRevision, requestedRenditions: 2, allowHardwareAcceleration: false };
    assert.equal(validateHandoff(body), true, JSON.stringify(validateHandoff.errors));
    assert.equal(validateHandoff({ ...body, extra: true }), false);
    for (const privateProgramId of [program.control.programId, "prg_zzzzzzzzzzzzzzzz"]) {
      const privateResponse = await fetch(`${app.httpUrl}/api/broadcasts/${privateProgramId}/native-handoffs`, {
        method: "POST", headers: { ...headers, authorization: "Bearer handoff-foreign-token" }, body: JSON.stringify(body),
      });
      assert.equal(privateResponse.status, 404);
    }
    const rejected = await fetch(`${base}/native-handoffs`, { method: "POST", headers, body: JSON.stringify({ ...body, extra: true }) });
    assert.equal(rejected.status, 400);
    const transferController = new AbortController();
    const transfer = fetch(`${base}/native-handoffs`, { method: "POST", headers, body: JSON.stringify(body), signal: transferController.signal });
    const stop = await agent.next(message => message.type === "assignment-stop");
    assert.equal(stop.reasonCode, "PACKAGER_HANDOFF");
    assert.deepEqual((await readStandbys()).standbyPackagerIds, [], "handoff must discard the previous epoch's standby metadata");
    await assert.rejects(nextAgent.next(message => message.type === "assignment-prepare", 150), /timed out/);
    if (variant === "handoff-http-abort") {
      const aborted = assert.rejects(transfer, { name: "AbortError" });
      transferController.abort();
      await aborted;
      const deadline = Date.now() + 2000;
      while (broadcastRuntime.listMine(identity).owned[0].availability !== "ended" && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(broadcastRuntime.listMine(identity).owned[0].availability, "ended");
      sendStatus("stopped", "ASSIGNMENT_STOPPED");
      await assert.rejects(nextAgent.next(message => message.type === "assignment-prepare", 150), /timed out/);
      assert.equal(app.nativePackagerAssignments.activeForPackager(secondId), null);
      browser.socket.close(); nextAgent.socket.close(); agent.socket.close();
      return;
    }
    sendStatus("stopped", "ASSIGNMENT_STOPPED");
    const response = await transfer;
    assert.equal(response.status, 201, JSON.stringify(await response.clone().json()));
    const transferred = await response.json();
    const nextPrepare = await nextAgent.next(message => message.type === "assignment-prepare");
    assert.equal(transferred.program.programId, program.control.programId);
    assert.equal(transferred.program.programEpoch, current.programEpoch + 1);
    assert.notEqual(nextPrepare.resourceRef, prepare.resourceRef);
    assert.ok(nextPrepare.fencingRevision > prepare.fencingRevision);
    for (const [state, reasonCode] of [["ready", "CAPABILITY_READY"], ["starting", "INGRESS_STARTING"], ["running", "OUTPUT_READY"]]) {
      nextAgent.socket.send(JSON.stringify({ version: 1, type: "assignment-status", assignmentId: nextPrepare.assignmentId,
        programEpoch: nextPrepare.programEpoch, fencingRevision: nextPrepare.fencingRevision, state, reasonCode, observedAt: Date.now() }));
      await browser.next(message => message.type === "native-packager-status" && message.assignmentId === nextPrepare.assignmentId && message.state === state);
    }
    assert.equal(broadcastRuntime.programCount, 1);
    assert.equal(broadcastRuntime.listMine(identity).owned[0].availability, "live");
    const replay = await fetch(`${base}/native-handoffs`, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(replay.status, 409);
    agent.socket.send(JSON.stringify({ version: 1, type: "assignment-signal", assignmentId: prepare.assignmentId,
      programEpoch: prepare.programEpoch, fencingRevision: prepare.fencingRevision, description: { type: "answer", sdp: "v=0\r\n" } }));
    assert.equal((await agent.next(message => message.type === "packager-error")).code, "stale_native_packager_signal");
    assert.equal(broadcastRuntime.listMine(identity).owned[0].availability, "live");
    browser.socket.close(); nextAgent.socket.close();
    return;
  }
  assert.equal(broadcastRuntime.listMine(identity).owned[0].availability, "live");
  sendStatus("running", "OUTPUT_READY");
  await browser.next((message) => message.type === "native-packager-status" && message.reasonCode === "OUTPUT_READY");

  const liveOutput = broadcastRuntime.listMine(identity).owned[0];
  sendStatus("degraded", "SOURCE_PROGRAM_RESTARTING");
  await browser.next(message => message.type === "native-packager-status" && message.state === "degraded");
  assert.deepEqual(broadcastRuntime.listMine(identity).owned[0], { ...liveOutput, availability: "degraded" });
  sendStatus("running", "OUTPUT_READY");
  await browser.next(message => message.type === "native-packager-status" && message.reasonCode === "OUTPUT_READY");
  assert.deepEqual(broadcastRuntime.listMine(identity).owned[0], liveOutput);

  const stopResponse = await fetch(
    `${app.httpUrl}/api/native-packagers/${packagerId}/assignments/${prepare.assignmentId}`,
    { method: "DELETE", headers: { origin: publicOrigin, authorization: "Bearer owner-token" } },
  );
  assert.equal(stopResponse.status, 200);
  assert.equal((await agent.next((message) => message.type === "assignment-stop")).assignmentId, prepare.assignmentId);
  assert.equal((await stopResponse.json()).assignment.state, "draining");

  sendStatus("stopped", "STOP_COMPLETE");
  await browser.next(message => message.type === "native-packager-status" && message.state === "stopped");
  assert.equal(agent.socket.readyState, 1, "a valid stop receipt does not kill the reusable agent control connection");

  browser.socket.close();
  agent.socket.close();
});

test("managed room invitation and moderation enforce HTTP tickets and actual WebSocket race", async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"managed-room-test-"));
  const verifier={async verify(token) {
    if (!["a","b","c"].includes(token)) throw new AuthenticationError("invalid_access_token");
    return {issuer:"https://identity.test/realms/ananta", subject:token, displayName:token.toUpperCase()};
  }};
  const config={authMode:"required",oidcIssuer:"https://identity.test/realms/ananta",oidcJwksUrl:"https://identity.test/certs",oidcAudience:"webrtc-room-server",roomDirectoryDb:path.join(root,"rooms.sqlite"),roomIdleTtlMs:1000};
  let app=await startTestServer(config,{oidcVerifier:verifier});
  t.after(async()=>{await app.close();fs.rmSync(root,{recursive:true,force:true})});
  const api=(method,resource,token,body)=>fetch(app.httpUrl+resource,{
    method,headers:{origin:app.httpUrl,...(token?{authorization:"Bearer "+token}:{}),...(body===undefined?{}:{"content-type":"application/json"})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
  const create=async visibility => {
    const r=await api("POST","/api/rooms","a",{mode:"room",title:"Synthetic "+visibility,visibility});
    assert.equal(r.status,201);return (await r.json()).roomId;
  };
  const privateRoom=await create("private"),publicRoom=await create("public");
  const pathFor=(room,resource)=>"/api/rooms/"+room+"/"+resource;
  const auth=(room,token)=>authorize(app,room,"Synthetic",{authorization:"Bearer "+token});
  assert.equal((await auth(privateRoom,"b")).response.status,403);
  assert.equal((await auth("room-000000000000000001","b")).response.status,403);
  assert.equal((await api("GET",pathFor(privateRoom,"members"),"b")).status,403);
  assert.equal((await api("POST",pathFor(privateRoom,"invite"),"b",{})).status,403);
  const inviteRes=await api("POST",pathFor(privateRoom,"invite"),"a",{});
  assert.equal(inviteRes.status,201);
  const invite=await inviteRes.json();
  const token=new URLSearchParams(new URL(invite.inviteUrl).hash.slice(1)).get("roomInvite");
  assert.equal((await api("POST",pathFor(privateRoom,"claim"),"b",{token})).status,200);
  assert.equal((await api("POST",pathFor(privateRoom,"claim"),"c",{token})).status,403);
  const b=await connectAuthorized(app,privateRoom,"B",{authorization:"Bearer b"});
  assert.equal((await b.next(x=>x.type==="welcome")).authenticated,true);
  const management=await (await api("GET",pathFor(privateRoom,"members"),"a")).json();
  assert.equal(management.members[0].displayName,"B");
  assert.equal(management.members[0].active,true);
  assert.equal((await api("POST",pathFor(privateRoom,"members"),"b",{memberId:management.members[0].memberId,action:"ban"})).status,403);
  // A fresh device has an unused ticket before the owner bans; handshake must still be rejected.
  const ticket=await auth(privateRoom,"b");assert.equal(ticket.response.status,201);
  assert.equal((await api("POST",pathFor(privateRoom,"members"),"a",{memberId:management.members[0].memberId,action:"ban"})).status,200);
  assert.equal((await b.next(x=>x.type==="error")).code,"room_banned");
  const stale=connect(app.wsUrl+ticket.body.signalingPath,app.httpUrl);
  assert.equal((await stale.next(x=>x.type==="error")).code,"room_banned");
  assert.equal((await auth(privateRoom,"b")).response.status,403);
  const visitor=await connectAuthorized(app,publicRoom,"B",{authorization:"Bearer b"});
  await visitor.next(x=>x.type==="welcome");
  const visitorId=(await (await api("GET",pathFor(publicRoom,"members"),"a")).json()).members[0].memberId;
  assert.equal((await api("POST",pathFor(publicRoom,"members"),"a",{memberId:visitorId,action:"ban"})).status,200);
  assert.equal((await visitor.next(x=>x.type==="error")).code,"room_banned");
  await app.close();
  app=await startTestServer(config,{oidcVerifier:verifier});
  const mine=await (await api("GET","/api/rooms","a")).json();
  assert.equal(mine.ownRooms.length,2);
  assert.equal((await auth(publicRoom,"b")).response.status,403);
  assert.equal((await auth(privateRoom,"b")).response.status,403);
  assert.equal((await api("POST",pathFor(publicRoom,"members"),"a",{memberId:visitorId,action:"unban"})).status,200);
  assert.equal((await auth(publicRoom,"b")).response.status,201);
  const privateMember=(await (await api("GET",pathFor(privateRoom,"members"),"a")).json()).members[0];
  assert.equal((await api("POST",pathFor(privateRoom,"members"),"a",{memberId:privateMember.memberId,action:"unban"})).status,200);
  assert.equal((await auth(privateRoom,"b")).response.status,403);
  assert.equal((await api("GET","/api/rooms","b")).status,200);
});
