/**
 * Your profile (2026-12-04, Josh: "I can't click on my sign in account at the bottom and go to my profile to
 * see if I have the right account, or upload a photo"). The side menu's foot is a button now: it opens this
 * card right above it, saying which account this is (name, email, role) and on which server, with your photo
 * (Change, Remove) and Sign out. A photo is yours alone to set (server `profile.ts`), and everyone on the
 * server sees it where they see your name.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { UserInfo } from "@foundation/protocol";
import { api, ApiError, authHeaders, logout, rememberMe, serverUrl, SERVER_NAME } from "../lib/api";
import { useFileSrc } from "../lib/fileSrc";
import { initials } from "./Presence";
import { toast } from "../state/ui";

/** who's signed in changed here (a new photo): App takes it from this event */
export const ME_EVENT = "foundation:me";
function announce(user: UserInfo) {
  rememberMe(user);
  window.dispatchEvent(new CustomEvent<UserInfo>(ME_EVENT, { detail: user }));
}

/** your photo, or your initials on your colour */
export function MeAvatar({ user, size = 26, className = "me-avatar" }: { user: UserInfo; size?: number; className?: string }) {
  const src = useFileSrc(user.photo ?? null, Boolean(user.photo), { width: size * 3 });
  return (
    <span className={className} style={{ background: user.color, width: size, height: size }} aria-hidden>
      {src ? <img src={src} alt="" draggable={false} /> : initials(user.name)}
    </span>
  );
}

async function uploadPhoto(file: File): Promise<UserInfo> {
  const res = await fetch(serverUrl("/api/me/photo"), {
    method: "POST",
    credentials: "include",
    headers: { ...authHeaders(), "content-type": file.type || "application/octet-stream" },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as { user?: UserInfo; error?: string };
  if (!res.ok || !body.user) throw new ApiError(res.status, body.error ?? "That photo didn't upload");
  return body.user;
}

const ROLE: Record<UserInfo["role"], string> = { admin: "Admin", member: "Member", viewer: "Viewer" };

export function ProfileFoot({ user }: { user: UserInfo }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      announce(await uploadPhoto(file));
    } catch (e) {
      toast(e instanceof Error ? e.message : "That photo didn't upload");
    } finally {
      setBusy(false);
      if (pick.current) pick.current.value = "";
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      announce((await api<{ user: UserInfo }>("/api/me/photo", { method: "DELETE" })).user);
    } catch (e) {
      toast(e instanceof Error ? e.message : "The photo stayed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pane-me-wrap" ref={root}>
      <AnimatePresence>
        {open && (
          <motion.div
            className="profile-card f-paper"
            role="dialog"
            aria-label="Your profile"
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 520, damping: 38 }}
            data-profile
          >
            <button type="button" className="profile-photo" onClick={() => pick.current?.click()} disabled={busy} data-tip={user.photo ? "Change your photo" : "Add a photo"} aria-label={user.photo ? "Change your photo" : "Add a photo"}>
              <MeAvatar user={user} size={72} className="me-avatar is-large" />
              <span className="profile-photo-hint">{busy ? "…" : user.photo ? "Change" : "Add photo"}</span>
            </button>
            <input ref={pick} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => void choose(e.target.files?.[0])} />
            <div className="profile-who">
              <b>{user.name}</b>
              <span className="profile-email" data-profile-email>{user.email}</span>
              <span className="profile-meta">
                {ROLE[user.role]} · on {SERVER_NAME || "this server"}
              </span>
            </div>
            <div className="profile-actions">
              {user.photo && (
                <button type="button" className="f-pill" onClick={() => void remove()} disabled={busy}>
                  Remove photo
                </button>
              )}
              <button
                type="button"
                className="f-pill"
                onClick={async () => {
                  await logout();
                  window.location.reload();
                }}
              >
                Sign out
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <button type="button" className={`pane-me-button${open ? " is-open" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Your profile" title={user.email} data-me>
        <MeAvatar user={user} />
        <span className="pane-me">
          <b>{user.name}</b>
          <span className="pane-me-email">{user.email}</span>
        </span>
      </button>
    </div>
  );
}
