/**
 * flowform-server's answers in the shapes Josh's UI already draws: `/auth/me` as a `UserInfo`,
 * `GET /rooms` as the grid list's `BoardRow`s. Pure, so it's tested on its own.
 */
import type { UserInfo } from "@foundation/protocol";
import type { BoardRow } from "../lib/grids";

/** `GET /auth/me` (flowform-server `MeResp`), as the Rust side passes it on */
export interface FlowformMe {
  user_id: string;
  display_name: string;
  email: string;
  avatar_url?: string | null;
  /** "admin" | "user" | "viewer" */
  role: string;
}

/** one entry of `GET /rooms` (flowform-server `RoomResp`) */
export interface FlowformRoom {
  room_id: string;
  name: string;
  /** this account's role in the room: "owner" | "editor" | "viewer" */
  role: string;
  asset_count?: number;
}

/** the profile the shell shows: who's signed in, on which server */
export interface Profile {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: UserInfo["role"];
  server: string;
}

/** a person's colour (cursors, presence): steady per account, one of the crew colours (tokens) */
const COLORS = [0, 1, 2, 3, 4, 5].map((n) => `var(--color-crew-${n})`);
export function colorOf(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
}

export function accountRole(role: string): UserInfo["role"] {
  return role === "admin" ? "admin" : role === "viewer" ? "viewer" : "member";
}

export function toUserInfo(me: FlowformMe): UserInfo {
  return { id: me.user_id, email: me.email, name: me.display_name || me.email, color: colorOf(me.user_id), role: accountRole(me.role) };
}

export function toProfile(me: FlowformMe, server: string): Profile {
  return { id: me.user_id, name: me.display_name || me.email, email: me.email, avatarUrl: me.avatar_url ?? null, role: accountRole(me.role), server };
}

/** a room's role as a grid role: its owner manages it, an editor edits, a viewer reads */
export function roomRole(role: string): BoardRow["role"] {
  return role === "owner" ? "admin" : role === "viewer" ? "viewer" : "member";
}

/** a room as a row of the grid list: a top-level grid (flowform rooms don't nest) */
export function toBoardRow(room: FlowformRoom): BoardRow {
  return { id: room.room_id, name: room.name || room.room_id, role: roomRole(room.role), kind: "grid", parent: null };
}

export function toBoardRows(rooms: FlowformRoom[]): BoardRow[] {
  return rooms.map(toBoardRow).sort((a, b) => a.name.localeCompare(b.name));
}
