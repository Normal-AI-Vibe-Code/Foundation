/**
 * A person's own profile (2026-12-04, Josh: "I can't click on my sign in account at the bottom and go to my
 * profile to see if I have the right account, or upload a photo"). The side menu's foot opens it: who this
 * session is (name, email, role) and their photo.
 *
 * - Only the person themself sets their photo, from their own session (`requirePerson`): never an agent's
 *   bearer, and no request names whose photo it is.
 * - The photo is an archived upload on no board (`storeFile`), so everyone signed in on this server can see
 *   it, as they see the person's name. Changing or removing it never deletes the file: the archive keeps it.
 */
import type { UserInfo } from "@foundation/protocol";
import { requirePerson } from "./auth.ts";
import { one, run } from "./db.ts";
import { storeFile } from "./files.ts";
import { HttpError, readBody, type Req, type Router } from "./http.ts";

const PHOTO_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const PHOTO_MAX = 8 * 1024 * 1024;

const withPhoto = (u: UserInfo): UserInfo => {
  const photo = one<{ photo: string | null }>("select photo from users where id = ?", u.id)?.photo;
  const { photo: _p, ...rest } = u;
  return photo ? { ...rest, photo: `/files/${photo}` } : rest;
};

export async function setPhoto(req: Req): Promise<{ user: UserInfo }> {
  const u = requirePerson(req, "Changing a photo");
  const mime = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!PHOTO_TYPES.has(mime)) throw new HttpError(415, "A photo is a PNG, JPEG, WebP or GIF picture.");
  if (Number(req.headers["content-length"]) > PHOTO_MAX) throw new HttpError(413, "A photo is at most 8 MB.");
  const body = await readBody(req);
  if (!body.length) throw new HttpError(400, "empty file");
  if (body.length > PHOTO_MAX) throw new HttpError(413, "A photo is at most 8 MB.");
  const ext = mime.split("/")[1].replace("jpeg", "jpg");
  const file = await storeFile(body, { name: `${u.name} photo.${ext}`, mime, boardId: null, userId: u.id, about: "profile photo" });
  run("update users set photo = ? where id = ?", file.id, u.id);
  return { user: withPhoto(u) };
}

export function clearPhoto(req: Req): { user: UserInfo } {
  const u = requirePerson(req, "Changing a photo");
  run("update users set photo = null where id = ?", u.id);
  return { user: withPhoto(u) };
}

export function profileRoutes(r: Router) {
  r.post("/api/me/photo", (req) => setPhoto(req));
  r.delete("/api/me/photo", (req) => clearPhoto(req));
}
