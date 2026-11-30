export type EmojiAnimationKind =
  | "heartbeat"
  | "bounce"
  | "flicker"
  | "wiggle"
  | "shiver"
  | "float";

const EMOJI_GRAPHEME_RE =
  /^(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

function splitGraphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter("pt-BR", { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), (item) => item.segment);
  }
  return Array.from(text);
}

/**
 * Retorna o emoji caso o texto contenha exatamente um único emoji (desconsiderando espaços),
 * ou `null` caso contrário.
 */
export function getSingleEmoji(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const graphemes = splitGraphemes(trimmed);
  if (graphemes.length !== 1) return null;
  const candidate = graphemes[0];
  return EMOJI_GRAPHEME_RE.test(candidate) ? candidate : null;
}

function stripVariant(emoji: string): string {
  return emoji.replace(/\uFE0F/g, "");
}

const HEARTBEAT_EMOJIS = new Set(
  [
    "❤️",
    "🩷",
    "🧡",
    "💛",
    "💚",
    "💙",
    "🩵",
    "💜",
    "🖤",
    "🩶",
    "🤍",
    "🤎",
    "💖",
    "💗",
    "💓",
    "💞",
    "💕",
    "💘",
    "💝",
    "❤️‍🔥",
    "🫶",
    "😍",
    "🥰",
    "😘",
    "😻",
  ].map(stripVariant),
);

const BOUNCE_EMOJIS = new Set(
  [
    "😂",
    "🤣",
    "🥳",
    "🎉",
    "🎊",
    "🤩",
    "😆",
    "😄",
    "😁",
    "🙌",
    "👏",
    "🏆",
    "🎈",
    "🎂",
    "🍾",
    "🥂",
    "💃",
    "🕺",
  ].map(stripVariant),
);

const FLICKER_EMOJIS = new Set(
  ["🔥", "⚡", "💥", "✨", "⭐", "🌟", "💯", "🚀", "💡", "☀️"].map(stripVariant),
);

const WIGGLE_EMOJIS = new Set(
  [
    "👍",
    "👎",
    "👋",
    "🤝",
    "🙏",
    "💪",
    "👌",
    "✌️",
    "🤞",
    "🫡",
    "👀",
    "🤙",
    "🤘",
    "🫶",
    "😉",
    "😜",
    "🤪",
  ].map(stripVariant),
);

const SHIVER_EMOJIS = new Set(
  ["😢", "😭", "🥺", "😱", "🤯", "😡", "🤬", "🥶", "😰", "😨", "😤", "💔"].map(stripVariant),
);

export function getEmojiAnimationKind(emoji: string): EmojiAnimationKind {
  // Remove modificadores de tom de pele e variation selectors para casar a base do emoji
  const base = stripVariant(emoji).replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
  if (HEARTBEAT_EMOJIS.has(base)) return "heartbeat";
  if (BOUNCE_EMOJIS.has(base)) return "bounce";
  if (FLICKER_EMOJIS.has(base)) return "flicker";
  if (WIGGLE_EMOJIS.has(base)) return "wiggle";
  if (SHIVER_EMOJIS.has(base)) return "shiver";
  return "float";
}
