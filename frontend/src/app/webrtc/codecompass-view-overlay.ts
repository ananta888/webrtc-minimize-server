import { codecompassRoomLink } from "../shared/codecompass-room-link";

export interface CodeCompassViewOperation {
  readonly version: 1;
  readonly type: "cc-view";
  readonly room: string;
  readonly membershipEpoch: number;
  readonly authorPeerId: string;
  readonly seq: number;
  readonly kind: "state" | "stop";
  readonly url: string;
}
const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true });
export function parseCodeCompassView(bytes: Uint8Array): CodeCompassViewOperation | null {
  if (bytes.byteLength > 2048) return null;
  try {
    const m = JSON.parse(decode.decode(bytes));
    if (!m || typeof m !== "object" || Object.keys(m).length !== 8 ||
      m.version !== 1 || m.type !== "cc-view" ||
      typeof m.room !== "string" || !/^[a-z0-9-]{1,128}$/.test(m.room) ||
      typeof m.authorPeerId !== "string" || !/^[a-f0-9]{16}$/.test(m.authorPeerId) ||
      !Number.isSafeInteger(m.membershipEpoch) || m.membershipEpoch < 1 ||
      !Number.isSafeInteger(m.seq) || m.seq < 1 ||
      !["state", "stop"].includes(m.kind) || typeof m.url !== "string") return null;
    const url = m.kind === "state" ? codecompassRoomLink(m.url) : m.url === "" ? "" : null;
    return url === null ? null : { version:1, type:"cc-view", room:m.room, membershipEpoch:m.membershipEpoch,
      authorPeerId:m.authorPeerId, seq:m.seq, kind:m.kind, url };
  } catch { return null; }
}
export function encodeCodeCompassView(operation: CodeCompassViewOperation): Uint8Array {
  return encode.encode(JSON.stringify(operation));
}
export function acceptedCodeCompassView(delivery: { originPeerId: string; trafficClass: string; data: Uint8Array },
    context: { room: string; epoch:number; presenter:string; known: ReadonlySet<string>; lastSeq:number }): CodeCompassViewOperation | null {
  if (delivery.trafficClass !== "event" || !context.presenter || !context.known.has(delivery.originPeerId)
    || delivery.originPeerId !== context.presenter) return null;
  const op = parseCodeCompassView(delivery.data);
  if (!op || op.room !== context.room || op.membershipEpoch !== context.epoch ||
    op.authorPeerId !== delivery.originPeerId || op.seq <= context.lastSeq) return null;
  return op;
}
