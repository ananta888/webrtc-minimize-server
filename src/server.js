import { machineReceiveAuthorization } from "./machine-receive-authorization.js";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

import { loadConfig } from "./config.js";
import {SecondBrainRelay,SecondBrainRelayError,SECOND_BRAIN_WIRE_MAX_BYTES} from "./second-brain-relay.js";
import { MachineAdmission, machineMessageAllowed } from "./machine-admission.js";
import { createMachineTrustReload, bindMachineTrustReload } from "./machine-trust-reload.js";
import { machineIntegrationStatus } from "./machine-integration-status.js";
import { MachineLeaseError, MachineSessionLeases } from "./machine-session-leases.js";
import { machineSessionObservation } from "./machine-session-observation.js";
import { MachineReceivePolicy, MachineReceivePolicyError } from "./machine-receive-policy.js";
import { DeviceProofError, DeviceProofVerifier } from "./device-proof.js";
import { MediaAgentEnrollmentError, MediaAgentEnrollmentStore } from "./media-agent-enrollment-store.js";
import { MediaAgentInstallerError, MediaAgentInstallerService } from "./media-agent-installers.js";
import { parseBrowserMediaAgentMessage, parseMediaAgentMessage } from "./media-agent-protocol.js";
import { MediaAgentRegistry } from "./media-agent-registry.js";
import { buildRoomTopology } from "./media-topology.js";
import { RelayHealthTracker } from "./relay-health.js";
import {
  normalizeRoomTitle,
  normalizeRoomVisibility,
  RoomDirectory,
  RoomDirectoryError,
} from "./room-directory.js";
import { AuthenticationError, bearerToken, createOidcVerifier } from "./oidc-verifier.js";
import { PairWorkspaceError, PairWorkspaceStore } from "./pair-workspace-store.js";
import {
  encodeServerMessage,
  normalizeDisplayName,
  normalizeRoomId,
  parseClientMessage,
  ProtocolError,
} from "./protocol.js";
import { BreakoutRegistry, MIN_BREAKOUT_GRANT_MS } from "./breakout-set.js";
import { RoomAdmissionError, RoomFullError, RoomRegistry } from "./room-registry.js";
import { REMOVE_UNDO_MS, RoomModerationError } from "./room-moderation.js";
import { MeetObservability } from "./meet-observability.js";
import { BroadcastUsageLedger } from "./broadcast-budget-policy.js";
import { BroadcastFailoverCoordinator } from "./broadcast-failover-coordinator.js";
import { SessionTicketError, SessionTicketStore } from "./session-tickets.js";
import { createMediaAgentIceServers } from "./media-agent-ice.js";
import { issueIcePolicy } from "./ice-policy.js";
import { ICE_REFRESH_PATH, IceRefreshError, IceRefreshGrantStore } from "./ice-refresh-grants.js";
import { createNativePackagerIceServers } from "./native-packager-ice.js";
import { MediaMtxExternalAuthError, MediaMtxExternalAuthService } from "./mediamtx-external-auth.js";
import { createMediaMtxControlClient } from "./mediamtx-control.js";
import { BroadcastHlsProxy, BroadcastHlsProxyError } from "./broadcast-hls-proxy.js";
import {
  BroadcastPlaybackSessionError,
  BroadcastPlaybackSessionStore,
} from "./broadcast-playback-session-store.js";
import { BroadcastAbuseGuard } from "./broadcast-admission-control.js";
import { BroadcastHealthRegistry } from "./broadcast-observability.js";
import { BroadcastRuntimeMetrics } from "./broadcast-runtime-metrics.js";
import { hostResourceCounts } from "./broadcast-metric-samples.js";
import { BroadcastMetricsHttp } from "./broadcast-metrics-http.js";
import { MeetMetricsHttp } from "./meet-metrics-http.js";
import { BroadcastRuntimeError, BroadcastRuntimeRegistry } from "./broadcast-runtime-registry.js";
import { BroadcastProgramError } from "./broadcast-program-machine.js";
import { broadcastSubjectRef, broadcastTenantRef } from "./broadcast-identifiers.js";
import { BroadcastAudienceError } from "./broadcast-action-policy.js";
import { BroadcastGrantAuthority, BroadcastGrantError } from "./broadcast-grant-authority.js";
import { BroadcastDeviceProofError } from "./broadcast-device-proof.js";
import {
  NativePackagerEnrollmentError,
  NativePackagerEnrollmentStore,
} from "./native-packager-enrollment-store.js";
import {
  NativePackagerControlError,
  NativePackagerControlRegistry,
  parseNativePackagerMessage,
} from "./native-packager-control.js";
import {
  NativePackagerInstallerError,
  NativePackagerInstallerService,
} from "./native-packager-installers.js";
import {
  NativePackagerAssignmentError,
  NativePackagerAssignmentRegistry,
} from "./native-packager-assignment.js";
import { handoffNativePackager } from "./native-packager-handoff.js";
import { NativePackagerStandbyError } from "./native-packager-standby.js";
import { NativePackagerPolicyError } from "./native-packager-policy.js";
import { previewNativeSourceCapacity } from "./native-source-capacity-preview.js";
import { NativeSourceSceneBroker, NativeSourceSceneError } from "./native-source-scene-broker.js";
import { directNativeSourceScene } from "./native-source-scene-director.js";
import { NativeSourceLabels } from "./native-source-labels.js";
import { BroadcastPlaybackObservation } from "./broadcast-playback-observation.js";
import { BroadcastProgramHistoryQuery } from "./broadcast-program-history-query.js";
import { NATIVE_SCENE_REPLIES } from "./native-source-scene-wire.js";
import { NativeSourceAudioBroker, NativeSourceAudioError } from "./native-source-audio-broker.js";
import { directNativeSourceAudio } from "./native-source-audio-director.js";
import { NATIVE_AUDIO_REPLIES } from "./native-source-audio-wire.js";
import { BroadcastSourceRequests, BroadcastSourceRequestError } from "./broadcast-source-requests.js";
import { TrustedBroadcastSourceGrants } from "./trusted-broadcast-source-grants.js";
import { TrustedBroadcastSourceControl } from "./trusted-broadcast-source-control.js";
import { TrustedBroadcastSourceActions } from "./trusted-broadcast-source-actions.js";
import { executeSourceModeration } from "./broadcast-source-moderation.js";
import { applyHttpKeepAlive } from "./http-keep-alive.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(MODULE_DIR, "../dist/browser");
const DEFAULT_DRAWIO_DIR = path.resolve(MODULE_DIR, "../third_party/drawio/webapp");
const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
  [".ttf", "font/ttf"],
  [".eot", "application/vnd.ms-fontobject"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
  [".xml", "application/xml; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
]);
const MAX_HTTP_BODY_BYTES = 16 * 1024;
const MAX_MEDIA_AGENT_SYNC_BYTES = 32 * 1024 * 1024;
const ROOM_REQUEST_FIELDS = new Set(["mode", "persistent", "title", "visibility"]);
const ROOM_UPDATE_FIELDS = new Set(["title", "visibility"]);
const ICE_REFRESH_REQUEST_FIELDS = new Set(["refreshToken"]);
const SESSION_REQUEST_FIELDS = new Set(["roomId", "displayName", "mode", "deviceProof", "workspaceInvite", "machineReceiveVersion"]);
const EVENT_REQUEST_FIELDS = new Set(["eventId", "correlationId", "kind", "payload"]);
const CURSOR_REQUEST_FIELDS = new Set(["sequence"]);
const PRESENCE_REQUEST_FIELDS = new Set(["state", "documentId", "line", "column", "leaseId", "epoch", "ttlMs"]);
const ROLE_REQUEST_FIELDS = new Set(["principal", "role", "expectedRevision"]);
const MEDIA_AGENT_ENROLLMENT_FIELDS = new Set(["label", "target"]);
const NATIVE_PACKAGER_ENROLLMENT_FIELDS = new Set(["label", "target"]);

function sendJson(response, statusCode, body, extraHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
    ...extraHeaders,
  });
  response.end(payload);
}

function securityHeaders(config, { voskWorker = false, drawio = false, meetShell = false, secondBrainScanner = false } = {}) {
  const connectSources = drawio || secondBrainScanner ? ["'self'"] : ["'self'", "ws:", "wss:", "https://raw.githubusercontent.com"];
  if (voskWorker) connectSources.push("blob:");
  if (!drawio && !secondBrainScanner && config.oidcIssuer) connectSources.push(new URL(config.oidcIssuer).origin);
  return {
    "content-security-policy": [
      "default-src 'self'",
      `connect-src ${connectSources.join(" ")}`,
      `script-src 'self' 'wasm-unsafe-eval'${voskWorker || drawio ? " 'unsafe-eval'" : ""}`,
      secondBrainScanner ? "style-src 'self'" : "style-src 'self' 'unsafe-inline'",
      secondBrainScanner ? "worker-src 'self'" : "worker-src 'self' blob:",
      drawio || secondBrainScanner ? "img-src 'self' data: blob:" : "img-src 'self' data:",
      "media-src 'self' blob:",
      "object-src 'none'",
      ...(meetShell && !drawio ? ["frame-src 'self' https://*.ts.net:9443/embedded.html"] : []),
      "base-uri 'none'",
      drawio || secondBrainScanner ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      secondBrainScanner ? "form-action 'none'" : "form-action 'self'",
    ].join("; "),
    "permissions-policy": secondBrainScanner ? "camera=(self), microphone=(), display-capture=()" : "camera=(self), microphone=(self), display-capture=(self)",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": drawio || secondBrainScanner ? "SAMEORIGIN" : "DENY",
  };
}

function requestOriginAllowed(request, config) {
  const origin = request.headers.origin;
  if (!origin) return true;
  if (config.publicOrigin) return origin === config.publicOrigin;
  const expectedProtocols = request.socket.encrypted ? ["https:"] : ["http:", "https:"];
  try {
    const parsed = new URL(origin);
    return expectedProtocols.includes(parsed.protocol) && parsed.host === request.headers.host;
  } catch {
    return false;
  }
}

function safeSend(socket, message, maximumBytes = Number.POSITIVE_INFINITY) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  const encoded = encodeServerMessage(message);
  if (Buffer.byteLength(encoded) > maximumBytes) {
    socket.close(1009, "server control message too large");
    return false;
  }
  socket.send(encoded);
  return true;
}

function publicRuntimeConfig(config, services = {}) {
  const targets = services.mediaAgentInstallerService?.availableTargets() || [];
  return {
    iceServers: [
      ...config.stunUrls.map((urls) => ({ urls })),
      ...config.turnServers,
    ],
    maxRoomParticipants: config.maxRoomParticipants,
    auth: {
      mode: config.authMode,
      issuer: config.oidcIssuer,
      clientId: config.oidcClientId,
      audience: config.oidcAudience,
    },
    pairParticipants: 2,
    turnConfigured: config.turnUrls.length > 0,
    edgeRelayConfigured: config.edgeTurnServers.length > 0,
    mediaE2ee: {
      mode: config.mediaE2eeMode,
      cipherSuite: "AES_128_GCM_SHA256_128",
      frameEnvelope: "codec-prefix-v1",
    },
    mediaAgents: {
      configured: services.mediaAgents?.configured || config.mediaAgents.length > 0,
      selfService: config.mediaAgentSelfServiceEnabled,
      targets,
      unsignedArtifacts: targets.length > 0,
      leaseMs: config.mediaAgentLeaseMs,
      maxStandbys: config.mediaAgentMaxStandbys,
      minimumParticipants: config.mediaAgentMinParticipants,
      shardMinParticipants: config.mediaAgentShardMinParticipants,
    },
    nativePackagers: {
      selfService: config.nativePackagerSelfServiceEnabled,
      configured: Boolean(services.nativePackagers?.configured),
      publicationEnabled: Boolean(
        config.nativePackagerSelfServiceEnabled
        && config.broadcastNativeOutputEnabled
        && services.broadcastRuntime,
      ),
      endpoint: config.nativePackagerSelfServiceEnabled ? "/native-packager" : "",
      targets: services.nativePackagerInstallerService?.availableTargets() || [],
      unsignedArtifacts: Boolean(services.nativePackagerInstallerService?.availableTargets()?.length),
    },
    broadcast: {
      whip: {
        configurationVersion: 1,
        compatibilityProfile: config.broadcastWhipProfile,
        enabled: Boolean(config.broadcastWhipEndpoint && services.broadcastRuntime),
        endpointUrl: config.broadcastWhipEndpoint,
        allowedRedirectOrigins: config.broadcastWhipRedirectOrigins,
        trickleIce: config.broadcastWhipTrickleIce,
        simulcast: config.broadcastWhipSimulcastEnabled ? {
          enabled: true,
          sendEncodings: [
            { rid: "q", active: true, maxBitrate: 120_000, maxFramerate: 6, scaleResolutionDownBy: 4 },
            { rid: "h", active: true, maxBitrate: 420_000, maxFramerate: 15, scaleResolutionDownBy: 2 },
            { rid: "f", active: true, maxBitrate: 1_200_000, maxFramerate: 24, scaleResolutionDownBy: 1 },
          ],
        } : { enabled: false, sendEncodings: [] },
        codecPreferences: {
          audio: config.broadcastWhipAudioCodecs,
          video: config.broadcastWhipVideoCodecs,
        },
        requestTimeoutMs: config.broadcastWhipRequestTimeoutMs,
        iceGatheringTimeoutMs: config.broadcastWhipIceGatheringTimeoutMs,
        connectionTimeoutMs: config.broadcastWhipConnectionTimeoutMs,
        maximumResponseBytes: 128 * 1024,
        maximumSdpBytes: 64 * 1024,
        maximumIceFragmentBytes: 16 * 1024,
        maximumCandidates: 64,
        retryBudget: config.broadcastWhipRetryBudget,
      },
    },
    optimization: {
      activeSpeakerLimit: config.activeSpeakerLimit,
      peerRelayEnabled: config.peerMediaRelayEnabled,
      peerRelayMinParticipants: config.peerMediaRelayMinParticipants,
      peerRelayMaxChildren: config.peerMediaRelayMaxChildren,
      peerRelayMaxHops: config.peerMediaRelayMaxHops,
      routeLeaseMs: config.peerRouteLeaseMs,
      dataOverlayEnabled: config.peerDataOverlayEnabled,
    },
    pairWorkspaceEnabled: config.pairWorkspaceEnabled,
  };
}

async function serveStatic(request, response, pathname, config, publicDir, { drawio = false, secondBrainScanner = false } = {}) {
  let requestedPath;
  try {
    requestedPath = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    sendJson(response, 400, { error: "invalid_path" });
    return;
  }
  let absolutePath = path.resolve(publicDir, `.${requestedPath}`);
  if (absolutePath !== publicDir && !absolutePath.startsWith(`${publicDir}${path.sep}`)) {
    sendJson(response, 404, { error: "not_found" }, securityHeaders(config));
    return;
  }
  try {
    let content;
    try {
      content = await fs.readFile(absolutePath);
    } catch (error) {
      if ((error.code === "ENOENT" || error.code === "EISDIR") && !path.extname(requestedPath)) {
        absolutePath = path.join(publicDir, "index.html");
        content = await fs.readFile(absolutePath);
        requestedPath = "/index.html";
      } else {
        throw error;
      }
    }
    response.writeHead(200, {
      "content-type": MIME_TYPES.get(path.extname(absolutePath)) || "application/octet-stream",
      "content-length": content.length,
      "cache-control": requestedPath === "/index.html" ? "no-cache" : "public, max-age=300",
      ...securityHeaders(config, { voskWorker: requestedPath === "/assets/vosk-worker.js", drawio, secondBrainScanner, meetShell: !secondBrainScanner && requestedPath === "/index.html" }),
    });
    response.end(content);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      sendJson(response, 404, { error: "not_found" }, securityHeaders(config));
      return;
    }
    throw error;
  }
}

function requestOrigin(request, config) {
  return request.headers.origin
    || config.publicOrigin
    || `${request.socket.encrypted ? "https" : "http"}://${request.headers.host}`;
}

async function readJsonBody(request, maximumBytes = MAX_HTTP_BODY_BYTES) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maximumBytes) throw new ProtocolError("request_too_large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ProtocolError("invalid_json");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProtocolError("invalid_request");
  }
  return value;
}

function normalizeMode(value) {
  const mode = String(value || "room");
  if (!new Set(["room", "pair"]).has(mode)) throw new ProtocolError("invalid_room_mode");
  return mode;
}

function assertAllowedKeys(value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new ProtocolError("unknown_request_field");
  }
}

async function authenticateRequest(request, config, oidcVerifier) {
  const token = bearerToken(request.headers.authorization);
  if (!token) {
    if (config.authMode === "required") throw new AuthenticationError("authentication_required");
    return null;
  }
  if (config.authMode === "disabled") throw new AuthenticationError("authentication_disabled");
  return oidcVerifier.verify(token);
}

async function authenticateOptionalRequest(request, config, oidcVerifier) {
  const token = bearerToken(request.headers.authorization);
  if (!token) return null;
  if (config.authMode === "disabled") throw new AuthenticationError("authentication_disabled");
  return oidcVerifier.verify(token);
}

function principalFor(identity) {
  return identity ? `${identity.issuer}|${identity.subject}` : "";
}

function identityForPrincipal(principal) {
  const value = String(principal || "");
  const separator = value.lastIndexOf("|");
  if (separator < 1 || separator === value.length - 1) return null;
  return Object.freeze({ issuer: value.slice(0, separator), subject: value.slice(separator + 1) });
}

function stopProgramForPrincipal(broadcastRuntime, principal, programId) {
  const identity = identityForPrincipal(principal);
  if (!broadcastRuntime || !identity) return;
  try { broadcastRuntime.stopProgram(identity, programId); } catch { /* fail closed during transport cleanup */ }
}

function errorStatus(error) {
  if(error instanceof SecondBrainRelayError)return error.status;
  if (error instanceof NativeSourceSceneError) return error.status;
  if (error instanceof NativeSourceAudioError) return error.status;
  if (error instanceof BroadcastSourceRequestError) return error.status;
  if (error instanceof MachineLeaseError) return error.status;
  if (error instanceof IceRefreshError) return error.status;
  if (error instanceof RoomDirectoryError) return error.status;
  if (error instanceof PairWorkspaceError) return error.status;
  if (error instanceof MediaAgentEnrollmentError || error instanceof MediaAgentInstallerError) return error.status;
  if (error instanceof NativePackagerEnrollmentError || error instanceof NativePackagerControlError
    || error instanceof NativePackagerPolicyError
    || error instanceof NativePackagerAssignmentError
    || error instanceof NativePackagerStandbyError
    || error instanceof NativePackagerInstallerError) return error.status;
  if (error instanceof MediaMtxExternalAuthError) return error.status;
  if (error instanceof BroadcastHlsProxyError || error instanceof BroadcastPlaybackSessionError) return error.status;
  if (error instanceof BroadcastRuntimeError) return error.status;
  if (error instanceof BroadcastAudienceError || error instanceof BroadcastGrantError) return error.status;
  if (error instanceof BroadcastDeviceProofError) return 400;
  if (error instanceof AuthenticationError) return 401;
  if (error instanceof ProtocolError || error instanceof DeviceProofError) return 400;
  return 500;
}

function iceCredentialTtlMs(config, notAfter, now = Date.now()) {
  return notAfter
    ? Math.min(config.turnCredentialTtlMs, Math.max(MIN_BREAKOUT_GRANT_MS, notAfter - now))
    : config.turnCredentialTtlMs;
}

function observeIssuedTurn(meetObservability, issued) {
  if (issued.peerEdge) meetObservability?.turn("peer-edge", issued.peerEdge);
  if (issued.infrastructure) meetObservability?.turn("infrastructure", issued.infrastructure);
}

function createHttpHandler(config, registry, services) {
  const nativeSourceScenes = services.nativeSourceScenes;
  const nativeSourceAudios = services.nativeSourceAudios;
  const {
    machineAdmission,
    machineSessions,
    oidcVerifier,
    deviceProofVerifier,
    ticketStore,
    iceRefreshGrants,
    workspaceStore,
    directory,
    publicDir,
    drawioDir,
    mediaAgents,
    mediaAgentEnrollmentStore,
    mediaAgentInstallerService,
    mediaAgentEvents,
    nativePackagers,
    nativePackagerEnrollmentStore,
    nativePackagerInstallerService,
    nativePackagerAssignments,
    mediaMtxExternalAuthService,
    broadcastHlsProxy,
    broadcastAbuseGuard,
    nativeCapacityPreviewGuard,
    broadcastHealthRegistry,
    broadcastRuntime,
    broadcastSourceRequests,
    meetObservability,
    meetMetricsHttp,
  } = services;
  return async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname.startsWith("/api/second-brain/")) {
        const relay=services.secondBrainRelay;
        if(!relay||url.search)throw new SecondBrainRelayError("second_brain_relay_unavailable",404);
        if(!requestOriginAllowed(request,config))throw new SecondBrainRelayError("origin_denied",403);
        const method=request.method;
        const bridge=url.pathname.match(/^\/api\/second-brain\/bridge\/(enroll|poll|result)$/);
        if(bridge){
          // Bridge never executes browser requests or accepts cross-origin web calls.
          if(method!=="POST"||request.headers.origin)throw new SecondBrainRelayError("second_brain_bridge_unauthorized",403);
          const secret=bearerToken(request.headers.authorization);
          if(bridge[1]!=="enroll")relay.authorizeBridge(secret);
          const release=bridge[1]==="result"?relay.beginBridgeUpload(secret):()=>{};
          try{
            const input=await readJsonBody(request,bridge[1]==="result"?SECOND_BRAIN_WIRE_MAX_BYTES:4096);
            if(bridge[1]==="poll")assertAllowedKeys(input,new Set());
            const result=bridge[1]==="enroll"?relay.enrollBridge(input):bridge[1]==="poll"?relay.poll(secret):relay.result(secret,input);
            sendJson(response,200,result,securityHeaders(config));return;
          }finally{release()}
        }
        if(method==="GET"&&url.pathname==="/api/second-brain/agents"){
          const identity=await authenticateRequest(request,config,oidcVerifier);
          if(!identity)throw new AuthenticationError("authentication_required");
          sendJson(response,200,relay.agents(principalFor(identity)),securityHeaders(config));return;
        }
        const match=url.pathname.match(/^\/api\/second-brain\/rooms\/(room-[a-f0-9]{18})\/(connection|enrollment|disconnect|requests|agents)(?:\/([A-Za-z0-9_-]{22})(?:\/(ack|cancel))?)?$/);
        if(!match)throw new SecondBrainRelayError("not_found",404);
        const identity=await authenticateRequest(request,config,oidcVerifier);
        if(!identity)throw new AuthenticationError("authentication_required");
        const principal=principalFor(identity),[,room,operation,id,ack]=match;
        let result,status=200;
        if(method==="GET"&&operation==="connection"&&!id)result=relay.connection(room,principal);
        else if(method==="POST"&&!id&&operation==="agents")result=relay.updateAgent(room,principal,await readJsonBody(request,1024));
        else if(method==="POST"&&!id&&(operation==="enrollment"||operation==="disconnect")){
          assertAllowedKeys(await readJsonBody(request,128),new Set());
          result=operation==="enrollment"?relay.enrollment(room,principal):relay.revoke(room,principal);
        }else if(method==="POST"&&operation==="requests"&&!id){
          // Reject non-owner before reading an encrypted upload.
          const release=relay.beginUpload(room,principal);
          try{result=relay.submit(room,principal,await readJsonBody(request,SECOND_BRAIN_WIRE_MAX_BYTES));status=202}
          finally{release()}
        }else if(method==="GET"&&operation==="requests"&&id&&!ack)result=relay.request(room,principal,id);
        else if(method==="POST"&&operation==="requests"&&id&&ack){
          assertAllowedKeys(await readJsonBody(request,128),new Set());result=ack==="ack"?relay.acknowledge(room,principal,id):relay.cancel(room,principal,id);
        }else throw new SecondBrainRelayError("method_not_allowed",405);
        sendJson(response,status,result,securityHeaders(config));return;
      }
      if (url.pathname === "/api/broadcasts/metrics") {
        const result = await services.broadcastMetricsHttp.read(request, url);
        response.writeHead(result.status, { ...securityHeaders(config), ...result.headers });
        response.end(result.body);
        return;
      }
      if (url.pathname === "/api/meet/metrics") {
        const result = await meetMetricsHttp.read(request, url);
        response.writeHead(result.status, { ...securityHeaders(config), ...result.headers });
        response.end(result.body);
        return;
      }
      if (request.method === "GET" && url.pathname === "/healthz") {
        sendJson(response, 200, {
          status: "ok",
          rooms: registry.roomCount,
          participants: registry.participantCount,
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/config") {
        sendJson(response, 200, publicRuntimeConfig(config, services), securityHeaders(config));
        return;
      }
      if (url.pathname === "/downloads/native-packager/release.json" && request.method === "GET") {
        if (url.search || !config.nativePackagerSelfServiceEnabled || !nativePackagerInstallerService) {
          throw new NativePackagerInstallerError("native_packager_release_unavailable", 404);
        }
        const { body } = nativePackagerInstallerService.release();
        response.writeHead(200, { ...securityHeaders(config), "content-type": "application/json",
          "content-length": body.length, "content-disposition": 'attachment; filename="native-packager-release.v1.json"',
          "cache-control": "no-store" });
        response.end(body);
        return;
      }
      const nativePackagerArtifactMatch = url.pathname.match(
        /^\/downloads\/native-packager\/([a-z0-9-]+)$/,
      );
      if (nativePackagerArtifactMatch && request.method === "GET") {
        if (!config.nativePackagerSelfServiceEnabled || !nativePackagerInstallerService) {
          throw new NativePackagerInstallerError("native_packager_artifact_unavailable", 404);
        }
        const artifact = nativePackagerInstallerService.artifact(nativePackagerArtifactMatch[1]);
        const file = await fs.open(artifact.filename, "r");
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== artifact.size) {
          await file.close();
          throw new NativePackagerInstallerError("native_packager_artifact_unavailable", 503);
        }
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": artifact.size,
          "content-disposition": `attachment; filename="${artifact.artifact}"`,
          "cache-control": "no-store",
          "x-content-sha256": artifact.sha256,
          ...securityHeaders(config),
        });
        const stream = file.createReadStream();
        stream.on("error", () => response.destroy());
        stream.pipe(response);
        return;
      }
      if (url.pathname === "/api/native-packagers" && request.method === "GET") {
        if (url.search || !config.nativePackagerSelfServiceEnabled || !nativePackagerEnrollmentStore) {
          throw new NativePackagerEnrollmentError("native_packager_self_service_disabled", 404);
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity);
        const registrations = new Map(nativePackagerEnrollmentStore.list(ownerPrincipal)
          .map((item) => [item.id, item]));
        sendJson(response, 200, {
          packagers: nativePackagers.list(ownerPrincipal).map((item) => ({
            ...registrations.get(item.id),
            ...item,
          })),
          assignments: nativePackagerAssignments.list(ownerPrincipal),
        }, securityHeaders(config));
        return;
      }
      if (url.pathname === "/api/native-packagers/enrollments" && request.method === "POST") {
        if (!config.nativePackagerSelfServiceEnabled || !nativePackagerEnrollmentStore
          || !nativePackagerInstallerService || url.search
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          throw new NativePackagerEnrollmentError("native_packager_self_service_disabled", 404);
        }
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, NATIVE_PACKAGER_ENROLLMENT_FIELDS);
        const target = nativePackagerInstallerService.target(input.target);
        const enrollment = nativePackagerEnrollmentStore.createEnrollment({
          ownerPrincipal: principalFor(identity),
          label: input.label,
          platform: target.platform,
        });
        const installer = nativePackagerInstallerService.installer({
          enrollment,
          targetId: target.id,
          publicOrigin: config.publicOrigin,
          stunUrls: config.stunUrls,
        });
        sendJson(response, 201, {
          packagerId: enrollment.packagerId,
          expiresAt: enrollment.expiresAt,
          target: installer.target,
          filename: installer.filename,
          artifactSha256: installer.artifactSha256,
          artifactBytes: installer.artifactBytes,
          installer: installer.content,
        }, securityHeaders(config));
        return;
      }
      const nativePackagerMigrationMatch = url.pathname.match(/^\/api\/native-packagers\/(pkr_[A-Za-z0-9_-]{16,64})\/migration$/);
      if (nativePackagerMigrationMatch && request.method === "POST") {
        if (!config.nativePackagerSelfServiceEnabled || !nativePackagerEnrollmentStore || !nativePackagerInstallerService || url.search
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          throw new NativePackagerEnrollmentError("native_packager_migration_unavailable", 404);
        }
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const owned = nativePackagerEnrollmentStore.list(principalFor(identity)).find(item => item.id === nativePackagerMigrationMatch[1] && !item.revokedAt);
        if (!owned) throw new NativePackagerEnrollmentError("native_packager_migration_unavailable", 404);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["target", "revision", "sha256"]));
        if (typeof input.target !== "string" || typeof input.revision !== "string" || !/^[a-f0-9]{40}$/.test(input.revision)
          || typeof input.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.sha256)) throw new ProtocolError("invalid_request");
        const target = nativePackagerInstallerService.target(input.target);
        const release = nativePackagerInstallerService.release().manifest;
        if (owned.platform !== target.platform || input.revision !== release.revision || input.sha256 !== target.sha256) {
          throw new NativePackagerInstallerError("native_packager_migration_release_mismatch", 409);
        }
        if (nativePackagerAssignments.activeForPackager(owned.id)) throw new NativePackagerControlError("native_packager_migration_requires_idle", 409);
        const migration = nativePackagerInstallerService.migration({ packagerId: owned.id, targetId: target.id, publicOrigin: config.publicOrigin, stunUrls: config.stunUrls });
        sendJson(response, 200, { version: 1, type: "native-packager-migration", packagerId: owned.id, target: target.id,
          revision: release.revision, artifactSha256: target.sha256, filename: migration.filename, script: migration.content }, securityHeaders(config));
        return;
      }
      const nativePackagerConsentMatch = url.pathname.match(
        /^\/api\/native-packagers\/(pkr_[A-Za-z0-9_-]{16,64})\/room-consents\/([A-Za-z0-9_-]{4,64})$/,
      );
      if (nativePackagerConsentMatch && request.method === "PUT") {
        if (!config.nativePackagerSelfServiceEnabled || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          throw new NativePackagerEnrollmentError("native_packager_self_service_disabled", 404);
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["enabled"]));
        if (!registry.membersForPrincipal(principalFor(identity))
          .some(({ roomId }) => roomId === nativePackagerConsentMatch[2])) {
          throw new NativePackagerControlError("native_packager_room_membership_required", 403);
        }
        const consent = nativePackagers.consent(
          principalFor(identity),
          nativePackagerConsentMatch[1],
          nativePackagerConsentMatch[2],
          input.enabled,
        );
        safeSend(nativePackagers.socketFor(nativePackagerConsentMatch[1]),
          nativePackagers.consentState(nativePackagerConsentMatch[1]));
        if (!input.enabled) {
          const activeAssignment = nativePackagerAssignments.activeForPackager(nativePackagerConsentMatch[1]);
          if (activeAssignment?.roomId === nativePackagerConsentMatch[2]) {
            const stoppedAssignment = nativePackagerAssignments.stop(
              principalFor(identity), activeAssignment.packagerId, activeAssignment.assignmentId, "CONSENT_REVOKED",
            );
            safeSend(nativePackagers.socketFor(activeAssignment.packagerId), stoppedAssignment.command);
            broadcastRuntime?.stopProgram(identity, activeAssignment.programId);
          }
        }
        sendJson(response, 200, consent, securityHeaders(config));
        return;
      }
      const nativePackagerMatch = url.pathname.match(
        /^\/api\/native-packagers\/(pkr_[A-Za-z0-9_-]{16,64})$/,
      );
      if (nativePackagerMatch && request.method === "DELETE") {
        if (!config.nativePackagerSelfServiceEnabled || !nativePackagerEnrollmentStore
          || url.search || !requestOriginAllowed(request, config)) {
          throw new NativePackagerEnrollmentError("native_packager_self_service_disabled", 404);
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const revoked = nativePackagers.revoke(principalFor(identity), nativePackagerMatch[1]);
        const failedAssignment = nativePackagerAssignments.failPackager(
          revoked.packagerId, "PACKAGER_REVOKED",
        );
        if (failedAssignment) broadcastRuntime?.stopProgram(identity, failedAssignment.programId);
        revoked.socket?.close(1008, "native_packager_revoked");
        sendJson(response, 200, {
          packagerId: revoked.packagerId,
          revokedAt: revoked.revokedAt,
        }, securityHeaders(config));
        return;
      }
      const nativePackagerAssignmentMatch = url.pathname.match(
        /^\/api\/native-packagers\/(pkr_[A-Za-z0-9_-]{16,64})\/assignments\/(asn_[A-Za-z0-9_-]{16,64})$/,
      );
      if (nativePackagerAssignmentMatch && request.method === "DELETE") {
        if (!config.nativePackagerSelfServiceEnabled || url.search || !requestOriginAllowed(request, config)) {
          throw new NativePackagerEnrollmentError("native_packager_self_service_disabled", 404);
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity);
        nativePackagers.candidate(ownerPrincipal, nativePackagerAssignmentMatch[1]);
        const stopped = nativePackagerAssignments.stop(
          ownerPrincipal,
          nativePackagerAssignmentMatch[1],
          nativePackagerAssignmentMatch[2],
          "OWNER_STOP",
        );
        if (stopped.command) {
          safeSend(nativePackagers.socketFor(nativePackagerAssignmentMatch[1]), stopped.command);
          broadcastRuntime?.stopProgram(identity, stopped.snapshot.programId);
        }
        sendJson(response, 200, { assignment: stopped.snapshot }, securityHeaders(config));
        return;
      }
      if (url.pathname.startsWith("/api/native-packagers/")) {
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/readyz") {
        const observedAt = Date.now();
        broadcastHealthRegistry.update({
          component: "control-plane", status: "healthy", reasonCode: "READY", observedAt,
        });
        if (config.broadcastNativeOutputEnabled) {
          broadcastHealthRegistry.update({
            component: "trusted-packager", ...nativePackagers.readiness(observedAt), observedAt,
          });
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 2_000);
          let originHealthy = false;
          try {
            const originResponse = await fetch(new URL("/healthz", config.broadcastGatewayOrigin), {
              method: "GET", redirect: "error", signal: controller.signal,
            });
            originHealthy = originResponse.status === 204;
            await originResponse.body?.cancel();
          } catch { /* fail closed as an unavailable optional dependency */ }
          finally { clearTimeout(timeout); }
          broadcastHealthRegistry.update({
            component: "origin-cdn",
            status: originHealthy ? "healthy" : "unavailable",
            reasonCode: originHealthy ? "NATIVE_ORIGIN_READY" : "NATIVE_ORIGIN_FAILED",
            observedAt,
          });
        }
        const readiness = broadcastHealthRegistry.snapshot(observedAt);
        sendJson(response, readiness.status === "ok" ? 200 : 503, readiness, securityHeaders(config));
        return;
      }
      if (url.pathname === "/api/broadcasts/public") {
        if (!broadcastRuntime || request.method !== "GET" || url.search) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        sendJson(response, 200, {
          programs: broadcastRuntime.listPublic(broadcastTenantRef(config.oidcIssuer)),
        }, securityHeaders(config));
        return;
      }
      if (url.pathname === "/api/broadcasts/mine") {
        if (!broadcastRuntime || request.method !== "GET" || url.search) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        sendJson(response, 200, broadcastRuntime.listMine(identity), securityHeaders(config));
        return;
      }
      if (url.pathname === "/api/broadcasts") {
        if (!broadcastRuntime || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        const member = registry.membersForPrincipal(principalFor(identity)).find(
          (candidate) => candidate.roomId === String(input.roomId || ""),
        );
        const created = broadcastRuntime.createProgram(identity, member, input);
        sendJson(response, 201, created, securityHeaders(config));
        return;
      }
      const broadcastPublisherChallengeMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/publisher-challenges$/,
      );
      if (broadcastPublisherChallengeMatch) {
        if (!broadcastRuntime || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["requestVersion", "action", "sourceIds", "deviceFingerprint"]));
        if (!/^[A-Za-z0-9_-]{43}$/.test(input.deviceFingerprint || "")) {
          throw new BroadcastRuntimeError("invalid_broadcast_device_fingerprint");
        }
        const activeMember = registry.membersForPrincipal(principalFor(identity))
          .find((candidate) => candidate.deviceFingerprint === input.deviceFingerprint);
        const challenge = broadcastRuntime.createPublisherChallenge(
          identity,
          activeMember,
          broadcastPublisherChallengeMatch[1],
          { requestVersion: input.requestVersion, action: input.action, sourceIds: input.sourceIds },
        );
        sendJson(response, 201, challenge, securityHeaders(config));
        return;
      }
      const broadcastPublisherAuthorizationMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/publisher-authorizations$/,
      );
      if (broadcastPublisherAuthorizationMatch) {
        if (!broadcastRuntime || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        const authorization = await broadcastRuntime.authorizePublisher(identity, broadcastPublisherAuthorizationMatch[1], input);
        const { action, ...publicAuthorization } = authorization;
        sendJson(response, 201, {
          ...publicAuthorization,
          ...(action === "whip:create" ? {
            resourceUrl: `${config.broadcastWhipResourceBase}/${authorization.resourceRef}/whip`,
          } : {}),
        }, securityHeaders(config));
        return;
      }
      const broadcastPlaybackChallengeMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/playback-challenges$/,
      );
      const broadcastNativeAssignmentMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/(native-assignments|native-source-programs)$/,
      );
      const nativeHandoffMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/(native-handoff-control|native-handoffs)$/,
      );
      const nativeStandbyMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/(native-standby-control|native-standbys)$/,
      );
      const historyMatch = url.pathname.match(/^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/native-program-history$/);
      if (historyMatch) {
        if (!broadcastRuntime || config.authMode !== "required" || !config.nativePackagerSelfServiceEnabled
          || request.method !== "POST" || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity), input = await readJsonBody(request, 512);
        const result = services.broadcastProgramHistory.query({ identity, ownerPrincipal, input, programId: historyMatch[1],
          runtime: broadcastRuntime,
          getMember: () => registry.membersForPrincipal(ownerPrincipal).find(p => p.deviceFingerprint === input.deviceFingerprint) });
        sendJson(response, 200, result, securityHeaders(config));
        return;
      }
      const playbackCapacityMatch = url.pathname.match(/^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/playback-capacity$/);
      if (playbackCapacityMatch) {
        if (!broadcastRuntime || !services.broadcastPlaybackSessions || config.authMode !== "required"
          || !config.nativePackagerSelfServiceEnabled || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity), input = await readJsonBody(request, 1024);
        const result = services.broadcastPlaybackObservation.query({ identity, ownerPrincipal, input,
          programId: playbackCapacityMatch[1], runtime: broadcastRuntime, sessions: services.broadcastPlaybackSessions,
          getMember: () => registry.membersForPrincipal(ownerPrincipal).find(p => p.deviceFingerprint === input.deviceFingerprint) });
        sendJson(response, 200, result, securityHeaders(config));
        return;
      }
      const nativeSceneMatch = url.pathname.match(/^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/native-source-scene$/);
      const nativeLabelsMatch = url.pathname.match(/^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/native-source-labels$/);
      if (nativeLabelsMatch) {
        if (!services.nativeSourceLabels || !services.trustedBroadcastSourceControl || !broadcastRuntime
          || config.authMode !== "required" || !config.nativePackagerSelfServiceEnabled
          || request.method !== "POST" || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity), input = await readJsonBody(request);
        const result = services.nativeSourceLabels.query({ identity, ownerPrincipal, programId: nativeLabelsMatch[1], input,
          getMember: () => registry.membersForPrincipal(ownerPrincipal).find(p => p.deviceFingerprint === input.deviceFingerprint),
          runtime: broadcastRuntime, assignments: nativePackagerAssignments, control: nativePackagers,
          sources: services.trustedBroadcastSourceControl });
        sendJson(response, 200, result, securityHeaders(config));
        return;
      }
      const nativeAudioMatch = url.pathname.match(/^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/native-source-audio$/);
      if (nativeAudioMatch) {
        if (!nativeSourceAudios || !broadcastRuntime || config.authMode !== "required" || !config.nativePackagerSelfServiceEnabled
          || request.method !== "POST" || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity), input = await readJsonBody(request);
        const abort = new AbortController(), onClose = () => abort.abort();
        response.once("close", onClose);
        if (response.destroyed) abort.abort();
        try {
          const result = await directNativeSourceAudio({ identity, ownerPrincipal, programId: nativeAudioMatch[1], input,
            getMember: () => registry.membersForPrincipal(ownerPrincipal).find(p => p.deviceFingerprint === input.deviceFingerprint),
            runtime: broadcastRuntime, assignments: nativePackagerAssignments, control: nativePackagers,
            broker: nativeSourceAudios, signal: abort.signal });
          sendJson(response, 200, result, securityHeaders(config));
        } finally { response.off("close", onClose); }
        return;
      }
      if (nativeSceneMatch) {
        if (!nativeSourceScenes || !broadcastRuntime || config.authMode !== "required" || !config.nativePackagerSelfServiceEnabled
          || request.method !== "POST" || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity), input = await readJsonBody(request);
        const abort = new AbortController(), onClose = () => abort.abort();
        response.once("close", onClose);
        if (response.destroyed) abort.abort();
        try {
          const result = await directNativeSourceScene({ identity, ownerPrincipal, programId: nativeSceneMatch[1], input,
            getMember: () => registry.membersForPrincipal(ownerPrincipal).find(p => p.deviceFingerprint === input.deviceFingerprint),
            runtime: broadcastRuntime, assignments: nativePackagerAssignments, control: nativePackagers,
            broker: nativeSourceScenes, signal: abort.signal });
          sendJson(response, 200, result, securityHeaders(config));
        } finally { response.off("close", onClose); }
        return;
      }
      if (nativeStandbyMatch) {
        const controlOnly = nativeStandbyMatch[2] === "native-standby-control";
        if (!broadcastRuntime || !config.nativePackagerSelfServiceEnabled
          || request.method !== (controlOnly ? "POST" : "PUT") || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(controlOnly ? ["requestVersion", "deviceFingerprint"] : [
          "requestVersion", "deviceFingerprint", "trigger", "expectedProgramRevision", "expectedProgramEpoch",
          "expectedStandbyRevision", "standbyPackagerIds", "requestedRenditions", "allowHardwareAcceleration",
        ]));
        if (input.requestVersion !== 1 || typeof input.deviceFingerprint !== "string"
          || !/^[A-Za-z0-9_-]{43}$/.test(input.deviceFingerprint)) throw new NativePackagerStandbyError("invalid_native_standby_selection");
        const member = registry.membersForPrincipal(ownerPrincipal)
          .find(candidate => candidate.deviceFingerprint === input.deviceFingerprint);
        if (controlOnly) {
          sendJson(response, 200, broadcastRuntime.nativeStandbyControl(identity, member, nativeStandbyMatch[1]), securityHeaders(config));
        } else {
          const { deviceFingerprint: _, ...selection } = input;
          const result = broadcastRuntime.selectNativeStandbys(identity, member, nativeStandbyMatch[1], selection,
            (packagerId, admissionRequest) => {
              if (nativePackagerAssignments.activeForPackager(packagerId)) {
                throw new NativePackagerAssignmentError("native_packager_assignment_conflict", 409);
              }
              return nativePackagerAssignments.previewReplacement(ownerPrincipal, packagerId, admissionRequest,
                nativePackagerAssignments.activeForProgram(nativeStandbyMatch[1])?.assignmentId, member?.id);
            });
          sendJson(response, 200, result, securityHeaders(config));
        }
        return;
      }
      if (url.pathname === "/api/broadcast-source-requests") {
        if (!broadcastSourceRequests || config.authMode !== "required" || !config.nativePackagerSelfServiceEnabled || request.method !== "POST"
          || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        sendJson(response, ["create", "create-own"].includes(input.action) ? 201 : 200,
          broadcastSourceRequests.execute(identity, input), securityHeaders(config));
        return;
      }
      if (nativeHandoffMatch) {
        if (!broadcastRuntime || !config.nativePackagerSelfServiceEnabled || request.method !== "POST"
          || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity);
        const input = await readJsonBody(request);
        const controlOnly = nativeHandoffMatch[2] === "native-handoff-control";
        assertAllowedKeys(input, new Set(controlOnly ? ["requestVersion", "deviceFingerprint"] : [
          "requestVersion", "trigger", "deviceFingerprint", "packagerId", "expectedProgramRevision",
          "expectedProgramEpoch", "expectedFencingRevision", "requestedRenditions", "allowHardwareAcceleration",
        ]));
        if (input.requestVersion !== 1 || typeof input.deviceFingerprint !== "string"
          || !/^[A-Za-z0-9_-]{43}$/.test(input.deviceFingerprint)) throw new BroadcastRuntimeError("invalid_native_packager_handoff");
        const getMember = () => registry.membersForPrincipal(ownerPrincipal)
          .find(candidate => candidate.deviceFingerprint === input.deviceFingerprint);
        if (controlOnly) {
          sendJson(response, 200, broadcastRuntime.nativeControl(identity, getMember(), nativeHandoffMatch[1]), securityHeaders(config));
          return;
        }
        const abort = new AbortController();
        const onClose = () => abort.abort();
        response.once("close", onClose);
        if (response.destroyed) abort.abort();
        try {
          const { deviceFingerprint: _, ...handoffInput } = input;
          const prepared = await handoffNativePackager({ runtime: broadcastRuntime, assignments: nativePackagerAssignments,
            identity, ownerPrincipal, programId: nativeHandoffMatch[1], input: handoffInput, getMember,
            send: (packagerId, message) => safeSend(nativePackagers.socketFor(packagerId), message), signal: abort.signal });
          sendJson(response, 201, { ...prepared, ownerSubjectRef: broadcastSubjectRef(identity) }, securityHeaders(config));
        } finally { response.off("close", onClose); }
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/machine/integration" && !url.search) {
        sendJson(response, 200, machineIntegrationStatus(machineAdmission.enabled, config.machineAllowedCapabilities),
          { ...securityHeaders(config), "cache-control": "no-store" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/machine/capabilities") {
        sendJson(response, 200, {
          schema: "ananta.meet-capabilities.v1",
          admissionEnabled: machineAdmission.enabled,
          publication: "mp4-v1", sessionLease: "ananta.meet-session-lease.v1",
          chatEvents: false, audioSubscription: false, screenPublication: false,
        }, { ...securityHeaders(config), "cache-control": "no-store" });
        return;
      }
      if (url.pathname === "/api/broadcasts/native-capacity-preview") {
        if (!broadcastRuntime || !config.nativePackagerSelfServiceEnabled || request.method !== "POST"
          || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" }); response.end(); return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new NativePackagerPolicyError("broadcast_authentication_required", 401);
        if (!nativeCapacityPreviewGuard?.allow({ action: "native-capacity-preview", actorRef: broadcastSubjectRef(identity) })) {
          throw new NativePackagerPolicyError("broadcast_temporarily_unavailable", 429);
        }
        const input = await readJsonBody(request);
        const member = registry.membersForPrincipal(principalFor(identity)).find(candidate =>
          candidate.roomId === input.roomId && candidate.deviceFingerprint === input.deviceFingerprint);
        sendJson(response, 200, previewNativeSourceCapacity(identity, member, input, nativePackagerAssignments, Date.now(),
          scope => broadcastRuntime?.allowsNewProgram(scope) === true),
          { ...securityHeaders(config), "cache-control": "no-store" });
        return;
      }
      if (broadcastNativeAssignmentMatch) {
        const sourceProgram = broadcastNativeAssignmentMatch[2] === "native-source-programs";
        if (!broadcastRuntime || !config.nativePackagerSelfServiceEnabled
          || request.method !== "POST" || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const ownerPrincipal = principalFor(identity);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set([
          "requestVersion", "trigger", "packagerId", sourceProgram ? "inputMode" : "sourceIds", "requestedRenditions",
          "allowHardwareAcceleration", "deviceFingerprint",
          ...(sourceProgram && [2, 3].includes(input.requestVersion) ? ["audioOutput"] : []),
          ...(sourceProgram && input.requestVersion === 3 ? ["videoOutput"] : []),
        ]));
        if (!/^[A-Za-z0-9_-]{43}$/.test(input.deviceFingerprint || "")) {
          throw new BroadcastRuntimeError("invalid_broadcast_device_fingerprint");
        }
        const activeMember = registry.membersForPrincipal(ownerPrincipal)
          .find((candidate) => candidate.deviceFingerprint === input.deviceFingerprint);
        const prepareProgram = sourceProgram ? broadcastRuntime.prepareNativeSourceProgram.bind(broadcastRuntime)
          : broadcastRuntime.prepareNativePublisher.bind(broadcastRuntime);
        const preparedProgram = prepareProgram(
          identity,
          activeMember,
          broadcastNativeAssignmentMatch[1],
          {
            requestVersion: input.requestVersion,
            trigger: input.trigger,
            packagerId: input.packagerId,
            ...(sourceProgram ? { inputMode: input.inputMode } : { sourceIds: input.sourceIds }),
            ...(sourceProgram && [2, 3].includes(input.requestVersion) ? { audioOutput: input.audioOutput } : {}),
            ...(sourceProgram && input.requestVersion === 3 ? { videoOutput: input.videoOutput } : {}),
            requestedRenditions: input.requestedRenditions,
            allowHardwareAcceleration: input.allowHardwareAcceleration,
          },
          (admissionRequest) => sourceProgram ? nativePackagerAssignments.admitSourceProgram(
            ownerPrincipal, input.packagerId, admissionRequest, activeMember?.id,
          ) : nativePackagerAssignments.admit(
            ownerPrincipal,
            input.packagerId,
            admissionRequest,
          ),
        );
        let assignment;
        try {
          const prepareAssignment = sourceProgram ? nativePackagerAssignments.prepareSourceProgram.bind(nativePackagerAssignments)
            : nativePackagerAssignments.prepare.bind(nativePackagerAssignments);
          assignment = prepareAssignment(
            ownerPrincipal,
            input.packagerId,
            preparedProgram.admission,
            preparedProgram.lease,
            activeMember.id,
          );
          if (!safeSend(nativePackagers.socketFor(input.packagerId), assignment.command)) {
            throw new NativePackagerAssignmentError("native_packager_offline", 503);
          }
        } catch (error) {
          nativePackagerAssignments.failPackager(input.packagerId, "ASSIGNMENT_DELIVERY_FAILED");
          broadcastRuntime.stopProgram(identity, broadcastNativeAssignmentMatch[1]);
          throw error;
        }
        sendJson(response, 201, {
          assignment: assignment.snapshot,
          program: preparedProgram.program,
          ownerSubjectRef: broadcastSubjectRef(identity),
        }, securityHeaders(config));
        return;
      }
      if (broadcastPlaybackChallengeMatch) {
        if (!broadcastRuntime || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["requestVersion"]));
        if (input.requestVersion !== 1) throw new BroadcastRuntimeError("invalid_broadcast_playback_challenge");
        const identity = await authenticateOptionalRequest(request, config, oidcVerifier);
        const challenge = await broadcastRuntime.createPlaybackChallenge(
          identity,
          broadcastPlaybackChallengeMatch[1],
          Date.now(),
          identity ? null : { tenantId: broadcastTenantRef(config.oidcIssuer) },
        );
        sendJson(response, 201, challenge, securityHeaders(config));
        return;
      }
      const broadcastPlaybackMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})\/playback$/,
      );
      if (broadcastPlaybackMatch) {
        if (!broadcastRuntime || request.method !== "POST" || url.search
          || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateOptionalRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        const bootstrap = await broadcastRuntime.authorizePlayback(identity, broadcastPlaybackMatch[1], input);
        sendJson(response, 201, bootstrap, securityHeaders(config));
        return;
      }
      const broadcastProgramMatch = url.pathname.match(
        /^\/api\/broadcasts\/(prg_[A-Za-z0-9_-]{16,64})$/,
      );
      if (broadcastProgramMatch && request.method === "PATCH") {
        if (!broadcastRuntime || url.search || !requestOriginAllowed(request, config)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const updated = broadcastRuntime.changeVisibility(
          identity,
          broadcastProgramMatch[1],
          await readJsonBody(request),
        );
        sendJson(response, 200, { program: updated }, securityHeaders(config));
        return;
      }
      if (broadcastProgramMatch && request.method === "DELETE") {
        if (!broadcastRuntime || url.search || !requestOriginAllowed(request, config)) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const activeAssignment = nativePackagerAssignments.activeForProgram(broadcastProgramMatch[1]);
        if (activeAssignment) {
          const stoppedAssignment = nativePackagerAssignments.stop(
            principalFor(identity), activeAssignment.packagerId, activeAssignment.assignmentId, "OWNER_STOP",
          );
          if (stoppedAssignment.command) {
            safeSend(nativePackagers.socketFor(activeAssignment.packagerId), stoppedAssignment.command);
          }
        }
        const stopped = broadcastRuntime.stopProgram(identity, broadcastProgramMatch[1]);
        sendJson(response, 200, { program: stopped }, securityHeaders(config));
        return;
      }
      if (url.pathname.startsWith("/api/broadcasts/")) {
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      if (url.pathname === "/api/broadcast/playback-sessions") {
        if (!broadcastHlsProxy) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (request.method !== "POST") {
          response.writeHead(405, { allow: "POST", "cache-control": "no-store" });
          response.end();
          return;
        }
        const origin = request.headers.origin || "";
        if (url.search || origin !== config.publicOrigin
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (broadcastAbuseGuard && !broadcastAbuseGuard.allow({
          action: "credential-attempt", actorRef: request.socket.remoteAddress || "unknown-address",
        })) {
          sendJson(response, 429, { error: "broadcast_temporarily_unavailable" }, {
            "retry-after": "60", ...securityHeaders(config),
          });
          return;
        }
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["resourceRef"]));
        const session = await broadcastHlsProxy.createSession({
          authorizationHeader: request.headers.authorization || "",
          resourceRef: input.resourceRef,
          origin,
        });
        sendJson(response, 201, {
          playbackSessionId: session.playbackSessionId,
          manifestUrl: session.manifestUrl,
          expiresAt: session.expiresAt,
        }, { "set-cookie": session.setCookie, ...securityHeaders(config) });
        return;
      }
      const playbackSessionMatch = url.pathname.match(/^\/api\/broadcast\/playback-sessions\/(pbs_[A-Za-z0-9_-]{24,64})$/);
      if (playbackSessionMatch) {
        if (!broadcastHlsProxy) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (request.method === "PUT") {
          const origin = request.headers.origin || "";
          if (url.search || origin !== config.publicOrigin
            || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
            response.writeHead(404, { "cache-control": "no-store" });
            response.end();
            return;
          }
          if (broadcastAbuseGuard && !broadcastAbuseGuard.allow({
            action: "credential-attempt", actorRef: request.socket.remoteAddress || "unknown-address",
          })) {
            sendJson(response, 429, { error: "broadcast_temporarily_unavailable" }, {
              "retry-after": "60", ...securityHeaders(config),
            });
            return;
          }
          const input = await readJsonBody(request);
          assertAllowedKeys(input, new Set(["resourceRef"]));
          const session = await broadcastHlsProxy.renewSession({
            authorizationHeader: request.headers.authorization || "",
            sessionId: playbackSessionMatch[1],
            resourceRef: input.resourceRef,
            cookieHeader: request.headers.cookie || "",
            origin,
          });
          sendJson(response, 200, {
            playbackSessionId: session.playbackSessionId,
            manifestUrl: session.manifestUrl,
            expiresAt: session.expiresAt,
          }, { "set-cookie": session.setCookie, ...securityHeaders(config) });
          return;
        }
        if (request.method !== "DELETE") {
          response.writeHead(405, { allow: "PUT, DELETE", "cache-control": "no-store" });
          response.end();
          return;
        }
        const expiredCookie = broadcastHlsProxy.closeSession({
          sessionId: playbackSessionMatch[1],
          cookieHeader: request.headers.cookie || "",
          origin: request.headers.origin || "",
        });
        response.writeHead(204, { "cache-control": "no-store", "set-cookie": expiredCookie, ...securityHeaders(config) });
        response.end();
        return;
      }
      const broadcastMediaMatch = url.pathname.match(
        /^\/broadcast\/play\/(res_[A-Za-z0-9_-]{16,64})\/((?:[^/]{1,128}\/)?[^/]{1,128})$/,
      );
      if (broadcastMediaMatch) {
        if (!broadcastHlsProxy) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        const mediaInput = {
          cookieHeader: request.headers.cookie || "",
          method: request.method || "",
          resourceRef: broadcastMediaMatch[1],
          file: broadcastMediaMatch[2],
          query: url.search,
          origin: request.headers.origin || "",
          range: request.headers.range || "",
        };
        const sessionRateKey = services.broadcastPlaybackSessions?.rateLimitKey?.(mediaInput);
        const knownSession = typeof sessionRateKey === "string" && /^pbs_[A-Za-z0-9_-]{24,64}$/.test(sessionRateKey);
        if (broadcastAbuseGuard && !broadcastAbuseGuard.allow({
          action: knownSession ? "playback-media" : "playback-probe",
          actorRef: knownSession ? sessionRateKey : request.socket.remoteAddress || "unknown-address",
        })) {
          sendJson(response, 429, { error: "broadcast_temporarily_unavailable" }, {
            "retry-after": "60", ...securityHeaders(config),
          });
          return;
        }
        // Rate classification is never authorization: the proxy still verifies
        // the current grant, resource, expiry and policy before contacting origin.
        const result = await broadcastHlsProxy.fetchMedia(mediaInput);
        response.writeHead(result.status, { ...securityHeaders(config), ...result.headers });
        if (!result.body || request.method === "HEAD") response.end();
        else await pipeline(Readable.fromWeb(result.body), response);
        return;
      }
      if (url.pathname === "/internal/broadcast/mediamtx-auth") {
        if (!config.broadcastGatewayAuthEnabled || !mediaMtxExternalAuthService) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (request.method !== "POST") {
          response.writeHead(405, { allow: "POST", "cache-control": "no-store" });
          response.end();
          return;
        }
        const remoteAddress = request.socket.remoteAddress || "";
        if (request.headers.origin || url.search
          || !config.broadcastGatewayAuthAddresses.includes(remoteAddress)
          || request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (broadcastAbuseGuard && !broadcastAbuseGuard.allow({
          action: "credential-attempt", actorRef: request.socket.remoteAddress || "unknown-address",
        })) {
          response.writeHead(429, { "cache-control": "no-store", "retry-after": "60" });
          response.end();
          return;
        }
        const input = await readJsonBody(request);
        await mediaMtxExternalAuthService.authorize(input);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }
      const artifactMatch = url.pathname.match(/^\/downloads\/media-edge-agent\/([a-z0-9-]+)$/);
      if (artifactMatch && request.method === "GET") {
        if (!config.mediaAgentSelfServiceEnabled || !mediaAgentInstallerService) {
          throw new MediaAgentInstallerError("media_agent_artifact_unavailable", 404);
        }
        const artifact = mediaAgentInstallerService.artifact(artifactMatch[1]);
        const file = await fs.open(artifact.filename, "r");
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== artifact.size) {
          await file.close();
          throw new MediaAgentInstallerError("media_agent_artifact_unavailable", 503);
        }
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": artifact.size,
          "content-disposition": `attachment; filename="${artifact.artifact}"`,
          "cache-control": "public, max-age=300, immutable",
          "x-content-sha256": artifact.sha256,
          ...securityHeaders(config),
        });
        const stream = file.createReadStream();
        stream.on("error", () => response.destroy());
        stream.pipe(response);
        return;
      }
      if (url.pathname === "/api/media-agents" && request.method === "GET") {
        if ((!config.mediaAgentSelfServiceEnabled || !mediaAgentEnrollmentStore) && !mediaAgents.configured) {
          throw new MediaAgentEnrollmentError("media_agent_self_service_disabled", 404);
        }
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new AuthenticationError("authentication_required");
        const principal = principalFor(identity);
        const agents = mediaAgentEnrollmentStore ? mediaAgentEnrollmentStore.list(principal) : [];
        const selfServiceIds = new Set(agents.map(({ id }) => id));
        sendJson(response, 200, {
          agents: agents.map((agent) => ({
            ...agent,
            online: !agent.revokedAt && Boolean(mediaAgents.socketForAgent(agent.id)),
          })),
          operatorAgents: mediaAgents.configuredForPrincipal(principal)
            .filter(({ id }) => !selfServiceIds.has(id)),
        }, securityHeaders(config));
        return;
      }
      if (url.pathname === "/api/media-agents/enrollments" && request.method === "POST") {
        if (!config.mediaAgentSelfServiceEnabled || !mediaAgentEnrollmentStore || !mediaAgentInstallerService) {
          throw new MediaAgentEnrollmentError("media_agent_self_service_disabled", 404);
        }
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new AuthenticationError("authentication_required");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, MEDIA_AGENT_ENROLLMENT_FIELDS);
        const target = mediaAgentInstallerService.target(input.target);
        const enrollment = mediaAgentEnrollmentStore.createEnrollment({
          principal: principalFor(identity),
          label: input.label,
          platform: target.platform,
        });
        const installer = mediaAgentInstallerService.installer({
          enrollment,
          targetId: target.id,
          publicOrigin: config.publicOrigin,
        });
        sendJson(response, 201, {
          agentId: enrollment.agentId,
          expiresAt: enrollment.expiresAt,
          target: installer.target,
          filename: installer.filename,
          artifactSha256: installer.artifactSha256,
          artifactBytes: installer.artifactBytes,
          installer: installer.content,
        }, securityHeaders(config));
        return;
      }
      const mediaAgentMatch = url.pathname.match(/^\/api\/media-agents\/(edge-[a-f0-9]{16})$/);
      if (mediaAgentMatch && request.method === "DELETE") {
        if (!config.mediaAgentSelfServiceEnabled || !mediaAgentEnrollmentStore) {
          throw new MediaAgentEnrollmentError("media_agent_self_service_disabled", 404);
        }
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new AuthenticationError("authentication_required");
        const revoked = mediaAgentEnrollmentStore.revoke(principalFor(identity), mediaAgentMatch[1]);
        const removed = mediaAgents.revoke(revoked.agentId);
        removed.socket?.close(1008, "agent_registration_revoked");
        mediaAgentEvents.onRevoked(removed);
        sendJson(response, 200, revoked, securityHeaders(config));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/rooms") {
        const identity = await authenticateOptionalRequest(request, config, oidcVerifier);
        directory.prune(Date.now(), (roomId) => registry.members(roomId).length > 0);
        sendJson(response, 200, directory.list({
          principal: principalFor(identity),
          participantCount: (roomId) => registry.members(roomId).length,
        }), securityHeaders(config));
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/rooms") {
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        const input = await readJsonBody(request);
        assertAllowedKeys(input, ROOM_REQUEST_FIELDS);
        const mode = normalizeMode(input.mode);
        if (input.persistent !== undefined && typeof input.persistent !== "boolean") {
          throw new ProtocolError("invalid_persistent_workspace");
        }
        const persistent = input.persistent === true;
        if (persistent && mode !== "pair") throw new ProtocolError("persistent_workspace_requires_pair");
        if (persistent && (!config.pairWorkspaceEnabled || !workspaceStore)) {
          throw new PairWorkspaceError("workspace_disabled", 404);
        }
        if (persistent && !identity) throw new PairWorkspaceError("authentication_required", 401);
        const roomId = `${mode}-${crypto.randomBytes(9).toString("hex")}`;
        const origin = requestOrigin(request, config);
        let roomMetadata = null;
        if (mode === "room") {
          const title = normalizeRoomTitle(input.title, `Raum ${roomId.slice(-6)}`);
          const visibility = normalizeRoomVisibility(input.visibility);
          if (visibility === "public" && !identity) {
            throw new AuthenticationError("authentication_required");
          }
          if (identity) {
            roomMetadata = directory.create({
              roomId,
              title,
              visibility,
              ownerPrincipal: principalFor(identity),
            });
          } else {
            roomMetadata = { title, visibility, owned: false };
          }
        } else if (input.visibility !== undefined) {
          throw new ProtocolError("room_visibility_requires_room");
        }
        const workspace = persistent ? workspaceStore.create({
          roomId,
          title: input.title,
          ownerPrincipal: principalFor(identity),
        }) : null;
        sendJson(response, 201, {
          roomId,
          mode,
          persistent,
          ...(roomMetadata ? {
            title: roomMetadata.title,
            visibility: roomMetadata.visibility,
            owned: roomMetadata.owned,
          } : {}),
          ...(workspace ? { workspaceId: workspace.workspaceId, role: workspace.role } : {}),
          inviteUrl: `${origin}/?room=${encodeURIComponent(roomId)}&mode=${mode}`
            + (workspace ? `&workspaceInvite=${encodeURIComponent(workspace.inviteToken)}` : ""),
        }, securityHeaders(config));
        return;
      }
      const roomMatch = url.pathname.match(/^\/api\/rooms\/(room-[a-f0-9]{18})$/);
      if (roomMatch && request.method === "PATCH") {
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new AuthenticationError("authentication_required");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, ROOM_UPDATE_FIELDS);
        directory.update(roomMatch[1], principalFor(identity), input);
        if(input.visibility==="public")services.secondBrainRelay?.revokeRoom(roomMatch[1]);
        if (input.visibility === "private") for (const candidate of registry.members(roomMatch[1])) {
          try {
            directory.authorizeJoin(roomMatch[1], candidate.authenticated ? candidate.principal : "", { mode: candidate.mode, machine: candidate.machine });
          } catch {
            safeSend(candidate.socket, { type: "error", code: "room_invitation_required" });
            candidate.socket.close(1008, "room_invitation_required");
            const timer = setTimeout(() => candidate.socket.terminate(), 500); timer.unref?.();
          }
        }
        const room = directory.list({
          principal: principalFor(identity),
          participantCount: (roomId) => registry.members(roomId).length,
        }).ownRooms.find((entry) => entry.roomId === roomMatch[1]);
        sendJson(response, 200, { room }, securityHeaders(config));
        return;
      }
      const roomAccessMatch = url.pathname.match(/^\/api\/rooms\/(room-[a-f0-9]{18})\/(members|invite|claim)$/);
      if (roomAccessMatch && ["GET", "POST"].includes(request.method)) {
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new AuthenticationError("authentication_required");
        const principal = principalFor(identity);
        const [, roomId, resource] = roomAccessMatch;
        const peers = registry.members(roomId);
        if (resource === "members" && request.method === "GET") {
          sendJson(response, 200, { members: directory.membersForOwner(roomId, principal, peers), invites: directory.pendingInvites(roomId, principal) }, securityHeaders(config));
          return;
        }
        if (request.method !== "POST") throw new RoomDirectoryError("method_not_allowed", 405);
        const input = await readJsonBody(request, 1024);
        if (resource === "invite") {
          assertAllowedKeys(input, new Set(["revokeId"]));
          if (input.revokeId !== undefined) {
            directory.revokeInvite(roomId, principal, input.revokeId);
            sendJson(response, 200, { revoked: true }, securityHeaders(config));
            return;
          }
          const { token, expiresAt, inviteId } = directory.invite(roomId, principal);
          // Fragment is not transmitted in the browser's HTTP URL or referrer.
          const inviteUrl = requestOrigin(request, config) + "/?room=" + encodeURIComponent(roomId)
            + "&mode=room#roomInvite=" + encodeURIComponent(token);
          sendJson(response, 201, { inviteUrl, expiresAt, inviteId }, securityHeaders(config));
          return;
        }
        if (resource === "claim") {
          assertAllowedKeys(input, new Set(["token"]));
          directory.claim(roomId, principal, normalizeDisplayName(identity.displayName), input.token);
          sendJson(response, 200, { claimed: true }, securityHeaders(config));
          return;
        }
        assertAllowedKeys(input, new Set(["memberId", "action"]));
        if (typeof input.memberId !== "string" || !/^[a-f0-9]{64}$/.test(input.memberId)) throw new ProtocolError("invalid_room_member");
        const target = directory.moderate(roomId, principal, input.memberId, input.action, peers);
        if (input.action !== "unban") for (const candidate of peers) {
          if (candidate.principal !== target) continue;
          safeSend(candidate.socket, { type: "error", code: input.action === "ban" ? "room_banned" : "removed_by_owner" });
          candidate.socket.close(1008, input.action === "ban" ? "room_banned" : "removed_by_owner");
          const terminate = setTimeout(() => candidate.socket.terminate(), 500); terminate.unref?.();
        }
        sendJson(response, 200, { members: directory.membersForOwner(roomId, principal, registry.members(roomId)), invites: directory.pendingInvites(roomId, principal) }, securityHeaders(config));
        return;
      }
      if (request.method === "POST" && ["/api/machine/sessions/authorization", "/api/machine/sessions/observation",
        "/api/machine/sessions/retire"].includes(url.pathname)) {
        if (!requestOriginAllowed(request, config) || url.search) throw new ProtocolError("origin_denied");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["roomId", "sessionId", "nonce"]));
        if (typeof input.sessionId !== "string" || !/^ms_[A-Za-z0-9_-]{32}$/.test(input.sessionId)
          || typeof input.nonce !== "string" || !/^[a-f0-9]{32}$/.test(input.nonce)) throw new ProtocolError("machine_authorization_request_invalid");
        const roomId = normalizeRoomId(input.roomId);
        const identity = await machineAdmission.verify(request.headers.authorization, { roomId, mode: "room", displayName: "Ananta (KI)" });
        const operation = url.pathname.split("/").at(-1);
        const state = machineSessions[operation](input.sessionId, identity, input.nonce);
        sendJson(response, 200, state, { ...securityHeaders(config), "cache-control": "no-store" });
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/machine/sessions/renew") {
        if (!requestOriginAllowed(request, config) || url.search) throw new ProtocolError("origin_denied");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, new Set(["roomId", "sessionId", "expectedGeneration", "deviceProof"]));
        const roomId = normalizeRoomId(input.roomId);
        const context = { roomId, mode: "room", displayName: "Ananta (KI)",
          machineSessionId: input.sessionId, expectedGeneration: input.expectedGeneration };
        if (typeof input.sessionId !== "string" || !/^ms_[A-Za-z0-9_-]{32}$/.test(input.sessionId)
          || !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 1) {
          throw new ProtocolError("invalid_machine_renewal_context");
        }
        const identity = await machineAdmission.verify(request.headers.authorization, context);
        const device = deviceProofVerifier.verify(input.deviceProof, context);
        const lease = machineSessions.renew(input.sessionId, input.expectedGeneration, identity, device.fingerprint);
        sendJson(response, 200, lease, { ...securityHeaders(config), "cache-control": "no-store" });
        return;
      }
      if (request.method === "POST" && ["/api/sessions", "/api/machine/sessions"].includes(url.pathname)) {
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, SESSION_REQUEST_FIELDS);
        if (input.machineReceiveVersion !== undefined && input.machineReceiveVersion !== 1) throw new ProtocolError("machine_client_upgrade_required");
        if (url.pathname === "/api/machine/sessions" && (input.machineReceiveVersion !== 1 || config.mediaE2eeMode !== "required")) {
          throw new ProtocolError("machine_client_upgrade_required");
        }
        const roomId = normalizeRoomId(input.roomId);
        const mode = normalizeMode(input.mode);
        const requestedName = normalizeDisplayName(input.displayName);
        const humanIdentity = url.pathname === "/api/sessions"
          ? await authenticateRequest(request, config, oidcVerifier) : null;
        const device = deviceProofVerifier.verify(input.deviceProof, {
          roomId,
          mode,
          displayName: requestedName,
        });
        const identity = url.pathname === "/api/machine/sessions"
          ? await machineAdmission.verify(request.headers.authorization, { roomId, mode, displayName: requestedName })
          : humanIdentity;
        const principal = identity
          ? `${identity.issuer}|${identity.subject}`
          : `anonymous:${device.fingerprint}`;
        if (registry.reservedBreakout(roomId)) {
          if (url.pathname === "/api/machine/sessions" || mode === "pair") {
            throw new ProtocolError("breakout_assignment_required");
          }
          if (!registry.hasLiveBreakoutGrant({
            roomId, principal, deviceFingerprint: device.fingerprint,
          })) throw new ProtocolError("breakout_assignment_required");
        }
        if (config.roomDirectoryDb && config.authMode === "required" && url.pathname === "/api/sessions"
          && /^room-[a-f0-9]{18}$/.test(roomId) && !directory.registered(roomId) && !registry.reservedBreakout(roomId)) {
          throw new RoomDirectoryError("room_invitation_required", 403);
        }
        directory.authorizeJoin(roomId, identity ? principal : "", { mode, machine: url.pathname === "/api/machine/sessions" });
        const authorizedName = identity ? normalizeDisplayName(identity.displayName) : requestedName;
        const workspace = workspaceStore?.admit(
          roomId,
          identity ? principal : "",
          String(input.workspaceInvite || ""),
        ) || null;
        if (workspace && mode !== "pair") throw new PairWorkspaceError("workspace_pair_mode_required", 409);
        const machineLease = identity?.machineExpiresAt ? machineSessions.issue(identity, device.fingerprint) : null;
        const reservedBreakout = registry.reservedBreakout(roomId);
        const turnPrincipal = reservedBreakout
          ? `${principal}:breakout:${roomId}`
          : principal;
        const turnNotAfter = reservedBreakout ? reservedBreakout.expiresAt : 0;
        const ice = issueIcePolicy(config, turnPrincipal, { ttlMs: iceCredentialTtlMs(config, turnNotAfter) });
        const origin = requestOrigin(request, config);
        const iceRefreshToken = ice.credentialsExpireAt !== null
          ? iceRefreshGrants.issue({ turnPrincipal, turnNotAfter, origin })
          : "";
        const issued = ticketStore.issue({
          roomId,
          mode,
          name: authorizedName,
          principal,
          authenticated: Boolean(identity),
          ...(reservedBreakout ? {
            breakoutSetId: reservedBreakout.setId,
            breakoutChildRoomId: roomId,
          } : {}),
          ...(identity ? { sourceIdentity: Object.freeze({ issuer: identity.issuer, subject: identity.subject }) } : {}),
          deviceFingerprint: device.fingerprint,
          machineReceiveVersion: input.machineReceiveVersion === 1 ? 1 : 0,
          origin,
          workspaceId: workspace?.workspaceId || "",
          workspaceRole: workspace?.role || "",
          ...(machineLease ? { machineExpiresAt: identity.machineExpiresAt, machineSessionId: machineLease.sessionId,
            machineCapabilities: identity.machineCapabilities } : {}),
          ...(iceRefreshToken ? { iceRefreshToken } : {}),
        });
        observeIssuedTurn(meetObservability, ice.issued);
        sendJson(response, 201, {
          ticket: issued.ticket,
          expiresAt: issued.expiresAt,
          signalingPath: `/signal?ticket=${encodeURIComponent(issued.ticket)}`,
          ...(identity?.machineExpiresAt ? {
            machineExpiresAt: identity.machineExpiresAt, controllerOrigin: identity.controllerOrigin,
            machineLease,
            ...(identity.machineBinding.protocolVersion === "v2" ? { machineContext: {
              schema: "ananta.meet-machine-context.v1",
              tenantId: identity.machineBinding.tenantId, projectId: identity.machineBinding.projectId,
              taskId: identity.machineBinding.taskId, runtimeId: identity.machineBinding.runtimeId,
              hubSessionId: identity.machineBinding.hubSessionId,
            } } : {}),
          } : {}),
          identity: identity ? { authenticated: true, displayName: identity.displayName } : { authenticated: false },
          workspace,
          icePolicy: ice.icePolicy,
          iceServers: ice.iceServers,
          ...(iceRefreshToken ? {
            iceRefresh: { path: ICE_REFRESH_PATH, token: iceRefreshToken, expiresAt: ice.credentialsExpireAt },
          } : {}),
        }, securityHeaders(config));
        return;
      }
      if (url.pathname === ICE_REFRESH_PATH) {
        if (request.method !== "POST") {
          response.writeHead(405, { allow: "POST", "cache-control": "no-store" });
          response.end();
          return;
        }
        if (!requestOriginAllowed(request, config) || url.search) throw new ProtocolError("origin_denied");
        const input = await readJsonBody(request);
        assertAllowedKeys(input, ICE_REFRESH_REQUEST_FIELDS);
        const grant = iceRefreshGrants.redeem(input.refreshToken, { origin: request.headers.origin || "" });
        const ice = issueIcePolicy(config, grant.turnPrincipal, { ttlMs: iceCredentialTtlMs(config, grant.turnNotAfter) });
        observeIssuedTurn(meetObservability, ice.issued);
        sendJson(response, 200, { icePolicy: ice.icePolicy, expiresAt: ice.credentialsExpireAt },
          { ...securityHeaders(config), "cache-control": "no-store", pragma: "no-cache" });
        return;
      }
      if (url.pathname === "/api/workspaces" && request.method === "GET") {
        if (!config.pairWorkspaceEnabled || !workspaceStore) throw new PairWorkspaceError("workspace_disabled", 404);
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new PairWorkspaceError("authentication_required", 401);
        sendJson(response, 200, {
          workspaces: workspaceStore.list(`${identity.issuer}|${identity.subject}`),
        }, securityHeaders(config));
        return;
      }
      const workspaceMatch = url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})(?:\/(events|cursor|presence|roles))?$/);
      if (workspaceMatch) {
        if (!config.pairWorkspaceEnabled || !workspaceStore) throw new PairWorkspaceError("workspace_disabled", 404);
        if (!requestOriginAllowed(request, config)) throw new ProtocolError("origin_denied");
        const identity = await authenticateRequest(request, config, oidcVerifier);
        if (!identity) throw new PairWorkspaceError("authentication_required", 401);
        const principal = `${identity.issuer}|${identity.subject}`;
        const [, workspaceId, resource] = workspaceMatch;
        if (!resource && request.method === "GET") {
          sendJson(response, 200, workspaceStore.get(workspaceId, principal), securityHeaders(config));
          return;
        }
        if (resource === "events" && request.method === "GET") {
          const after = Number(url.searchParams.get("after") || 0);
          const limit = Number(url.searchParams.get("limit") || 100);
          sendJson(response, 200, { events: workspaceStore.timeline(workspaceId, principal, { after, limit }) }, securityHeaders(config));
          return;
        }
        if (resource === "events" && request.method === "POST") {
          const input = await readJsonBody(request);
          assertAllowedKeys(input, EVENT_REQUEST_FIELDS);
          sendJson(response, 201, workspaceStore.appendEvent(workspaceId, principal, input), securityHeaders(config));
          return;
        }
        if (resource === "cursor" && request.method === "PUT") {
          const input = await readJsonBody(request);
          assertAllowedKeys(input, CURSOR_REQUEST_FIELDS);
          sendJson(response, 200, workspaceStore.setCursor(workspaceId, principal, input.sequence), securityHeaders(config));
          return;
        }
        if (resource === "presence" && request.method === "PUT") {
          const input = await readJsonBody(request);
          assertAllowedKeys(input, PRESENCE_REQUEST_FIELDS);
          sendJson(response, 200, workspaceStore.setPresence(workspaceId, principal, input), securityHeaders(config));
          return;
        }
        if (resource === "roles" && request.method === "POST") {
          const input = await readJsonBody(request);
          assertAllowedKeys(input, ROLE_REQUEST_FIELDS);
          sendJson(response, 200, workspaceStore.setRole(
            workspaceId, principal, input.principal, input.role, input.expectedRevision,
          ), securityHeaders(config));
          return;
        }
        sendJson(response, 405, { error: "method_not_allowed" }, securityHeaders(config));
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        sendJson(response, 405, { error: "method_not_allowed" }, {
          allow: "GET, HEAD, POST, PATCH",
          ...securityHeaders(config),
        });
        return;
      }
      if(url.pathname==="/second-brain"||url.pathname.startsWith("/second-brain/")){
        if(!services.secondBrainRelay)throw new SecondBrainRelayError("second_brain_relay_unavailable",404);
        const scannerPath=url.pathname.slice("/second-brain".length)||"/";
        if(scannerPath!=="/"&&!/^\/(?:[a-zA-Z0-9._-]+|ocr\/[a-zA-Z0-9._-]+)$/.test(scannerPath))throw new SecondBrainRelayError("not_found",404);
        // Only packaged static assets, no static vault, generic fallback or arbitrary path.
        if(!new Set(["/","/index.html","/relay-client.js","/app.js","/ocr.js","/camera.js","/geometry.js","/style.css","/release.json","/sw.js","/manifest.webmanifest","/icon192.png","/icon512.png","/ocr/tesseract.min.js","/ocr/worker.min.js","/ocr/tesseract-core-lstm.wasm.js","/ocr/tesseract-core-simd-lstm.wasm.js","/ocr/deu.traineddata.gz","/ocr/eng.traineddata.gz","/ocr/LICENSE-deu.txt","/ocr/LICENSE-eng.txt","/ocr/LICENSE-tesseract-core.txt","/ocr/LICENSE-tesseract-js.md","/ocr/SHA256SUMS"]).has(scannerPath))throw new SecondBrainRelayError("not_found",404);
        await serveStatic(request,response,scannerPath,config,path.join(publicDir,"second-brain"),{secondBrainScanner:true});return;
      }
      if (url.pathname === "/drawio" || url.pathname.startsWith("/drawio/")) {
        const drawioPath = url.pathname.slice("/drawio".length) || "/";
        await serveStatic(request, response, drawioPath, config, drawioDir, { drawio: true });
        return;
      }
      await serveStatic(request, response, url.pathname, config, publicDir);
    } catch (error) {
      const status = errorStatus(error);
      if (status === 500) console.error("HTTP request failed", error);
      if (!response.headersSent) sendJson(response, status, {
        error: status === 500 ? "internal_error" : error.code,
      }, securityHeaders(config));
      else response.destroy();
    }
  };
}

function rejectUpgrade(socket, statusCode, message) {
  const body = JSON.stringify({ error: message });
  const statusText = new Map([[400, "Bad Request"], [401, "Unauthorized"], [403, "Forbidden"]]).get(statusCode) || "Error";
  socket.end(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
    "Content-Type: application/json\r\n" +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    "Connection: close\r\n\r\n" +
    body,
  );
}

function configureSignaling(
  server,
  config,
  registry,
  ticketStore,
  directory,
  mediaAgents,
  mediaAgentEvents,
  broadcastRuntime,
  nativePackagers,
  nativePackagerAssignments,
  machineSessions,
  broadcastSourceRequests,
  nativeSourceScenes,
  nativeSourceAudios,
  meetObservability,
  iceRefreshGrants,
) {
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 96 * 1024 });
  const mediaAgentWebSocketServer = new WebSocketServer({ noServer: true, maxPayload: 96 * 1024 });
  const nativePackagerWebSocketServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const roomEpochs = new Map();
  const trustedBroadcastSources = broadcastSourceRequests && broadcastRuntime ? new TrustedBroadcastSourceGrants({
    members: roomId => registry.members(roomId), publication: (...args) => registry.publication(...args),
    membershipEpoch: roomId => roomEpochs.get(roomId)?.membership || 0,
    invitation: (...args) => broadcastSourceRequests.resolveForPublisher(...args),
    writer: (...args) => broadcastRuntime.nativeSourceWriterContext(...args),
    packager: (...args) => nativePackagers.sourceContext(...args),
    observe: (...args) => broadcastRuntime.observeProgramAction(...args),
  }) : null;
  const trustedBroadcastSourceControl = trustedBroadcastSources ? new TrustedBroadcastSourceControl({
    grants: trustedBroadcastSources, assignments: nativePackagerAssignments, control: nativePackagers,
    members: roomId => registry.members(roomId),
    sendSignal: (socket, message) => socket?.bufferedAmount <= 64 * 1024
      && Buffer.byteLength(JSON.stringify(message)) <= 32 * 1024 && safeSend(socket, message, 32 * 1024),
    send: (socket, message) => socket?.bufferedAmount <= 64 * 1024 && safeSend(socket, message, 8192),
    sendPublisher: (socket, message) => socket?.bufferedAmount <= 64 * 1024 && safeSend(socket, message, 8192),
  }) : null;
  const trustedBroadcastSourceActions = trustedBroadcastSourceControl ? new TrustedBroadcastSourceActions({
    grants: trustedBroadcastSources, broker: trustedBroadcastSourceControl, requests: broadcastSourceRequests,
    assignments: nativePackagerAssignments, packagers: nativePackagers, members: roomId => registry.members(roomId),
    membershipEpoch: roomId => roomEpochs.get(roomId)?.membership || 0,
  }) : null;
  const pruneTrustedSources = () => {
    try { trustedBroadcastSources?.prune(); trustedBroadcastSourceControl?.tick(); }
    catch { trustedBroadcastSources?.destroy(); trustedBroadcastSourceControl?.destroy(); } // Authority loss never blocks membership teardown.
  };
  const machineReceivePolicy = new MachineReceivePolicy({ members: roomId => registry.members(roomId),
    changed: (roomId, state) => {
      const members = registry.members(roomId);
      const changed = mediaAgents.revokeSubscriptions(roomId, plan => {
        const receiver = members.find(member => member.id === plan.subscriberPeerId);
        return machineReceivePolicy.mediaAllowed(receiver, plan.publisherPeerId, plan.publicationId);
      });
      if (changed) syncAgents();
      for (const member of members) safeSend(member.socket, state);
    } });
  const mediaAgentTracks = new Map();
  const mediaAgentTrackRouteEpochs = new Map();
  const relayHealth = new RelayHealthTracker({
    windowMs: config.peerRelayHealthWindowMs,
    cooldownMs: config.peerRelayHealthCooldownMs,
  });

  const iceServersForAgent = (agentId) => createMediaAgentIceServers(config, agentId);

  let agentSyncTimer = null;
  const sendAgentSync = () => {
    for (const agentId of mediaAgents.connectedAgentIds()) {
      safeSend(mediaAgents.socketForAgent(agentId), {
        version: 1,
        type: "agent-sync",
        leases: mediaAgents.roomLeases(
          agentId,
          (roomId) => registry.members(roomId),
          iceServersForAgent,
        ),
      }, MAX_MEDIA_AGENT_SYNC_BYTES);
    }
  };
  const syncAgents = () => {
    if (agentSyncTimer) clearTimeout(agentSyncTimer);
    agentSyncTimer = null;
    sendAgentSync();
  };
  const scheduleAgentSync = () => {
    if (agentSyncTimer) return;
    agentSyncTimer = setTimeout(() => {
      agentSyncTimer = null;
      sendAgentSync();
    }, 50);
    agentSyncTimer.unref?.();
  };

  const sendMediaAgentAvailability = (member) => safeSend(member.socket, {
    version: 1,
    type: "media-agent-availability",
    agents: mediaAgents.configuredForPrincipal(member.principal),
  });

  const broadcastPrincipalMediaAgentAvailability = (principal) => {
    for (const roomId of roomEpochs.keys()) {
      for (const member of registry.members(roomId)) {
        if (member.principal === principal) sendMediaAgentAvailability(member);
      }
    }
  };

  const broadcastMediaAgentState = (roomId) => {
    const members = registry.members(roomId);
    if (members.length === 0) {
      for (const key of mediaAgentTracks.keys()) {
        if (key.startsWith(`${roomId}\0`)) mediaAgentTracks.delete(key);
      }
      mediaAgentTrackRouteEpochs.delete(roomId);
      mediaAgents.removeRoom(roomId);
      syncAgents();
      return;
    }
    const membershipEpoch = roomEpochs.get(roomId)?.membership || 1;
    const state = mediaAgents.reconcile(roomId, members, membershipEpoch);
    if (mediaAgentTrackRouteEpochs.get(roomId) !== state.routeEpoch) {
      for (const key of mediaAgentTracks.keys()) {
        if (key.startsWith(`${roomId}\0`)) mediaAgentTracks.delete(key);
      }
      mediaAgentTrackRouteEpochs.set(roomId, state.routeEpoch);
    }
    for (const member of members) safeSend(member.socket, state);
    const takeover = mediaAgents.takeoverRequest(roomId);
    if (takeover) {
      const recipient = members.find((member) => member.id === takeover.peerId);
      if (recipient) safeSend(recipient.socket, { ...takeover, peerId: undefined });
    }
    syncAgents();
  };

  mediaAgentEvents.onRevoked = ({ affectedRoomIds, ownerPrincipal }) => {
    broadcastPrincipalMediaAgentAvailability(ownerPrincipal);
    for (const roomId of affectedRoomIds) broadcastMediaAgentState(roomId);
    syncAgents();
  };

  const pendingRemoveTimers = new Map();
  const clearRemoveTimer = (roomId) => {
    const timer = pendingRemoveTimers.get(roomId);
    if (timer) clearTimeout(timer);
    pendingRemoveTimers.delete(roomId);
  };
  const executeDueRemove = (roomId) => {
    pendingRemoveTimers.delete(roomId);
    const targetId = registry.dueRemove(roomId);
    if (!targetId) return;
    const target = registry.members(roomId).find((member) => member.id === targetId);
    if (target?.socket) {
      safeSend(target.socket, { type: "error", code: "removed_by_owner" });
      target.socket.close(1008, "removed_by_owner");
    }
  };

  const broadcastModeration = (roomId) => {
    const members = registry.members(roomId);
    const membershipEpoch = roomEpochs.get(roomId)?.membership || 0;
    if (members.length === 0) return;
    for (const member of members) {
      const snapshot = registry.moderationSnapshot(roomId, membershipEpoch, {
        audit: registry.peerRole(member) === "owner",
      });
      if (snapshot) safeSend(member.socket, snapshot);
    }
  };

  const broadcastTopology = (roomId, membershipChanged = false, renewOnly = false) => {
    const members = registry.members(roomId);
    if (members.length === 0) {
      roomEpochs.delete(roomId);
      pruneTrustedSources();
      relayHealth.removeRoom(roomId);
      broadcastMediaAgentState(roomId);
      return;
    }
    const epochs = roomEpochs.get(roomId) || { membership: 0, route: 0, topology: 0 };
    if (membershipChanged) epochs.membership += 1;
    // A lease renewal resends the same topology with a fresh lease expiry; it is
    // not a route change. Bumping route/topology epochs here invalidated the
    // clients' E2EE overlay (overlay_lifecycle_changed) every renewal period.
    if (!renewOnly) {
      epochs.route += 1;
      epochs.topology += 1;
    }
    roomEpochs.set(roomId, epochs);
    if (membershipChanged) pruneTrustedSources();
    const topology = buildRoomTopology(members, epochs, {
      enabled: config.peerMediaRelayEnabled && config.mediaE2eeMode === "disabled",
      minimumParticipants: config.peerMediaRelayMinParticipants,
      maxChildren: config.peerMediaRelayMaxChildren,
      maxHops: config.peerMediaRelayMaxHops,
      leaseMs: config.peerRouteLeaseMs,
      blockedRelayIds: relayHealth.blockedRelayIds(roomId),
    });
    for (const member of members) safeSend(member.socket, topology);
    broadcastModeration(roomId);
    broadcastMediaAgentState(roomId);
  };

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/media-agent") {
      if (!mediaAgents.configured && !mediaAgents.enrollmentEnabled) {
        rejectUpgrade(socket, 403, "media_agents_disabled");
        return;
      }
      if (request.headers.origin || url.search || url.hash) {
        rejectUpgrade(socket, 403, "agent_origin_denied");
        return;
      }
      mediaAgentWebSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
        mediaAgentWebSocketServer.emit("connection", webSocket, request);
      });
      return;
    }
    if (url.pathname === "/native-packager") {
      if (!nativePackagers.configured && !nativePackagers.enrollmentEnabled) {
        rejectUpgrade(socket, 403, "native_packagers_disabled");
        return;
      }
      if (request.headers.origin || url.search || url.hash) {
        rejectUpgrade(socket, 403, "native_packager_origin_denied");
        return;
      }
      nativePackagerWebSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
        nativePackagerWebSocketServer.emit("connection", webSocket, request);
      });
      return;
    }
    if (url.pathname !== "/signal") {
      rejectUpgrade(socket, 400, "invalid_endpoint");
      return;
    }
    if (!requestOriginAllowed(request, config)) {
      rejectUpgrade(socket, 403, "origin_denied");
      return;
    }
    let identity;
    try {
      identity = ticketStore.consume(url.searchParams.get("ticket") || "", {
        origin: request.headers.origin || "",
      });
      if (identity.machineExpiresAt && !machineSessions.live(identity.machineSessionId)) {
        throw new SessionTicketError("machine_session_expired");
      }
    } catch (error) {
      meetObservability?.join("denied");
      rejectUpgrade(socket, error instanceof SessionTicketError ? 401 : 400, error.code || "invalid_join");
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit("connection", webSocket, request, identity);
    });
  });

  webSocketServer.on("connection", (socket, _request, identity) => {
    socket.once("close", () => {
      if (identity.machineSessionId) machineSessions.close(identity.machineSessionId);
    });
    let joined;
    try {
      if (config.roomDirectoryDb && config.authMode === "required" && !identity.machineSessionId
        && /^room-[a-f0-9]{18}$/.test(identity.roomId) && !directory.registered(identity.roomId) && !registry.reservedBreakout(identity.roomId)) {
        throw new RoomDirectoryError("room_invitation_required", 403);
      }
      directory.authorizeJoin(identity.roomId, identity.authenticated ? identity.principal : "",
        { mode: identity.mode, machine: Boolean(identity.machineSessionId) });
      joined = registry.join(identity.roomId, socket, identity.name, Date.now(), {
        mode: identity.mode,
        principal: identity.principal,
        deviceFingerprint: identity.deviceFingerprint,
        authenticated: identity.authenticated, machine: Boolean(identity.machineSessionId),
        machineCapabilities: identity.machineCapabilities,
        machineReceiveVersion: identity.machineReceiveVersion,
        creatorPrincipal: directory.ownerPrincipal(identity.roomId),
        ...(identity.breakoutSetId ? {
          breakoutSetId: identity.breakoutSetId,
          breakoutChildRoomId: identity.breakoutChildRoomId,
        } : {}),
      });
    } catch (error) {
      const code = error instanceof RoomFullError || error instanceof RoomAdmissionError || error instanceof RoomDirectoryError
        ? error.code
        : "join_failed";
      meetObservability?.join("denied");
      safeSend(socket, { type: "error", code });
      socket.close(1008, code);
      return;
    }
    const { peer, existingPeers } = joined;
    if (identity.machineSessionId) {
      try {
        machineSessions.attach(identity.machineSessionId,
          () => registry.members(peer.roomId).includes(peer) && socket.readyState === WebSocket.OPEN,
          reason => { socket.close(1008, reason); const timer = setTimeout(() => socket.terminate(), 1000); timer.unref?.(); },
          lease => {
            machineReceivePolicy.prune(peer.roomId);
            const policy = machineReceivePolicy.snapshot(peer.roomId);
            const receive = machineReceiveAuthorization(peer, registry.members(peer.roomId), policy.revision, lease,
              (owner, id, room) => registry.publication(owner, id, room));
            return Object.freeze({ peerId: peer.id, roomId: peer.roomId,
              membershipEpoch: roomEpochs.get(peer.roomId)?.membership || 1, ...receive });
          }, () => machineSessionObservation(peer, roomEpochs.get(peer.roomId)?.membership || 1),
          () => { leave(); return !registry.members(peer.roomId).includes(peer); });
      } catch {
        meetObservability?.join("denied");
        registry.leave(peer); socket.close(1008, "machine_session_unavailable"); return;
      }
    }
    let left = false;
    let sessionOpen = false;
    if (identity.iceRefreshToken) {
      iceRefreshGrants?.bind(identity.iceRefreshToken,
        () => !left && socket.readyState === WebSocket.OPEN && registry.members(peer.roomId).includes(peer));
    }
    const leave = () => {
      if (left) return;
      left = true;
      if (identity.iceRefreshToken) iceRefreshGrants?.revoke(identity.iceRefreshToken);
      if (sessionOpen) meetObservability?.sessionClose();
      sessionOpen = false;
      try {
        broadcastRuntime?.stopProgramsForMember?.(peer);
      } catch {
        // Broadcast teardown is independently lease-bounded and must never retain
        // the participant in the room when its optional runtime is unhealthy.
      }
      relayHealth.leave(peer.roomId, peer.id);
      mediaAgents.leavePeer(peer);
      const roomId = peer.roomId;
      for (const recipient of registry.leave(peer)) {
        safeSend(recipient.socket, { type: "peer-left", peerId: peer.id });
      }
      if (!registry.hasPendingRemove(roomId)) clearRemoveTimer(roomId);
      machineReceivePolicy.prune(peer.roomId);
      directory.touch(peer.roomId);
      broadcastTopology(peer.roomId, true);
    };
    directory.touch(peer.roomId);
    socket.isAlive = true;
    meetObservability?.join("admitted");
    meetObservability?.sessionOpen();
    sessionOpen = true;
    safeSend(socket, {
      type: "welcome",
      peerId: peer.id,
      roomId: peer.roomId,
      peers: existingPeers,
      maxParticipants: identity.mode === "pair" ? 2 : config.maxRoomParticipants,
      mode: identity.mode,
      authenticated: identity.authenticated,
      machine: peer.machine,
      ...(peer.machine ? { machineCapabilities: peer.machineCapabilities } : {}),
      workspaceId: identity.workspaceId || "",
      workspaceRole: identity.workspaceRole || "",
      roomCreator: peer.creator,
      mediaAgents: mediaAgents.configuredForPrincipal(peer.principal),
    });
    for (const recipient of registry.recipients(peer)) {
      safeSend(recipient.socket, { type: "peer-joined", peer: { id: peer.id, name: peer.name,
        ...(peer.machine ? { machine: true, machineCapabilities: peer.machineCapabilities } : {}) } });
    }
    safeSend(socket, machineReceivePolicy.snapshot(peer.roomId));
    broadcastTopology(peer.roomId, true);

    socket.on("pong", () => { socket.isAlive = true; });
    socket.on("message", (raw, isBinary) => {
      try {
        if (left || socket.readyState !== WebSocket.OPEN) return;
        try {
          directory.authorizeJoin(peer.roomId, peer.authenticated ? peer.principal : "", { mode: peer.mode, machine: peer.machine });
        } catch (error) {
          leave(); socket.close(1008, error.code || "room_invitation_required"); return;
        }
        if (isBinary) throw new ProtocolError("binary_signaling_unsupported");
        if (!registry.allowMessage(peer, Date.now(), { limit: config.signalRateLimit })) {
          meetObservability?.message("rate_limited");
          throw new ProtocolError("rate_limited");
        }
        let message;
        try { message = parseClientMessage(raw); } catch (error) {
          if (!(error instanceof ProtocolError)) throw error;
          message = parseBrowserMediaAgentMessage(raw);
        }
        if (identity.machineExpiresAt && (!machineSessions.live(identity.machineSessionId)
          || !machineMessageAllowed(message, identity.machineCapabilities))) {
          throw new ProtocolError("machine_operation_denied");
        }
        if (message.type === "leave") {
          leave();
          socket.close(1000, "client_leave");
          return;
        }
        if (message.type === "hand-raise" || message.type === "hand-lower") {
          registry.setHand(peer, message.type === "hand-raise" ? "raised" : "none");
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "hand-clear") {
          registry.clearHand(peer, message.targetPeerId);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "peer-remove") {
          registry.authorizeRemove(peer, message.targetPeerId);
          clearRemoveTimer(peer.roomId);
          const timer = setTimeout(() => executeDueRemove(peer.roomId), REMOVE_UNDO_MS);
          timer.unref?.();
          pendingRemoveTimers.set(peer.roomId, timer);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "peer-remove-cancel") {
          registry.cancelRemove(peer);
          clearRemoveTimer(peer.roomId);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "presenter-assign") {
          registry.assignPresenter(peer, message.targetPeerId);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "whiteboard-policy-set") {
          registry.setWhiteboardPolicy(peer, message.policy);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "diagram-policy-set") {
          registry.setDiagramPolicy(peer, message.policy);
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "breakout-open") {
          const snapshot = registry.openBreakouts(peer, {
            childCount: message.childCount,
            capacity: message.capacity,
          });
          for (const member of registry.members(peer.roomId)) {
            if (snapshot) safeSend(member.socket, snapshot);
          }
          return;
        }
        if (message.type === "breakout-assign") {
          const grant = registry.assignBreakout(peer, {
            targetPeerId: message.targetPeerId,
            childRoomId: message.childRoomId,
          });
          const snapshot = registry.breakoutSnapshot(peer.roomId);
          for (const member of registry.members(peer.roomId)) {
            if (snapshot) safeSend(member.socket, snapshot);
            if (member.id === message.targetPeerId) {
              safeSend(member.socket, {
                type: "breakout-assigned",
                grantId: grant.grantId,
                setId: grant.setId,
                childRoomId: grant.childRoomId,
                parentRevision: grant.parentRevision,
                expiresAt: grant.expiresAt,
              });
            }
          }
          return;
        }
        if (message.type === "breakout-revoke") {
          const grant = registry.revokeBreakout(peer, message.grantId);
          const snapshot = registry.breakoutSnapshot(peer.roomId);
          for (const member of registry.members(peer.roomId)) {
            if (snapshot) safeSend(member.socket, snapshot);
            if (member.id === grant.targetPeerId) {
              safeSend(member.socket, {
                type: "breakout-revoked",
                grantId: grant.grantId,
                childRoomId: grant.childRoomId,
              });
            }
          }
          return;
        }
        if (message.type === "breakout-assign-balanced") {
          const grants = registry.assignBreakoutsBalanced(peer);
          const snapshot = registry.breakoutSnapshot(peer.roomId);
          const members = registry.members(peer.roomId);
          for (const member of members) {
            if (snapshot) safeSend(member.socket, snapshot);
          }
          for (const grant of grants) {
            const member = members.find((m) => m.id === grant.targetPeerId);
            if (member) {
              safeSend(member.socket, {
                type: "breakout-assigned",
                grantId: grant.grantId,
                setId: grant.setId,
                childRoomId: grant.childRoomId,
                parentRevision: grant.parentRevision,
                expiresAt: grant.expiresAt,
              });
            }
          }
          return;
        }
        if (message.type === "breakout-choose") {
          const grant = registry.chooseBreakout(peer, message.childRoomId);
          const snapshot = registry.breakoutSnapshot(peer.roomId);
          for (const member of registry.members(peer.roomId)) {
            if (snapshot) safeSend(member.socket, snapshot);
          }
          safeSend(peer.socket, {
            type: "breakout-assigned",
            grantId: grant.grantId,
            setId: grant.setId,
            childRoomId: grant.childRoomId,
            parentRevision: grant.parentRevision,
            expiresAt: grant.expiresAt,
          });
          return;
        }
        if (message.type === "breakout-help-request") {
          const help = registry.requestBreakoutHelp(peer);
          const parentMembers = registry.members(help.parentRoomId);
          for (const member of parentMembers) {
            if (registry.peerRole(member) === "owner") {
              safeSend(member.socket, {
                version: 1,
                type: "breakout-help-notified",
                childRoomId: help.childRoomId,
                requesterPeerId: help.requesterPeerId,
                requestedAt: help.requestedAt,
              });
            }
          }
          safeSend(peer.socket, {
            version: 1,
            type: "breakout-help-acknowledged",
            requestedAt: help.requestedAt,
          });
          return;
        }
        if (message.type === "whiteboard-clear") {
          if (peer.machine === true || registry.peerRole(peer) !== "owner") {
            throw new RoomModerationError("moderation_forbidden");
          }
          const membershipEpoch = roomEpochs.get(peer.roomId)?.membership || 0;
          for (const member of registry.members(peer.roomId)) {
            safeSend(member.socket, {
              type: "whiteboard-cleared",
              membershipEpoch,
              actorPeerId: peer.id,
            });
          }
          return;
        }
        if (message.type === "publication-stop") {
          registry.authorizePublicationStop(peer, message.targetPeerId, message.source);
          const target = registry.members(peer.roomId).find((member) => member.id === message.targetPeerId);
          const membershipEpoch = roomEpochs.get(peer.roomId)?.membership || 0;
          if (target?.socket && target.socket !== socket) {
            safeSend(target.socket, {
              type: "publication-stop-request",
              membershipEpoch,
              targetPeerId: message.targetPeerId,
              source: message.source,
            });
          }
          broadcastModeration(peer.roomId);
          return;
        }
        if (message.type === "machine-receive-consent") {
          machineReceivePolicy.update(peer, message);
          return;
        }
        if (message.type === "signal") {
          const recipient = registry.recipient(peer, message.to);
          if (!recipient) throw new ProtocolError("recipient_unavailable");
          safeSend(recipient.socket, {
            ...message,
            from: peer.id,
            fromName: peer.name,
            to: undefined,
          });
          return;
        }
        if (["broadcast-source-moderation-query", "broadcast-source-moderation-revoke"].includes(message.type)) {
          let receipt;
          try {
            if (!trustedBroadcastSources || !trustedBroadcastSourceControl) throw new Error("unavailable");
            receipt = executeSourceModeration(trustedBroadcastSources, trustedBroadcastSourceControl, peer, identity.sourceIdentity, message);
          } catch {
            receipt = { version: 1, type: "broadcast-source-moderation-unavailable", requestId: message.requestId };
          }
          const bytes = Buffer.byteLength(JSON.stringify(receipt));
          // Lost receipts do not restore a revoked source; the UI must query again.
          if (bytes <= 32768 && socket.bufferedAmount + bytes <= 65536) safeSend(socket, receipt, 32768);
          return;
        }
        if (message.type === "trusted-source-publisher-signal") {
          if (!trustedBroadcastSourceControl?.publisherSignal(peer, message)) throw new ProtocolError("trusted_source_signal_unavailable");
          return;
        }
        if (["trusted-source-approve", "trusted-source-revoke", "trusted-source-publications"].includes(message.type)) {
          if (!trustedBroadcastSourceActions) throw new ProtocolError("trusted_source_program_unavailable");
          const receipt = trustedBroadcastSourceActions.execute(peer, identity.sourceIdentity, message);
          let delivered = false;
          try { delivered = socket.bufferedAmount <= 64 * 1024 && safeSend(socket, receipt, 8192); }
          catch { /* Unknown delivery outcome is not authority to keep the source. */ }
          if (!delivered) {
            // A lost receipt never permits a sender to start. Retire any grant
            // created by this operation; short receiver leases remain bounded.
            if (receipt.type === "trusted-source-approved") {
              trustedBroadcastSources.revoke(identity.sourceIdentity, peer.deviceFingerprint, receipt.consent.consentId);
              pruneTrustedSources();
            }
          }
          return;
        }
        if (message.type === "native-packager-signal") {
          nativePackagerAssignments.authorizeBrowserSignal(peer, message);
          const packagerSocket = nativePackagers.socketFor(message.packagerId);
          if (!packagerSocket) throw new ProtocolError("native_packager_unavailable");
          safeSend(packagerSocket, {
            version: 1,
            type: "assignment-peer-signal",
            assignmentId: message.assignmentId,
            publisherPeerId: peer.id,
            programEpoch: message.programEpoch,
            fencingRevision: message.fencingRevision,
            ...(message.description ? { description: message.description } : { candidate: message.candidate }),
          });
          return;
        }
        if (message.type === "media-state") {
          registry.setMediaState(peer, message);
          pruneTrustedSources();
          machineReceivePolicy.prune(peer.roomId);
          if (!message.active && mediaAgents.removePublisherSource(peer.roomId, peer.id, message.source)) {
            syncAgents();
          }
        }
        if (message.type === "media-agent-consent") {
          mediaAgents.setConsent(
            peer,
            message,
            directory.ownerPrincipal(peer.roomId) || registry.creatorPrincipal(peer.roomId),
          );
          broadcastMediaAgentState(peer.roomId);
          return;
        }
        if (message.type === "media-agent-consent-set") {
          mediaAgents.setConsentSet(
            peer,
            message,
            directory.ownerPrincipal(peer.roomId) || registry.creatorPrincipal(peer.roomId),
          );
          broadcastMediaAgentState(peer.roomId);
          return;
        }
        if (message.type === "media-agent-takeover-response") {
          mediaAgents.respondToTakeover(peer, message);
          broadcastMediaAgentState(peer.roomId);
          return;
        }
        if (message.type === "media-agent-signal") {
          if (message.roomId !== peer.roomId
            || !mediaAgents.authorizePeerAgent(peer.roomId, message.agentId, message.routeEpoch, peer.id)) {
            throw new ProtocolError("stale_agent_route");
          }
          const agentSocket = mediaAgents.socketForAgent(message.agentId);
          if (!agentSocket) throw new ProtocolError("media_agent_unavailable");
          safeSend(agentSocket, {
            ...message,
            version: 1,
            type: "peer-signal",
            peerId: peer.id,
            agentId: undefined,
          });
          return;
        }
        if (message.type === "media-agent-peer-state") {
          if (message.roomId !== peer.roomId) throw new ProtocolError("invalid_agent_room");
          mediaAgents.setBrowserPeerState(
            peer.roomId, message.agentId, message.routeEpoch, peer.id, message.connected,
          );
          broadcastMediaAgentState(peer.roomId);
          return;
        }
        if (message.type === "media-agent-subscription-intent") {
          if (message.roomId !== peer.roomId) throw new ProtocolError("invalid_agent_subscription_intent");
          const publication = registry.publication(
            message.publisherPeerId, message.publicationId, peer.roomId,
          );
          if (!publication) throw new ProtocolError("agent_publication_unauthorized");
          if (message.enabled && !machineReceivePolicy.mediaAllowed(peer, message.publisherPeerId, message.publicationId)) {
            throw new ProtocolError("machine_receive_subscription_denied");
          }
          const plan = mediaAgents.setSubscriptionIntent(peer, message, publication);
          const publisher = registry.members(peer.roomId)
            .find((member) => member.id === message.publisherPeerId);
          if (!publisher) throw new ProtocolError("recipient_unavailable");
          const pendingState = {
            version: 2,
            type: "media-agent-subscription-state",
            agentId: message.agentId,
            routeEpoch: message.routeEpoch,
            publicationId: message.publicationId,
            subscriberPeerId: peer.id,
            selectedLayer: plan.preferredLayer,
            revision: plan.revision,
            ready: false,
          };
          safeSend(publisher.socket, pendingState);
          safeSend(peer.socket, pendingState);
          scheduleAgentSync();
          return;
        }
        if (message.type === "media-agent-subscription-ack") {
          if (message.roomId !== peer.roomId) throw new ProtocolError("invalid_agent_subscription_intent");
          const applied = mediaAgents.acknowledgeSubscription(peer, message);
          const publisher = registry.members(peer.roomId)
            .find((member) => member.id === message.publisherPeerId);
          if (!publisher) throw new ProtocolError("recipient_unavailable");
          safeSend(publisher.socket, {
            version: 2,
            type: "media-agent-subscription-state",
            agentId: message.agentId,
            routeEpoch: message.routeEpoch,
            publicationId: message.publicationId,
            subscriberPeerId: peer.id,
            selectedLayer: applied.selectedLayer,
            revision: applied.revision,
            ready: message.ready,
          });
          return;
        }
        if (message.type === "relay-consent") {
          registry.setRelayConsent(peer, message.enabled);
          broadcastTopology(peer.roomId);
          return;
        }
        if (message.type === "relay-capability") {
          registry.setRelayCapability(peer, {
            visible: message.visible,
            battery: message.battery,
            network: message.network,
            selfCapacity: message.selfCapacity,
          });
          broadcastTopology(peer.roomId);
          return;
        }
        if (message.type === "relay-observation") {
          const epochs = roomEpochs.get(peer.roomId);
          if (!epochs || message.routeEpoch !== epochs.route) {
            throw new ProtocolError("stale_route_observation");
          }
          const relay = registry.members(peer.roomId).find((candidate) => (
            candidate.id === message.relayPeerId && candidate.id !== peer.id
          ));
          if (!relay) throw new ProtocolError("relay_unavailable");
          const unhealthy = relayHealth.observe(
            peer.roomId,
            peer.id,
            message,
            registry.members(peer.roomId).length,
          );
          if (unhealthy) {
            registry.updateObservedRelay(
              relay,
              message.observedCapacity,
              message.deliveryRatio,
            );
            broadcastTopology(peer.roomId);
          }
          return;
        }
        if (message.type === "overlay-key") {
          if (!config.peerDataOverlayEnabled) throw new ProtocolError("overlay_disabled");
          const epochs = roomEpochs.get(peer.roomId);
          if (!epochs) throw new ProtocolError("topology_unavailable");
          for (const recipient of registry.recipients(peer)) {
            safeSend(recipient.socket, { ...message, from: peer.id, membershipEpoch: epochs.membership });
          }
          return;
        }
        for (const recipient of registry.recipients(peer)) {
          const visual = message.type === "media-state" && message.active
            && ["camera", "screen"].includes(message.source) && recipient.machineCapabilities?.includes("video.receive")
            ? registry.publication(peer.id, message.trackId, peer.roomId) : null;
          safeSend(recipient.socket, { ...message, from: peer.id, fromName: peer.name,
            ...(visual ? { publicationEpoch: visual.publicationEpoch } : {}) });
        }
      } catch (error) {
        const code = error instanceof ProtocolError || error instanceof MachineReceivePolicyError
          || error instanceof RoomModerationError ? error.code : "invalid_message";
        if (code !== "rate_limited") meetObservability?.message("protocol_error");
        safeSend(socket, {
          type: "error",
          code,
        });
      }
    });

    socket.on("close", leave);
    socket.on("error", leave);
  });

  mediaAgentWebSocketServer.on("connection", (socket) => {
    socket.isAlive = true;
    let authenticated = false;
    safeSend(socket, mediaAgents.issueChallenge(socket));
    const authTimeout = setTimeout(() => {
      if (!authenticated) socket.close(1008, "agent_authentication_timeout");
    }, 31_000);
    authTimeout.unref();
    socket.on("pong", () => { socket.isAlive = true; });
    socket.on("message", (raw, isBinary) => {
      try {
        if (isBinary) throw new ProtocolError("binary_agent_signaling_unsupported");
        const message = parseMediaAgentMessage(raw);
        if (!authenticated) {
          if (message.type === "enroll") {
            const result = mediaAgents.enroll(socket, message);
            clearTimeout(authTimeout);
            safeSend(socket, {
              version: 1,
              type: "agent-enrolled",
              agentId: result.id,
              keyFingerprint: result.keyFingerprint,
            });
            broadcastPrincipalMediaAgentAvailability(result.ownerPrincipal);
            setImmediate(() => socket.close(1000, "agent_enrolled"));
            return;
          }
          if (message.type !== "authenticate") throw new ProtocolError("agent_authentication_required");
          const result = mediaAgents.authenticate(socket, message);
          authenticated = true;
          clearTimeout(authTimeout);
          result.replacedSocket?.close(1008, "agent_connection_replaced");
          safeSend(socket, { version: 1, type: "agent-authenticated", agentId: result.id });
          const connection = mediaAgents.connection(socket);
          if (connection) broadcastPrincipalMediaAgentAvailability(connection.ownerPrincipal);
          for (const roomId of mediaAgents.roomsAffectedByAgent(result.id)) broadcastMediaAgentState(roomId);
          syncAgents();
          return;
        }
        if (!mediaAgents.allowMessage(socket, Date.now(), { limit: config.mediaAgentRateLimit })) {
          throw new ProtocolError("agent_rate_limited");
        }
        const connection = mediaAgents.connection(socket);
        if (!connection) throw new ProtocolError("agent_not_authenticated");
        if (message.type === "authenticate" || message.type === "enroll") {
          throw new ProtocolError("agent_already_authenticated");
        }
        if (message.type === "capability") {
          for (const roomId of mediaAgents.setCapability(socket, message)) broadcastMediaAgentState(roomId);
          return;
        }
        if (message.type === "heartbeat") {
          mediaAgents.heartbeat(socket, message.rooms);
          return;
        }
        if (message.type === "draining") {
          for (const roomId of mediaAgents.setDraining(socket, message.enabled)) broadcastMediaAgentState(roomId);
          return;
        }
        if (message.type === "media-agent-signal") {
          if (!mediaAgents.authorizePeerAgent(message.roomId, connection.id, message.routeEpoch, message.peerId)) {
            throw new ProtocolError("stale_agent_route");
          }
          const recipient = registry.members(message.roomId).find((peer) => peer.id === message.peerId);
          if (!recipient) throw new ProtocolError("recipient_unavailable");
          safeSend(recipient.socket, {
            ...message,
            version: 1,
            agentId: connection.id,
            peerId: undefined,
          });
          return;
        }
        if (message.type === "federation-signal") {
          const link = mediaAgents.federationLink(
            message.roomId,
            message.routeEpoch,
            message.linkId,
            connection.id,
            message.recipientAgentId,
          );
          if (!link) throw new ProtocolError("stale_federation_link");
          const recipient = mediaAgents.socketForAgent(message.recipientAgentId);
          if (!recipient) throw new ProtocolError("media_agent_unavailable");
          safeSend(recipient, {
            ...message,
            version: 1,
            type: "federation-peer-signal",
            fromAgentId: connection.id,
            recipientAgentId: undefined,
          });
          return;
        }
        if (message.type === "federation-state") {
          mediaAgents.setFederationState(
            socket,
            message.roomId,
            message.routeEpoch,
            message.linkId,
            message.remoteAgentId,
            message.connected,
          );
          broadcastMediaAgentState(message.roomId);
          return;
        }
        if (message.type === "peer-state") {
          if (!registry.members(message.roomId).some((peer) => peer.id === message.peerId)) {
            throw new ProtocolError("recipient_unavailable");
          }
          mediaAgents.setAgentPeerState(
            socket, message.roomId, message.peerId, message.routeEpoch, message.connected,
          );
          broadcastMediaAgentState(message.roomId);
          return;
        }
        if (message.type === "track-state") {
          if (!mediaAgents.authorizePublisher(
            message.roomId,
            connection.id,
            message.routeEpoch,
            message.peerId,
          )) {
            throw new ProtocolError("stale_agent_route");
          }
          const trackKey = `${message.roomId}\0${connection.id}\0${message.peerId}\0${message.publicationId}\0${message.layer}`;
          const publication = registry.publication(message.peerId, message.publicationId, message.roomId);
          const source = publication?.source || mediaAgentTracks.get(trackKey);
          if (message.active && !publication) {
            throw new ProtocolError("agent_publication_unauthorized");
          }
          if (!source) throw new ProtocolError("agent_publication_unauthorized");
          const validLayer = (source === "camera"
            && new Set(["single", "low", "medium", "high"]).has(message.layer)
            && ((message.layer === "single" && message.rid === "")
              || ({ low: "q", medium: "h", high: "f" })[message.layer] === message.rid))
            || (source === "screen" && message.layer === "single" && message.rid === "")
            || (new Set(["microphone", "screen-audio"]).has(source)
              && message.layer === "audio" && message.rid === "");
          if (!validLayer) throw new ProtocolError("invalid_agent_publication_layer");
          if (message.active) mediaAgentTracks.set(trackKey, source);
          else mediaAgentTracks.delete(trackKey);
          const layerChanged = mediaAgents.setPublicationLayerState(
            message.roomId,
            connection.id,
            message.routeEpoch,
            message.peerId,
            message.publicationId,
            source,
            message.layer,
            message.active,
          );
          for (const recipient of registry.members(message.roomId)) {
            safeSend(recipient.socket, {
              version: 2,
              type: "media-agent-track-state",
              agentId: connection.id,
              routeEpoch: message.routeEpoch,
              peerId: message.peerId,
              publicationId: message.publicationId,
              source,
              layer: message.layer,
              rid: message.rid,
              active: message.active,
            });
          }
          if (layerChanged) scheduleAgentSync();
          return;
        }
        if (message.type === "subscription-state") {
          const plan = mediaAgents.subscriptionPlan(
            message.roomId,
            connection.id,
            message.routeEpoch,
            message.subscriberPeerId,
            message.publisherPeerId,
            message.publicationId,
          );
          const layerRank = { low: 0, medium: 1, high: 2 };
          const selectedAllowed = plan && (plan.maximumLayer === "audio" || plan.maximumLayer === "single"
            ? message.selectedLayer === plan.maximumLayer
            : message.selectedLayer === "single" || Object.hasOwn(layerRank, message.selectedLayer)
              && layerRank[message.selectedLayer] <= layerRank[plan.preferredLayer]
              && layerRank[message.selectedLayer] <= layerRank[plan.maximumLayer]);
          if (!plan || (message.ready && (!plan.enabled || !selectedAllowed))) {
            throw new ProtocolError("stale_agent_subscription");
          }
          const applied = mediaAgents.setAgentSubscriptionState(
            message.roomId,
            connection.id,
            message.routeEpoch,
            message.subscriberPeerId,
            message.publisherPeerId,
            message.publicationId,
            message.revision,
            message.selectedLayer,
            message.ready,
          );
          const members = registry.members(message.roomId);
          const subscriber = members.find((member) => member.id === message.subscriberPeerId);
          if (!subscriber) throw new ProtocolError("recipient_unavailable");
          const publisher = members.find((member) => member.id === message.publisherPeerId);
          if (!publisher) throw new ProtocolError("recipient_unavailable");
          safeSend(subscriber.socket, {
            version: 2,
            type: "media-agent-subscription-state",
            agentId: connection.id,
            routeEpoch: message.routeEpoch,
            publicationId: message.publicationId,
            subscriberPeerId: message.subscriberPeerId,
            selectedLayer: applied.selectedLayer,
            revision: applied.revision,
            ready: message.ready,
          });
          if (!message.ready) {
            safeSend(publisher.socket, {
              version: 2,
              type: "media-agent-subscription-state",
              agentId: connection.id,
              routeEpoch: message.routeEpoch,
              publicationId: message.publicationId,
              subscriberPeerId: message.subscriberPeerId,
              selectedLayer: applied.selectedLayer,
              revision: applied.revision,
              ready: false,
            });
          }
          return;
        }
        throw new ProtocolError("unknown_agent_message_type");
      } catch (error) {
        safeSend(socket, {
          version: 1,
          type: "agent-error",
          code: error instanceof ProtocolError ? error.code : "invalid_agent_message",
        });
      }
    });
    let closed = false;
    const disconnect = () => {
      if (closed) return;
      closed = true;
      clearTimeout(authTimeout);
      const connection = mediaAgents.connection(socket);
      for (const roomId of mediaAgents.disconnect(socket)) broadcastMediaAgentState(roomId);
      if (connection) broadcastPrincipalMediaAgentAvailability(connection.ownerPrincipal);
    };
    socket.on("close", disconnect);
    socket.on("error", disconnect);
  });

  nativePackagerWebSocketServer.on("connection", (socket) => {
    socket.isAlive = true;
    let authenticated = false;
    safeSend(socket, nativePackagers.issueChallenge(socket));
    const timeout = setTimeout(() => {
      if (!authenticated) socket.close(1008, "native_packager_authentication_timeout");
    }, 31_000);
    timeout.unref();
    socket.on("pong", () => { socket.isAlive = true; });
    socket.on("message", (raw, isBinary) => {
      try {
        if (isBinary) throw new NativePackagerControlError("binary_native_packager_control_unsupported");
        const message = parseNativePackagerMessage(raw);
        if (!authenticated) {
          if (message.type === "enroll") {
            const result = nativePackagers.enroll(socket, message);
            clearTimeout(timeout);
            safeSend(socket, { version: 1, type: "packager-enrolled", packagerId: result.id,
              keyFingerprint: result.keyFingerprint });
            setImmediate(() => socket.close(1000, "native_packager_enrolled"));
            return;
          }
          if (message.type !== "authenticate") {
            throw new NativePackagerControlError("native_packager_authentication_required", 403);
          }
          const result = nativePackagers.authenticate(socket, message);
          authenticated = true;
          clearTimeout(timeout);
          result.replacedSocket?.close(1008, "native_packager_connection_replaced");
          safeSend(socket, { version: 1, type: "packager-authenticated", packagerId: result.id });
          safeSend(socket, nativePackagers.consentState(result.id));
          return;
        }
        const connection = nativePackagers.connection(socket);
        if (!connection || message.type === "authenticate" || message.type === "enroll") {
          throw new NativePackagerControlError("native_packager_already_authenticated", 403);
        }
        if (message.type === "trusted-source-packager-signal") {
          trustedBroadcastSourceControl?.packagerSignal(socket, message);
          return;
        }
        if (message.type === "trusted-source-status") {
          // Separately bounded: up to 80 source ACKs/second must not consume the
          // existing assignment/heartbeat budget or kill a running program.
          trustedBroadcastSourceControl?.acknowledge(socket, message);
          return;
        }
        if (!nativePackagers.allowMessage(socket)) {
          throw new NativePackagerControlError("native_packager_rate_limited", 429);
        }
        if (NATIVE_SCENE_REPLIES.includes(message.type)) {
          nativeSourceScenes?.acknowledge(socket, message);
          return;
        }
        if (NATIVE_AUDIO_REPLIES.includes(message.type)) {
          nativeSourceAudios?.acknowledge(socket, message);
          return;
        }
        if (message.type === "capability") {
          const separator = connection.ownerPrincipal.lastIndexOf("|");
          const identity = {
            issuer: connection.ownerPrincipal.slice(0, separator),
            subject: connection.ownerPrincipal.slice(separator + 1),
          };
          nativePackagers.setCapability(socket, message.capability, {
            tenantId: broadcastTenantRef(identity.issuer),
            ownerSubjectRef: broadcastSubjectRef(identity),
          });
          safeSend(socket, { version: 1, type: "capability-accepted", observedAt: Date.now() });
          return;
        }
        if (message.type === "heartbeat") {
          nativePackagers.heartbeat(socket, message);
          const renewal = nativePackagerAssignments.renew(connection.id);
          if (renewal) {
            broadcastRuntime?.renewNativeOutput(
              renewal.resourceRef,
              renewal.snapshot.packagerId,
              renewal.snapshot.fencingRevision,
              renewal.snapshot.expiresAt,
            );
            if (!safeSend(socket, renewal.command)) {
              throw new NativePackagerAssignmentError("native_packager_renewal_delivery_failed", 503);
            }
          }
          return;
        }
        if (message.type === "assignment-status") {
          nativePackagerAssignments.acknowledge(connection.id, message);
          if (message.state === "running" && message.reasonCode === "OUTPUT_READY") {
            const output = nativePackagerAssignments.readyOutput(connection.id, message);
            broadcastRuntime.markNativeOutputReady(
              output.resourceRef, output.packagerId, output.fencingRevision,
            );
          } else if (["degraded", "draining", "stopped", "failed"].includes(message.state)) {
            const output = nativePackagerAssignments.unavailableOutput(connection.id, message);
            if (output) try {
              broadcastRuntime.markNativeOutputUnavailable(
                output.resourceRef, output.packagerId, output.fencingRevision,
              );
            } catch (error) {
              // The ACK was checked above. Stop/handoff may already have removed
              // the writer; its late negative receipt cannot mutate a successor,
              // but must not tear down the otherwise reusable control connection.
              if (!(error instanceof BroadcastRuntimeError)
                || !["stale_broadcast_packager_output", "broadcast_not_available"].includes(error.code)) throw error;
            }
          }
          const target = nativePackagerAssignments.statusTarget(connection.id, message);
          const publisher = registry.members(target.assignment.roomId)
            .find((candidate) => candidate.id === target.publisherPeerId);
          if (publisher) safeSend(publisher.socket, {
            version: 1,
            type: "native-packager-status",
            packagerId: target.assignment.packagerId,
            assignmentId: target.assignment.assignmentId,
            programId: target.assignment.programId,
            programEpoch: target.assignment.programEpoch,
            fencingRevision: target.assignment.fencingRevision,
            state: target.assignment.state,
            reasonCode: target.assignment.reasonCode,
            observedAt: target.assignment.updatedAt,
          });
          return;
        }
        if (message.type === "assignment-signal") {
          const assignment = nativePackagerAssignments.authorizePackagerSignal(connection.id, message);
          const publisher = registry.members(assignment.roomId)
            .find((candidate) => candidate.id === assignment.publisherPeerId);
          if (!publisher) throw new NativePackagerAssignmentError("native_packager_publisher_unavailable", 409);
          safeSend(publisher.socket, {
            version: 1,
            type: "native-packager-signal",
            packagerId: assignment.packagerId,
            assignmentId: assignment.assignmentId,
            programId: assignment.programId,
            programEpoch: assignment.programEpoch,
            fencingRevision: assignment.fencingRevision,
            ...(message.description ? { description: message.description } : { candidate: message.candidate }),
          });
          return;
        }
        throw new NativePackagerControlError("unknown_native_packager_message");
      } catch (error) {
        const code = error instanceof NativePackagerControlError
          || error instanceof NativePackagerAssignmentError
          || error instanceof BroadcastRuntimeError
          || error instanceof BroadcastProgramError
          ? error.code : "invalid_native_packager_message";
        safeSend(socket, { version: 1, type: "packager-error", code });
        socket.close(1008, code);
      }
    });
    socket.on("close", () => {
      clearTimeout(timeout);
      const connection = nativePackagers.connection(socket);
      nativePackagers.disconnect(socket);
      nativeSourceScenes?.disconnect(socket);
      nativeSourceAudios?.disconnect(socket);
      pruneTrustedSources();
      if (connection) {
        const failedAssignment = nativePackagerAssignments.failPackager(connection.id);
        if (failedAssignment) stopProgramForPrincipal(
          broadcastRuntime, connection.ownerPrincipal, failedAssignment.programId,
        );
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of [
      ...webSocketServer.clients,
      ...mediaAgentWebSocketServer.clients,
      ...nativePackagerWebSocketServer.clients,
    ]) {
      if (!socket.isAlive) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
    registry.prune();
    directory.prune(Date.now(), (roomId) => registry.members(roomId).length > 0);
    ticketStore.prune();
    iceRefreshGrants?.prune();
    mediaAgentEvents.prune();
    nativePackagerAssignments.prune(Date.now(), (ownerPrincipal, expiredAssignment, stopCommand) => {
      safeSend(nativePackagers.socketFor(expiredAssignment.packagerId), stopCommand);
      stopProgramForPrincipal(broadcastRuntime, ownerPrincipal, expiredAssignment.programId);
    });
  }, 30_000);
  heartbeat.unref();
  const leaseRenewal = setInterval(() => {
    for (const roomId of roomEpochs.keys()) broadcastTopology(roomId, false, true);
  }, config.peerRouteRenewMs);
  leaseRenewal.unref();
  const mediaAgentRenewal = setInterval(() => {
    for (const roomId of roomEpochs.keys()) broadcastMediaAgentState(roomId);
  }, config.mediaAgentRenewMs);
  mediaAgentRenewal.unref();
  const sourceGrantExpiry = setInterval(() => {
    broadcastRuntime?.prune();
    pruneTrustedSources();
  }, 500);
  sourceGrantExpiry.unref();
  server.on("close", () => {
    clearInterval(sourceGrantExpiry);
    trustedBroadcastSources?.destroy();
    trustedBroadcastSourceControl?.destroy();
    machineReceivePolicy.destroy();
    clearInterval(heartbeat);
    clearInterval(leaseRenewal);
    clearInterval(mediaAgentRenewal);
    for (const socket of mediaAgentWebSocketServer.clients) socket.terminate();
    for (const socket of nativePackagerWebSocketServer.clients) socket.terminate();
  });
  return { webSocketServer, mediaAgentWebSocketServer, nativePackagerWebSocketServer, trustedBroadcastSources, trustedBroadcastSourceControl,
    membershipEpoch: roomId => roomEpochs.get(roomId)?.membership || 0 };
}

export function createAppServer(options = {}) {
  const config = options.config
    ? Object.freeze({ ...loadConfig({}), ...options.config })
    : loadConfig(options.env);
  const registry = options.registry || new RoomRegistry({
    maxParticipants: config.maxRoomParticipants,
    idleTtlMs: config.roomIdleTtlMs,
    breakouts: options.breakouts || new BreakoutRegistry(),
  });
  const directory = options.directory || new RoomDirectory({
    maxParticipants: config.maxRoomParticipants,
    idleTtlMs: config.roomIdleTtlMs,
    maxEntriesPerOwner: config.roomDirectoryMaxPerOwner,
    filename: config.roomDirectoryDb,
    pinned: config.roomDirectoryPinned,
  });
  if(config.secondBrainRelayEnabled&&config.authMode!=="required")throw new Error("SECOND_BRAIN_RELAY_ENABLED requires required OIDC");
  if(config.secondBrainRelayEnabled&&!config.roomDirectoryDb)throw new Error("SECOND_BRAIN_RELAY_ENABLED requires ROOM_DIRECTORY_DB");
  const secondBrainRelay=config.secondBrainRelayEnabled?new SecondBrainRelay({
    filename:config.roomDirectoryDb===":memory:"?":memory:":config.roomDirectoryDb+".second-brain.sqlite",
    isPrivateOwner:(room,principal)=>directory.list({principal}).ownRooms.some(r=>r.roomId===room&&r.visibility==="private"&&r.owned)
  }):null;
  const oidcVerifier = options.oidcVerifier || createOidcVerifier(config);
  const machineAdmission = new MachineAdmission({ publicKey: config.machineHubPublicKey, issuer: config.machineHubIssuer,
    allowedCapabilities: config.machineAllowedCapabilities, trustProfile: config.machineHubTrustProfile });
  const machineSessions = new MachineSessionLeases({ authorize: (identity, now) => machineAdmission.current(identity, now) });
  const reloadMachineTrust = createMachineTrustReload({ file: config.machineHubTrustReloadFile,
    profile: config.machineHubTrustProfile, admission: machineAdmission, sessions: machineSessions });
  const deviceProofVerifier = options.deviceProofVerifier || new DeviceProofVerifier({
    maxAgeMs: config.deviceProofMaxAgeMs,
  });
  const ticketStore = options.ticketStore || new SessionTicketStore({ ttlMs: config.sessionTicketTtlMs });
  // A grant must survive the ticket's own lifetime until the WebSocket binds it.
  const iceRefreshGrants = options.iceRefreshGrants
    || new IceRefreshGrantStore({ bindTtlMs: (config.sessionTicketTtlMs || 30_000) + 5_000 });
  const mediaAgentEnrollmentStore = options.mediaAgentEnrollmentStore
    || (config.mediaAgentSelfServiceEnabled ? new MediaAgentEnrollmentStore({
      filename: config.mediaAgentRegistrationDb,
      ttlMs: config.mediaAgentEnrollmentTtlMs,
      maxAgentsPerPrincipal: config.mediaAgentMaxPerPrincipal,
      maxEnrollmentsPerHour: config.mediaAgentEnrollmentRateLimit,
    }) : null);
  const mediaAgentInstallerService = options.mediaAgentInstallerService
    || (config.mediaAgentSelfServiceEnabled
      ? new MediaAgentInstallerService({ directory: config.mediaAgentArtifactDir }) : null);
  const mediaAgents = options.mediaAgents || new MediaAgentRegistry({
    definitions: [...config.mediaAgents, ...(mediaAgentEnrollmentStore?.definitions() || [])],
    leaseMs: config.mediaAgentLeaseMs,
    maxStandbys: config.mediaAgentMaxStandbys,
    minimumParticipants: config.mediaAgentMinParticipants,
    shardMinParticipants: config.mediaAgentShardMinParticipants,
    takeoverTtlMs: config.mediaAgentTakeoverTtlMs,
    enrollmentStore: mediaAgentEnrollmentStore,
  });
  const nativePackagerEnrollmentStore = options.nativePackagerEnrollmentStore
    || (config.nativePackagerSelfServiceEnabled ? new NativePackagerEnrollmentStore({
      filename: config.nativePackagerRegistrationDb,
      ttlMs: config.nativePackagerEnrollmentTtlMs,
      maximumPerPrincipal: config.nativePackagerMaxPerPrincipal,
    }) : null);
  const nativePackagerInstallerService = options.nativePackagerInstallerService
    || (config.nativePackagerSelfServiceEnabled
      ? new NativePackagerInstallerService({ directory: config.nativePackagerArtifactDir }) : null);
  const nativePackagers = options.nativePackagers || new NativePackagerControlRegistry({
    enrollmentStore: nativePackagerEnrollmentStore,
    definitions: nativePackagerEnrollmentStore?.definitions() || [],
  });
  const broadcastUsageLedger = options.broadcastUsageLedger
    || new BroadcastUsageLedger({ key: crypto.randomBytes(32) });
  const broadcastFailover = options.broadcastFailover || new BroadcastFailoverCoordinator();
  const meetObservability = options.meetObservability || new MeetObservability();
  const nativePackagerAssignments = options.nativePackagerAssignments
    || new NativePackagerAssignmentRegistry({
      controlRegistry: nativePackagers,
      resourceLimits: config.broadcastNativeResourceLimits,
      encoderMinutesLimits: config.broadcastNativeEncoderMinutes,
      scopedResourceLimits: options.config && !Object.hasOwn(options.config, "broadcastNativeScopedResourceLimits")
        ? undefined : config.broadcastNativeScopedResourceLimits,
      budgetLedger: broadcastUsageLedger,
      programLeaseDeadline: (scope, now) => broadcastRuntime?.programLeaseDeadline(scope, now) ?? null,
      iceServersForPackager: (packagerId, now) => createNativePackagerIceServers(config, packagerId, now),
      sourceProgramMembership: (owner, roomId, peerId) => {
        const member = registry.members(roomId).find(peer => peer.id === peerId && peer.principal === owner
          && peer.authenticated === true && peer.creator === true && peer.machine !== true);
        return member ? signaling.membershipEpoch(roomId) : 0;
      },
    });
  const workspaceStore = options.workspaceStore || (config.pairWorkspaceEnabled
    ? new PairWorkspaceStore({ filename: config.pairWorkspaceDb }) : null);
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const drawioDir = path.resolve(options.drawioDir || DEFAULT_DRAWIO_DIR);
  const mediaAgentEvents = {
    onRevoked: () => {},
    prune: () => mediaAgentEnrollmentStore?.prune(),
  };
  let broadcastGrantAuthority = options.broadcastGrantAuthority || null;
  if ((config.broadcastWhipEndpoint || config.broadcastNativeOutputEnabled)
    && !broadcastGrantAuthority && !options.broadcastRuntime) {
    if (config.authMode !== "required" || !config.publicOrigin
      || new URL(config.publicOrigin).protocol !== "https:"
      || !config.broadcastGatewayOrigin || !config.broadcastSigningPrivateKey
      || (config.broadcastWhipEndpoint && (
        !config.broadcastGatewayAuthEnabled || !config.broadcastWhipResourceBase
      ))) {
      throw new Error(
        "broadcast output requires required OIDC, HTTPS PUBLIC_ORIGIN, gateway origin and a signing private key; WHIP also requires gateway auth and a resource base",
      );
    }
    let privateKey;
    try { privateKey = crypto.createPrivateKey(config.broadcastSigningPrivateKey); } catch {
      throw new Error("BROADCAST_SIGNING_PRIVATE_KEY is not a valid private key");
    }
    if (privateKey.asymmetricKeyType !== "ec"
      || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("BROADCAST_SIGNING_PRIVATE_KEY must be a P-256 private key");
    }
    broadcastGrantAuthority = new BroadcastGrantAuthority({
      issuer: `${config.publicOrigin}/broadcast-grants`,
      oidcIssuer: config.oidcIssuer,
      oidcAudience: config.oidcAudience,
      oidcAlgorithms: config.oidcAlgorithms,
      signingKeys: [{
        kid: config.broadcastSigningKeyId,
        privateKey,
        publicKey: crypto.createPublicKey(privateKey),
      }],
    });
  }
  const mediaMtxControl = options.mediaMtxControl
    || createMediaMtxControlClient(config.broadcastMediamtxControlOrigin);
  const broadcastRuntime = options.broadcastRuntime || (broadcastGrantAuthority
    ? new BroadcastRuntimeRegistry({ grantAuthority: broadcastGrantAuthority,
      programCapacityLimits: config.broadcastProgramCapacity,
      maxProgramRuntimeMs: config.broadcastMaxProgramRuntimeMs,
      onProgramExpired: ({ principal, programId, reasonCode, now }) => {
        if (!principal) return;
        const assignment = nativePackagerAssignments.activeForProgram(programId);
        if (!assignment) return;
        const result = nativePackagerAssignments.stop(principal, assignment.packagerId, assignment.assignmentId, reasonCode, now);
        if (result.command) safeSend(nativePackagers.socketFor(assignment.packagerId), result.command);
      },
      onResourceStopped: ({ resourceRef }) => {
        void mediaMtxControl?.purgeResource(resourceRef).catch(() => {});
      },
    }) : null);
  const broadcastSourceRequests = broadcastRuntime ? new BroadcastSourceRequests({
    members: roomId => registry.members(roomId),
    program: (...args) => broadcastRuntime.nativeSourceRequestContext(...args),
    observe: (...args) => broadcastRuntime.observeProgramAction(...args),
  }) : null;
  const mediaMtxExternalAuthService = options.mediaMtxExternalAuthService
    || (broadcastGrantAuthority && config.broadcastGatewayAuthEnabled
      ? new MediaMtxExternalAuthService({
        authority: broadcastGrantAuthority,
        onAuthorized: ({ request, now }) => {
          if (request.action === "publish") broadcastRuntime.markPublished(request.path, now);
        },
      }) : null);
  const broadcastPlaybackSessions = options.broadcastPlaybackSessions
    || (broadcastGrantAuthority && config.broadcastGatewayOrigin
      ? new BroadcastPlaybackSessionStore({
        authority: broadcastGrantAuthority,
        publicOrigin: config.publicOrigin,
        capacityLimits: config.broadcastPlaybackCapacity,
      }) : null);
  const broadcastHlsProxy = options.broadcastHlsProxy
    || (broadcastPlaybackSessions && config.broadcastGatewayOrigin
      ? new BroadcastHlsProxy({
        sessions: broadcastPlaybackSessions,
        gatewayOrigin: config.broadcastGatewayOrigin,
        maximumRequestsPerSecond: config.broadcastHlsMaximumRequestsPerSecond,
        maximumEgressBitsPerSecond: config.broadcastHlsMaximumEgressBitsPerSecond,
        egressBurstBytes: config.broadcastHlsEgressBurstBytes,
        scopedBudgets: config.broadcastHlsScopedBudgets,
      }) : null);
  const ownsBroadcastAbuseGuard = !options.broadcastAbuseGuard && Boolean(broadcastHlsProxy || mediaMtxExternalAuthService);
  const broadcastAbuseGuard = options.broadcastAbuseGuard || (ownsBroadcastAbuseGuard
    ? new BroadcastAbuseGuard({ key: crypto.randomBytes(32) }) : null);
  const nativeCapacityPreviewGuard = broadcastRuntime && config.nativePackagerSelfServiceEnabled
    ? new BroadcastAbuseGuard({ key: crypto.randomBytes(32) }) : null;
  const broadcastHealthRegistry = options.broadcastHealthRegistry || new BroadcastHealthRegistry();
  if (config.broadcastGatewayAuthEnabled && !mediaMtxExternalAuthService) {
    throw new Error("BROADCAST_GATEWAY_AUTH_ENABLED requires a MediaMTX external auth service");
  }
  const broadcastMetrics = new BroadcastRuntimeMetrics({ runtime: broadcastRuntime, hlsProxy: broadcastHlsProxy,
    assignments: nativePackagerAssignments, sessions: broadcastPlaybackSessions, failover: broadcastFailover,
    host: { resourceCounts: () => hostResourceCounts() } });
  const broadcastMetricsHttp = new BroadcastMetricsHttp({ config, metrics: broadcastMetrics, verifier: oidcVerifier });
  const meetMetricsHttp = new MeetMetricsHttp({ config, metrics: meetObservability, verifier: oidcVerifier });
  const services = {
    secondBrainRelay,
    nativeCapacityPreviewGuard,
    nativeSourceLabels: new NativeSourceLabels(),
    broadcastPlaybackObservation: new BroadcastPlaybackObservation(),
    broadcastProgramHistory: new BroadcastProgramHistoryQuery(),
    broadcastMetricsHttp,
    meetMetricsHttp,
    nativeSourceAudios: new NativeSourceAudioBroker({ send: (socket, command) =>
      Number.isSafeInteger(socket?.bufferedAmount) && socket.bufferedAmount >= 0 && socket.bufferedAmount <= 65536
      && safeSend(socket, command, 16384) }),
    nativeSourceScenes: new NativeSourceSceneBroker({ send: (socket, command) =>
      Number.isSafeInteger(socket?.bufferedAmount) && socket.bufferedAmount >= 0 && socket.bufferedAmount <= 65536
      && safeSend(socket, command, 16384) }),
    machineAdmission,
    machineSessions,
    oidcVerifier,
    deviceProofVerifier,
    ticketStore,
    iceRefreshGrants,
    workspaceStore,
    directory,
    publicDir,
    drawioDir,
    mediaAgents,
    mediaAgentEnrollmentStore,
    mediaAgentInstallerService,
    mediaAgentEvents,
    nativePackagers,
    nativePackagerEnrollmentStore,
    nativePackagerInstallerService,
    nativePackagerAssignments,
    mediaMtxExternalAuthService,
    broadcastHlsProxy,
    broadcastAbuseGuard,
    broadcastHealthRegistry,
    broadcastRuntime,
    broadcastGrantAuthority,
    broadcastSourceRequests,
    broadcastPlaybackSessions,
    meetObservability,
    broadcastUsageLedger,
    broadcastFailover,
  };
  const server = applyHttpKeepAlive(http.createServer(createHttpHandler(config, registry, services)), config);
  server.on("close", () => {
    secondBrainRelay?.close();
    broadcastMetrics.destroy();
    meetObservability.destroy();
    broadcastUsageLedger.destroy();
    services.nativeSourceLabels.destroy();
    services.broadcastPlaybackObservation.destroy();
    services.broadcastProgramHistory.destroy();
    broadcastRuntime?.closeProgramHistory?.();
    broadcastMetricsHttp.destroy();
    meetMetricsHttp.destroy();
    services.nativeSourceScenes.destroy();
    services.nativeSourceAudios.destroy();
  });
  if (broadcastSourceRequests) {
    const sourceRequestPrune = setInterval(() => broadcastSourceRequests.prune(), 5000);
    sourceRequestPrune.unref();
    server.on("close", () => { clearInterval(sourceRequestPrune); broadcastSourceRequests.destroy(); });
  }
  server.on("close", () => machineSessions.destroy());
  if (!options.workspaceStore && workspaceStore) server.on("close", () => workspaceStore.close());
  if (!options.directory) server.on("close", () => directory.close());
  if (!options.mediaAgentEnrollmentStore && mediaAgentEnrollmentStore) {
    server.on("close", () => mediaAgentEnrollmentStore.close());
  }
  if (!options.nativePackagerEnrollmentStore && nativePackagerEnrollmentStore) {
    server.on("close", () => nativePackagerEnrollmentStore.close());
  }
  if (ownsBroadcastAbuseGuard) server.on("close", () => broadcastAbuseGuard.destroy());
  if (nativeCapacityPreviewGuard) server.on("close", () => nativeCapacityPreviewGuard.destroy());
  const signaling = configureSignaling(
    server, config, registry, ticketStore, directory, mediaAgents, mediaAgentEvents, broadcastRuntime,
    nativePackagers, nativePackagerAssignments, machineSessions, broadcastSourceRequests,
    services.nativeSourceScenes,
    services.nativeSourceAudios,
    meetObservability,
    services.iceRefreshGrants,
  );
  services.trustedBroadcastSourceControl = signaling.trustedBroadcastSourceControl;
  return {
    server,
    ...signaling,
    broadcastMetrics,
    reloadMachineTrust,
    config,
    registry,
    directory,
    ticketStore,
    iceRefreshGrants,
    workspaceStore,
    mediaAgents,
    mediaAgentEnrollmentStore,
    mediaAgentInstallerService,
    nativePackagers,
    nativePackagerEnrollmentStore,
    nativePackagerInstallerService,
    nativePackagerAssignments,
    broadcastAbuseGuard,
    broadcastHealthRegistry,
    broadcastRuntime,
    broadcastGrantAuthority,
    broadcastPlaybackSessions,
    meetObservability,
    broadcastUsageLedger,
    broadcastFailover,
  };
}

export async function startServer(options = {}) {
  const app = createAppServer(options);
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(app.config.port, app.config.host, resolve);
  });
  const address = app.server.address();
  bindMachineTrustReload(app);
  console.log(`WebRTC room server listening on http://${app.config.host}:${address.port}`);
  return app;
}

const invokedAsScript = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsScript) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
