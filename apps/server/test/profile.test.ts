/**
 * A person's own photo (profile.ts): set only from their own session (a browser cookie or their app's bearer,
 * never an agent's bearer), only a picture, and it travels with who they are (`/api/me`'s user). Changing or
 * removing it keeps the file in the archive; a photo is on no board, so anyone signed in can see it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-test-"));

const { upsertUser, createSession, userFromRequest } = await import("../src/auth.ts");
const { setPhoto, clearPhoto } = await import("../src/profile.ts");
const { canSeeFile } = await import("../src/files.ts");
const { one } = await import("../src/db.ts");
type Req = import("../src/http.ts").Req;

const ada = upsertUser("ada@formindustries.com", "Ada Lovelace");
const kai = upsertUser("kai@formindustries.com", "Kai");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function req(headers: Record<string, string>, body = Buffer.alloc(0)): Req {
  const r = Readable.from([body]) as unknown as Req;
  Object.assign(r, { headers, params: {}, query: new URLSearchParams(), url: "/api/me/photo", method: "POST" });
  return r;
}
const cookie = (token: string) => ({ cookie: `foundation_session=${token}` });

test("a person sets their own photo: it's an archived file on no board, and who they are carries it", async () => {
  const token = createSession(ada.id);
  const { user } = await setPhoto(req({ ...cookie(token), "content-type": "image/png" }, PNG));
  assert.match(user.photo ?? "", /^\/files\/f_[0-9a-f]+$/);
  assert.equal(userFromRequest(req(cookie(token)))?.photo, user.photo);
  const id = user.photo!.slice("/files/".length);
  const file = one<{ board_id: string | null; uploaded_by: string; mime: string }>("select board_id, uploaded_by, mime from files where id = ?", id)!;
  assert.deepEqual({ ...file }, { board_id: null, uploaded_by: ada.id, mime: "image/png" });
  assert.equal(canSeeFile(kai.id, id), true, "teammates see a person's photo, as they see their name");
  // Kai has none
  assert.equal(userFromRequest(req(cookie(createSession(kai.id))))?.photo, undefined);
});

test("removing it goes back to initials and keeps the file in the archive", async () => {
  const token = createSession(ada.id);
  const before = userFromRequest(req(cookie(token)))!.photo!;
  const { user } = clearPhoto(req(cookie(token)));
  assert.equal(user.photo, undefined);
  assert.equal(userFromRequest(req(cookie(token)))?.photo, undefined);
  const id = before.slice("/files/".length);
  assert.equal(one<{ archived_at: number | null }>("select archived_at from files where id = ?", id)?.archived_at, null);
});

test("only a picture, and never from an agent's bearer or without a session", async () => {
  const token = createSession(ada.id);
  await assert.rejects(setPhoto(req({ ...cookie(token), "content-type": "text/html" }, Buffer.from("<script>"))), /PNG, JPEG, WebP or GIF/);
  await assert.rejects(setPhoto(req({ ...cookie(token), "content-type": "image/svg+xml" }, Buffer.from("<svg/>"))), /PNG, JPEG, WebP or GIF/);
  await assert.rejects(setPhoto(req({ ...cookie(token), "content-type": "image/png" })), /empty/);
  const agent = createSession(ada.id, 3_600_000, "agent");
  await assert.rejects(setPhoto(req({ authorization: `Bearer ${agent}`, "content-type": "image/png" }, PNG)), /person/);
  await assert.rejects(setPhoto(req({ "content-type": "image/png" }, PNG)), /sign in/);
  // their app's sign-in bearer is them
  const app = createSession(ada.id, 3_600_000, "app");
  const { user } = await setPhoto(req({ authorization: `Bearer ${app}`, "content-type": "image/png" }, PNG));
  assert.ok(user.photo);
});
