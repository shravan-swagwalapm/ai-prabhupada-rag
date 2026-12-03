/**
 * Scripture name mapping and utilities.
 * Maps abbreviated codes from FAISS metadata to full, devotee-friendly names.
 */

const SCRIPTURE_NAMES: Record<string, string> = {
  bg: "Bhagavad-gita As It Is",
  sb: "Srimad-Bhagavatam",
  cc: "Sri Chaitanya-charitamrita",
  tlc: "Teachings of Lord Chaitanya",
  tlk: "Teachings of Lord Kapila",
  tqk: "Teachings of Queen Kunti",
  nod: "The Nectar of Devotion",
  noi: "The Nectar of Instruction",
  iso: "Sri Isopanisad",
  kb: "Krishna Book",
  lob: "Light of the Bhagavata",
  pop: "The Path of Perfection",
  letters: "Srila Prabhupada's Letters",
};

const SCRIPTURE_SHORT: Record<string, string> = {
  bg: "Bhagavad-gita",
  sb: "Srimad-Bhagavatam",
  cc: "Chaitanya-charitamrita",
  tlc: "Teachings of Lord Chaitanya",
  tlk: "Teachings of Lord Kapila",
  tqk: "Teachings of Queen Kunti",
  nod: "Nectar of Devotion",
  noi: "Nectar of Instruction",
  iso: "Sri Isopanisad",
  kb: "Krishna Book",
  lob: "Light of the Bhagavata",
  pop: "Path of Perfection",
  letters: "Prabhupada's Letters",
};

const SCRIPTURE_ICONS: Record<string, string> = {
  bg: "📖",
  sb: "📜",
  cc: "🙏",
  tlc: "📚",
  tlk: "📚",
  tqk: "📚",
  nod: "🌸",
  noi: "🌸",
  iso: "📿",
  kb: "🦚",
  lob: "🌅",
  pop: "🧘",
  letters: "✉️",
};

/**
 * Get full scripture name from abbreviation.
 * Parses chunk_id for chapter/verse info when available.
 */
export function getScriptureName(code: string, chunkId?: string): string {
  const baseName = SCRIPTURE_NAMES[code.toLowerCase()] || code;

  if (!chunkId) return baseName;

  // Try to extract chapter/verse from chunk_id patterns like "bg_2_47" or "sb_1_2_6"
  const parts = chunkId.split("_");
  if (parts.length < 2) return baseName;

  const codeLC = code.toLowerCase();

  if (codeLC === "bg" && parts.length >= 3) {
    return `${baseName}, Chapter ${parts[1]}, Verse ${parts.slice(2).join(".")}`;
  }

  if (codeLC === "sb" && parts.length >= 4) {
    return `${baseName}, Canto ${parts[1]}, Chapter ${parts[2]}, Verse ${parts.slice(3).join(".")}`;
  }

  if (codeLC === "cc" && parts.length >= 4) {
    const lilas: Record<string, string> = { adi: "Adi-lila", madhya: "Madhya-lila", antya: "Antya-lila" };
    const lila = lilas[parts[1]] || parts[1];
    return `${baseName}, ${lila}, Chapter ${parts[2]}, Text ${parts.slice(3).join(".")}`;
  }

  if (codeLC === "letters" && parts.length >= 2) {
    return `${baseName} (${parts.slice(1).join(" ")})`;
  }

  return baseName;
}

/**
 * Get short scripture name (for compact display).
 */
export function getScriptureShort(code: string): string {
  return SCRIPTURE_SHORT[code.toLowerCase()] || code;
}

/**
 * Get scripture icon emoji.
 */
export function getScriptureIcon(code: string): string {
  return SCRIPTURE_ICONS[code.toLowerCase()] || "📖";
}

/**
 * Get relevance color based on match percentage.
 * Used by SourceDetail and SourceDrawer.
 */
export function getRelevanceColor(pct: number): string {
  if (pct >= 70) return "var(--tulsi)";
  if (pct >= 50) return "var(--gold-dim)";
  return "var(--text-muted)";
}

/**
 * Get SVG/badge color values for a scripture — high-contrast Devotional Light palette.
 * Every text color meets WCAG AA (>= 5:1) against its warm light surface.
 */
export function getScriptureSVGColor(code: string): { fill: string; stroke: string; text: string } {
  const colors: Record<string, { fill: string; stroke: string; text: string }> = {
    bg:      { fill: "#FDF6E3", stroke: "#C9A84C", text: "#7A5B10" },
    sb:      { fill: "#FDF0EC", stroke: "#D47A5B", text: "#9A381B" },
    cc:      { fill: "#FBEFF2", stroke: "#C9758A", text: "#8A2440" },
    nod:     { fill: "#F9EEF6", stroke: "#B878A8", text: "#7B2868" },
    noi:     { fill: "#F4EFFA", stroke: "#9B7EC4", text: "#5B328A" },
    iso:     { fill: "#EEF3FA", stroke: "#6D8EC2", text: "#1A3A6B" },
    kb:      { fill: "#EDF6EB", stroke: "#6AA363", text: "#286022" },
    tlc:     { fill: "#FEF3E7", stroke: "#D99252", text: "#8F470E" },
    tlk:     { fill: "#F2F6E8", stroke: "#83A34E", text: "#435E18" },
    tqk:     { fill: "#EAF5F3", stroke: "#5BA398", text: "#1D6057" },
    lob:     { fill: "#FCF5DF", stroke: "#C8A444", text: "#74570D" },
    pop:     { fill: "#F4F1EC", stroke: "#A89E8E", text: "#4F463B" },
    letters: { fill: "#EDF4FA", stroke: "#6396C4", text: "#1A4D7A" },
  };
  return colors[code.toLowerCase()] || { fill: "#FDF6E3", stroke: "#C9A84C", text: "#7A5B10" };
}
