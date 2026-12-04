/**
 * YouTube on the grid (src/lib/youtube.ts): every way a YouTube address is written reads as its video, a Short as
 * upright, a start time in seconds, and nothing else is taken for one; the player's address starts it with the
 * card's sound, controls and loop.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseYouTube, playerUrl, watchUrl, youTubeSize } from "../src/lib/youtube.ts";

const describe = (_: string, f: () => void) => f();
const it = test;

describe("parseYouTube", () => {
  it("reads a Short as upright", () => {
    assert.deepEqual(parseYouTube("https://www.youtube.com/shorts/ftJtAOO8d1E"), { id: "ftJtAOO8d1E", short: true });
    assert.deepEqual(youTubeSize({ id: "ftJtAOO8d1E", short: true }), { w: 270, h: 480 });
  });
  it("reads watch, youtu.be, embed, live and bare addresses", () => {
    for (const u of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "youtube.com/watch?v=dQw4w9WgXcQ&list=x",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ",
    ])
      assert.deepEqual(parseYouTube(u), { id: "dQw4w9WgXcQ", short: false }, u);
  });
  it("keeps a start time in seconds", () => {
    assert.equal(parseYouTube("https://youtu.be/dQw4w9WgXcQ?t=42")?.start, 42);
    assert.equal(parseYouTube("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s")?.start, 90);
  });
  it("takes nothing else for a video", () => {
    for (const u of ["https://example.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/@someone", "https://youtu.be/short", "javascript:alert(1)", "https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ", "not a link"])
      assert.equal(parseYouTube(u), null, u);
  });
});

describe("the player", () => {
  it("is youtube-nocookie, started, with the card's sound, controls and loop", () => {
    const u = new URL(playerUrl({ id: "dQw4w9WgXcQ", short: false, start: 42 }, { muted: true, controls: false, loop: true }));
    assert.equal(u.origin, "https://www.youtube-nocookie.com");
    assert.equal(u.pathname, "/embed/dQw4w9WgXcQ");
    const q = Object.fromEntries(u.searchParams);
    for (const [k, v] of Object.entries({ autoplay: "1", mute: "1", controls: "0", loop: "1", playlist: "dQw4w9WgXcQ", start: "42" })) assert.equal(q[k], v, k);
  });
  it("writes the watch address back as a Short or a video", () => {
    assert.equal(watchUrl({ id: "ftJtAOO8d1E", short: true }), "https://www.youtube.com/shorts/ftJtAOO8d1E");
    assert.equal(watchUrl({ id: "dQw4w9WgXcQ", short: false, start: 42 }), "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42");
  });
});
