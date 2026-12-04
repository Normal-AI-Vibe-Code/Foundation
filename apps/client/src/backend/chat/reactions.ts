/**
 * The reactions flowform-server accepts: exactly these 100 names (`flowform_protocol::MESSAGE_REACTION_NAMES`),
 * each drawn with its emoji. The same catalog as flowform-desktop (Electron) `pages/messages/emoji.ts`, so a
 * reaction made in either app is the same name on the server and the same emoji in both.
 *
 * ChatForm keeps a reaction as the emoji itself; the adapter (mapping.ts) turns it into the name on the way out
 * and back on the way in. Variation selectors (U+FE0F) are ignored when matching, so "❤" and "❤️" are one heart.
 */

export interface FlowformReaction {
  name: string;
  glyph: string;
  label: string;
  category: "faces" | "gestures" | "hearts" | "celebrations" | "nature";
}

export const REACTIONS: readonly FlowformReaction[] = [
  {name: "grinning", glyph: "😀", label: "Grinning", category: "faces"},
  {name: "smile", glyph: "🙂", label: "Smile", category: "faces"},
  {name: "laugh", glyph: "😂", label: "Laugh", category: "faces"},
  {name: "rofl", glyph: "🤣", label: "Rolling on the floor laughing", category: "faces"},
  {name: "sob", glyph: "😭", label: "Sobbing", category: "faces"},
  {name: "smiling-hearts", glyph: "🥰", label: "Smiling face with hearts", category: "faces"},
  {name: "pleading", glyph: "🥺", label: "Pleading face", category: "faces"},
  {name: "star-struck", glyph: "🤩", label: "Star-struck", category: "faces"},
  {name: "smirk", glyph: "😏", label: "Smirk", category: "faces"},
  {name: "hugging", glyph: "🤗", label: "Hugging face", category: "faces"},
  {name: "wink", glyph: "😉", label: "Wink", category: "faces"},
  {name: "blush", glyph: "😊", label: "Blush", category: "faces"},
  {name: "sunglasses", glyph: "😎", label: "Sunglasses", category: "faces"},
  {name: "heart-eyes", glyph: "😍", label: "Heart eyes", category: "faces"},
  {name: "kissing", glyph: "😘", label: "Kissing", category: "faces"},
  {name: "thinking", glyph: "🤔", label: "Thinking", category: "faces"},
  {name: "sweat-smile", glyph: "😅", label: "Sweat smile", category: "faces"},
  {name: "sad", glyph: "😢", label: "Sad", category: "faces"},
  {name: "angry", glyph: "😠", label: "Angry", category: "faces"},
  {name: "rage", glyph: "😡", label: "Rage", category: "faces"},
  {name: "surprised", glyph: "😮", label: "Surprised", category: "faces"},
  {name: "scream", glyph: "😱", label: "Scream", category: "faces"},
  {name: "neutral", glyph: "😐", label: "Neutral", category: "faces"},
  {name: "sleepy", glyph: "😴", label: "Sleepy", category: "faces"},
  {name: "mask", glyph: "😷", label: "Mask", category: "faces"},
  {name: "eyes", glyph: "👀", label: "Eyes", category: "faces"},
  {name: "monocle", glyph: "🧐", label: "Monocle", category: "faces"},
  {name: "thumbs-up", glyph: "👍", label: "Thumbs up", category: "gestures"},
  {name: "thumbs-down", glyph: "👎", label: "Thumbs down", category: "gestures"},
  {name: "clap", glyph: "👏", label: "Clap", category: "gestures"},
  {name: "wave", glyph: "👋", label: "Wave", category: "gestures"},
  {name: "pray", glyph: "🙏", label: "Pray", category: "gestures"},
  {name: "muscle", glyph: "💪", label: "Muscle", category: "gestures"},
  {name: "point-up", glyph: "☝️", label: "Point up", category: "gestures"},
  {name: "point-left", glyph: "👈", label: "Point left", category: "gestures"},
  {name: "point-right", glyph: "👉", label: "Point right", category: "gestures"},
  {name: "ok-hand", glyph: "👌", label: "OK hand", category: "gestures"},
  {name: "fist", glyph: "✊", label: "Fist", category: "gestures"},
  {name: "victory", glyph: "✌️", label: "Victory", category: "gestures"},
  {name: "writing-hand", glyph: "✍️", label: "Writing hand", category: "gestures"},
  {name: "handshake", glyph: "🤝", label: "Handshake", category: "gestures"},
  {name: "salute", glyph: "🫡", label: "Salute", category: "gestures"},
  {name: "facepalm", glyph: "🤦", label: "Facepalm", category: "gestures"},
  {name: "shrug", glyph: "🤷", label: "Shrug", category: "gestures"},
  {name: "raised-hands", glyph: "🙌", label: "Raised hands", category: "gestures"},
  {name: "raising-hand", glyph: "🙋", label: "Raising hand", category: "gestures"},
  {name: "nail-polish", glyph: "💅", label: "Nail polish", category: "gestures"},
  {name: "heart", glyph: "❤️", label: "Heart", category: "hearts"},
  {name: "orange-heart", glyph: "🧡", label: "Orange heart", category: "hearts"},
  {name: "yellow-heart", glyph: "💛", label: "Yellow heart", category: "hearts"},
  {name: "green-heart", glyph: "💚", label: "Green heart", category: "hearts"},
  {name: "blue-heart", glyph: "💙", label: "Blue heart", category: "hearts"},
  {name: "purple-heart", glyph: "💜", label: "Purple heart", category: "hearts"},
  {name: "black-heart", glyph: "🖤", label: "Black heart", category: "hearts"},
  {name: "broken-heart", glyph: "💔", label: "Broken heart", category: "hearts"},
  {name: "sparkles", glyph: "✨", label: "Sparkles", category: "hearts"},
  {name: "star", glyph: "⭐", label: "Star", category: "hearts"},
  {name: "check", glyph: "✅", label: "Check mark", category: "hearts"},
  {name: "hundred", glyph: "💯", label: "Hundred points", category: "hearts"},
  {name: "warning", glyph: "⚠️", label: "Warning", category: "hearts"},
  {name: "exclamation", glyph: "❗", label: "Exclamation", category: "hearts"},
  {name: "question", glyph: "❓", label: "Question", category: "hearts"},
  {name: "bulb", glyph: "💡", label: "Light bulb", category: "hearts"},
  {name: "lock", glyph: "🔒", label: "Lock", category: "hearts"},
  {name: "key", glyph: "🔑", label: "Key", category: "hearts"},
  {name: "link", glyph: "🔗", label: "Link", category: "hearts"},
  {name: "infinity", glyph: "♾️", label: "Infinity", category: "hearts"},
  {name: "hooray", glyph: "🎉", label: "Hooray", category: "celebrations"},
  {name: "fire", glyph: "🔥", label: "Fire", category: "celebrations"},
  {name: "rocket", glyph: "🚀", label: "Rocket", category: "celebrations"},
  {name: "confetti-ball", glyph: "🎊", label: "Confetti ball", category: "celebrations"},
  {name: "balloon", glyph: "🎈", label: "Balloon", category: "celebrations"},
  {name: "gift", glyph: "🎁", label: "Gift", category: "celebrations"},
  {name: "trophy", glyph: "🏆", label: "Trophy", category: "celebrations"},
  {name: "crown", glyph: "👑", label: "Crown", category: "celebrations"},
  {name: "computer", glyph: "💻", label: "Computer", category: "celebrations"},
  {name: "books", glyph: "📚", label: "Books", category: "celebrations"},
  {name: "memo", glyph: "📝", label: "Memo", category: "celebrations"},
  {name: "chart", glyph: "📈", label: "Chart increasing", category: "celebrations"},
  {name: "package", glyph: "📦", label: "Package", category: "celebrations"},
  {name: "coffee", glyph: "☕", label: "Coffee", category: "celebrations"},
  {name: "music", glyph: "🎵", label: "Music", category: "celebrations"},
  {name: "sun", glyph: "☀️", label: "Sun", category: "nature"},
  {name: "moon", glyph: "🌙", label: "Moon", category: "nature"},
  {name: "cloud", glyph: "☁️", label: "Cloud", category: "nature"},
  {name: "rainbow", glyph: "🌈", label: "Rainbow", category: "nature"},
  {name: "earth", glyph: "🌍", label: "Earth", category: "nature"},
  {name: "tree", glyph: "🌳", label: "Tree", category: "nature"},
  {name: "flower", glyph: "🌸", label: "Flower", category: "nature"},
  {name: "leaf", glyph: "🍃", label: "Leaf", category: "nature"},
  {name: "dog", glyph: "🐶", label: "Dog", category: "nature"},
  {name: "cat", glyph: "🐱", label: "Cat", category: "nature"},
  {name: "butterfly", glyph: "🦋", label: "Butterfly", category: "nature"},
  {name: "pizza", glyph: "🍕", label: "Pizza", category: "nature"},
  {name: "burger", glyph: "🍔", label: "Burger", category: "nature"},
  {name: "tacos", glyph: "🌮", label: "Tacos", category: "nature"},
  {name: "sushi", glyph: "🍣", label: "Sushi", category: "nature"},
  {name: "apple", glyph: "🍎", label: "Apple", category: "nature"},
  {name: "banana", glyph: "🍌", label: "Banana", category: "nature"},
  {name: "avocado", glyph: "🥑", label: "Avocado", category: "nature"},
];

const bare = (s: string) => s.replace(/\uFE0F/g, "");
const BY_GLYPH = new Map(REACTIONS.map((r) => [bare(r.glyph), r]));
const BY_NAME = new Map(REACTIONS.map((r) => [r.name, r]));

/** the server's name for an emoji ChatForm drew, or null when the server doesn't take it */
export function reactionName(emoji: string): string | null {
  return BY_GLYPH.get(bare(emoji))?.name ?? null;
}

/** the emoji for a name the server sent (an unknown name stays a :shortcode:, as ChatForm draws those) */
export function reactionGlyph(name: string): string {
  return BY_NAME.get(name)?.glyph ?? `:${name}:`;
}

/** every emoji the server takes, in the catalog's order */
export const REACTION_GLYPHS: readonly string[] = REACTIONS.map((r) => r.glyph);
