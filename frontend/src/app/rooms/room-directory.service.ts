import { Injectable, signal } from "@angular/core";

import { OidcAuthService } from "../auth/oidc-auth.service";

export type RoomVisibility = "private" | "public";

export interface RoomSummary {
  readonly roomId: string;
  readonly title: string;
  readonly visibility: RoomVisibility;
  readonly participantCount: number;
  readonly maxParticipants: number;
  readonly owned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface DirectoryResponse {
  readonly publicRooms: readonly unknown[];
  readonly ownRooms: readonly unknown[];
  readonly invitedRooms?: readonly unknown[];
}

interface CreatedRoomResponse {
  readonly roomId?: string;
  readonly title?: string;
  readonly visibility?: RoomVisibility;
  readonly inviteUrl?: string;
  readonly error?: string;
}

function parseRoomSummary(value: unknown): RoomSummary {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("room_directory_invalid");
  const room = value as Partial<RoomSummary>;
  if (
    typeof room.roomId !== "string"
    || !/^room-[a-f0-9]{18}$/.test(room.roomId)
    || typeof room.title !== "string"
    || !room.title
    || !new Set(["private", "public"]).has(String(room.visibility))
    || !Number.isInteger(room.participantCount)
    || Number(room.participantCount) < 0
    || !Number.isInteger(room.maxParticipants)
    || Number(room.maxParticipants) < 2
    || Number(room.maxParticipants) > 20
    || typeof room.owned !== "boolean"
    || typeof room.createdAt !== "string"
    || Number.isNaN(Date.parse(room.createdAt))
    || typeof room.updatedAt !== "string"
    || Number.isNaN(Date.parse(room.updatedAt))
  ) throw new Error("room_directory_invalid");
  return room as RoomSummary;
}

export interface ManagedMember {
  readonly memberId: string;
  readonly displayName: string;
  readonly status: "invited" | "visitor" | "banned";
  readonly active: boolean;
}
export interface PendingInvite { readonly inviteId: string; readonly expiresAt: number; }
export interface RoomManagement { readonly members: readonly ManagedMember[]; readonly invites: readonly PendingInvite[]; }

@Injectable({ providedIn: "root" })
export class RoomDirectoryService {
  readonly publicRooms = signal<readonly RoomSummary[]>([]);
  readonly ownRooms = signal<readonly RoomSummary[]>([]);
  readonly invitedRooms = signal<readonly RoomSummary[]>([]);
  private loadSequence = 0;
  readonly busy = signal(false);
  readonly error = signal("");

  constructor(private readonly auth: OidcAuthService) {}

  async load(): Promise<void> {
    const sequence = ++this.loadSequence;
    this.busy.set(true);
    this.error.set("");
    try {
      const response = await fetch("/api/rooms", { headers: this.auth.authorizationHeader() });
      const body = await response.json() as DirectoryResponse & { error?: string };
      if (!response.ok) throw new Error(body.error || "room_directory_failed");
      if (sequence !== this.loadSequence) return;
      if (!Array.isArray(body.publicRooms) || !Array.isArray(body.ownRooms) || (body.invitedRooms !== undefined && !Array.isArray(body.invitedRooms))) {
        throw new Error("room_directory_invalid");
      }
      this.publicRooms.set(body.publicRooms.map(parseRoomSummary));
      this.ownRooms.set(body.ownRooms.map(parseRoomSummary));
      this.invitedRooms.set((body.invitedRooms || []).map(parseRoomSummary));
    } catch (error) {
      if (sequence !== this.loadSequence) return;
      this.publicRooms.set([]);
      this.ownRooms.set([]);
      this.invitedRooms.set([]);
      this.error.set(error instanceof Error ? error.message : "room_directory_failed");
    } finally {
      if (sequence === this.loadSequence) this.busy.set(false);
    }
  }

  async create(title: string, visibility: RoomVisibility): Promise<CreatedRoomResponse> {
    return this.request<CreatedRoomResponse>("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ mode: "room", title, visibility }),
    });
  }

  async update(roomId: string, changes: { title?: string; visibility?: RoomVisibility }): Promise<RoomSummary> {
    const result = await this.request<{ room?: unknown }>(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "PATCH",
      body: JSON.stringify(changes),
    });
    const room = parseRoomSummary(result.room);
    this.replace(room);
    return room;
  }

  clearOwnRooms(): void {
    this.loadSequence++;
    this.ownRooms.set([]);
    this.invitedRooms.set([]);
    this.busy.set(false);
  }

  async management(roomId: string): Promise<RoomManagement> {
    return this.request<RoomManagement>("/api/rooms/" + encodeURIComponent(roomId) + "/members", { method: "GET" });
  }
  async invite(roomId: string): Promise<{ inviteUrl: string; expiresAt: number; inviteId: string }> {
    return this.request("/api/rooms/" + encodeURIComponent(roomId) + "/invite", { method: "POST", body: "{}" });
  }
  async revokeInvite(roomId: string, inviteId: string): Promise<void> {
    await this.request("/api/rooms/" + encodeURIComponent(roomId) + "/invite", { method: "POST", body: JSON.stringify({ revokeId: inviteId }) });
  }
  async claim(roomId: string, token: string): Promise<void> {
    await this.request("/api/rooms/" + encodeURIComponent(roomId) + "/claim", { method: "POST", body: JSON.stringify({ token }) });
  }
  async moderate(roomId: string, memberId: string, action: "kick" | "ban" | "unban"): Promise<RoomManagement> {
    return this.request("/api/rooms/" + encodeURIComponent(roomId) + "/members", { method: "POST", body: JSON.stringify({ memberId, action }) });
  }

  private async request<T>(url: string, options: RequestInit): Promise<T> {
    this.busy.set(true);
    this.error.set("");
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...this.auth.authorizationHeader(),
        },
      });
      const body = await response.json() as T & { error?: string };
      if (!response.ok) throw new Error(body.error || "room_request_failed");
      return body;
    } catch (error) {
      const message = error instanceof Error ? error.message : "room_request_failed";
      this.error.set(message);
      throw error;
    } finally {
      this.busy.set(false);
    }
  }

  private replace(room: RoomSummary): void {
    this.ownRooms.update((rooms) => rooms.map((candidate) => candidate.roomId === room.roomId ? room : candidate));
    this.publicRooms.update((rooms) => {
      const withoutRoom = rooms.filter((candidate) => candidate.roomId !== room.roomId);
      return room.visibility === "public" ? [room, ...withoutRoom] : withoutRoom;
    });
  }
}
