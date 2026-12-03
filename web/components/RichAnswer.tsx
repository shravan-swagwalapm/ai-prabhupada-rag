"use client";

import React, { useMemo } from "react";

interface Props {
  text: string;
  mode?: "text" | "voice";
  isStreaming?: boolean;
}

// ─── Sanskrit Detection (Two-Tier) ───────────────────────────────

const SANSKRIT_EXCLUSIVE = new Set([
  "shreyan", "svanushthitat", "nidhanam", "shreyah", "bhayavahah",
  "vigunah", "evadhikaras", "phaleshu", "kadachana", "phala",
  "sango", "stvakar", "hetur", "asaktah", "samachar", "acharan",
  "ahankara", "buddhi", "manas", "prakriti", "purusha", "shakti",
  "tattva", "vairagya", "viveka", "sattva", "rajas", "tamas",
  "vidya", "avidya", "paramatma", "jivatma", "achintya", "bhedabheda",
  "sambandha", "abhidheya", "prayojana", "svarupa", "vapu", "karmany",
  "karmanah", "dharmo", "dharmat", "dharme", "tvam", "sarvam", "idam",
  "jagat", "aham", "sarva", "papa", "punya", "loka", "kala", "mrityu",
  "janma", "bandha", "mukti", "dasa", "jayate", "mriyate", "kadacin",
  "kadachin", "bhutva", "bhavita", "nityah", "sasvato", "purano",
  "hanyate", "sarire", "dehino", "kaumaram", "yauvanam", "jara",
  "mamaivamso", "sanatanah", "sarva-dharman", "parityajya", "ekam",
  "saranam", "vraja", "man-mana", "mad-bhakto", "namaskuru",
]);

const SANSKRIT_COMMON = new Set([
  "krishna", "rama", "vishnu", "narayana", "govinda", "madhava", "hare",
  "shiva", "durga", "lakshmi", "radha", "chaitanya", "nityananda",
  "sri", "srila", "swami", "goswami", "prabhupada", "acharya",
  "bhagavad", "bhagavatam", "upanisad", "upanishad", "purana", "veda",
  "vedanta", "sutra", "mantra", "sloka", "shloka", "gita",
  "dharma", "karma", "yoga", "atma", "atman", "brahma", "brahman",
  "bhakti", "jnana", "guna", "gunas", "maya", "samsara", "moksha",
  "nirvana", "guru", "deva", "asura", "avatara", "lila", "prema",
  "seva", "nama", "rupa", "rasa", "bhava", "jiva", "shastra", "sastra",
]);

const ALL_SANSKRIT = new Set([...SANSKRIT_EXCLUSIVE, ...SANSKRIT_COMMON]);

const ENGLISH_FUNCTION_WORDS = new Set([
  "i", "am", "me", "us", "yes", "let",
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "in", "of", "to", "for", "with", "on", "at", "by", "from", "as",
  "this", "that", "these", "those", "it", "its", "he", "she", "they",
  "we", "you", "his", "her", "their", "our", "your", "my",
  "and", "but", "or", "so", "if", "then", "than", "not", "no",
  "do", "does", "did", "has", "have", "had", "will", "would", "can",
  "could", "should", "may", "might", "must", "about", "also", "very",
  "just", "even", "now", "how", "what", "when", "where", "who", "which",
  "there", "here", "because", "through", "after", "before", "between",
  "all", "each", "every", "any", "some", "most", "other", "into",
  "only", "over", "such", "like", "more", "up", "out",
  "one", "two", "three", "four", "five", "gives", "says", "answer",
  "chapter", "verse", "explains", "according", "means", "lord", "soul",
  "body", "life", "world", "student", "material", "spiritual",
]);

const SANSKRIT_ENDINGS = /(?:am|ah|ena|asya|anam|aya|anti|ati|eti|isu|esu|anah|atah|avah|itah)$/i;
const DIACRITICAL_REGEX = /[āīūṛṝḷḹēōṃṁḥśṣṇṭḍñ]/;

/** Match inline scripture references like "Bhagavad-gītā 2.20", "Bhagavad-gita (3.19)", "SB 1.2.6", "Bg. 18.61" */
const INLINE_SCRIPTURE_REF_RE =
  /((?:(?:Śrīmad|Srimad|Śrī|Sri)\s+)?(?:Bhagavad[- ]?g[īi]t[āa]|Bh[āa]gavatam|Caitanya[- ]?carit[āa]m[ṛr]ta|Chaitanya[- ]?charitamrita|[ĪI][śs]opani[ṣs]ad|BG|Bg\.|SB|ŚB|CC)\s*\(?\d+(?:\.\d+){1,2}(?:[-–]\d+)?\)?)/g;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[*_`.,;:!?"'"'\u201c\u201d\u2018\u2019()[\]{}—–/-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function countExclusive(words: string[]): number {
  let count = 0;
  for (const w of words) {
    if (SANSKRIT_EXCLUSIVE.has(w) || (w.length >= 4 && SANSKRIT_ENDINGS.test(w))) count++;
  }
  return count;
}

function countCommon(words: string[]): number {
  let count = 0;
  for (const w of words) {
    if (SANSKRIT_COMMON.has(w)) count++;
  }
  return count;
}

function countEnglish(words: string[]): number {
  let count = 0;
  for (const w of words) {
    if (ENGLISH_FUNCTION_WORDS.has(w)) count++;
  }
  return count;
}

function countSanskritWords(text: string): number {
  const words = tokenize(text);
  let count = 0;
  for (const w of words) {
    if (ALL_SANSKRIT.has(w) || (w.length >= 4 && SANSKRIT_ENDINGS.test(w)) || DIACRITICAL_REGEX.test(w)) count++;
  }
  return count;
}

/**
 * Strip leading/trailing italic asterisks and outer quote marks from a verse line
 * (handles "*na jāyate*", multi-line "*line1\nline2*", and '*"tasmad asaktah..."*').
 */
function stripOuterItalics(line: string): string {
  let t = line.trim();
  if (t.startsWith("*") && !t.startsWith("**")) {
    t = t.slice(1).trim();
  }
  if (t.endsWith("*") && !t.endsWith("**")) {
    t = t.slice(0, -1).trim();
  }
  return t;
}

/** True if a line is explicitly italicized as a Sanskrit śloka (e.g., "*na jāyate...*" or '*"tasmad..."*'). */
function isItalicSanskritLine(rawLine: string): boolean {
  const t = rawLine.trim();
  const hasItalicMarker = (t.startsWith("*") && !t.startsWith("**")) || (t.endsWith("*") && !t.endsWith("**"));
  if (!hasItalicMarker) return false;
  const cleaned = stripOuterItalics(t).replace(/^[""\u201c]|[""\u201d]$/g, "").trim();
  if (cleaned.length < 12) return false;
  const words = tokenize(cleaned);
  if (words.length < 3) return false;
  // Explicit italic line inside blockquote or standalone with <= 1 English function word is Sanskrit
  return countEnglish(words) <= 1;
}

/**
 * Detect if a standalone line is a Sanskrit verse transliteration.
 * Checks English function-word ratio EVEN when IAST diacriticals appear,
 * preventing English prose mentioning "Kṛṣṇa" or "Bhagavad-gītā" from becoming verse blocks.
 */
function isSanskritVerse(line: string): boolean {
  const trimmed = stripOuterItalics(line);
  if (!trimmed || trimmed.length < 10 || trimmed.length > 260) return false;

  const words = tokenize(trimmed);
  const wordCount = words.length;
  if (wordCount === 0) return false;

  const englishWords = countEnglish(words);
  const hasDiacriticals = DIACRITICAL_REGEX.test(trimmed);

  // Strong negative guard: real Sanskrit transliteration never contains multiple English function words
  if (englishWords >= 2) return false;
  if (englishWords >= 1 && wordCount > 6) return false;

  if (hasDiacriticals) {
    // At least 2 words with diacriticals or pure Sanskrit line with 0 English words
    const diacriticWords = trimmed.split(/\s+/).filter((w) => DIACRITICAL_REGEX.test(w)).length;
    if (englishWords === 0 && (diacriticWords >= 2 || wordCount >= 3)) return true;
    return false;
  }

  const exclusiveCount = countExclusive(words);
  const commonCount = countCommon(words);
  const totalSanskrit = exclusiveCount + commonCount;

  if (exclusiveCount >= 2 && englishWords === 0) return true;
  if (exclusiveCount >= 1 && totalSanskrit >= 3 && wordCount <= 12 && englishWords === 0) return true;
  if (englishWords === 0 && totalSanskrit >= 3 && wordCount <= 10) return true;
  if (englishWords === 0 && wordCount <= 12 && totalSanskrit / wordCount > 0.7) return true;

  return false;
}

/**
 * Detect if a standalone line is a verse citation / reference (e.g., "— Bhagavad-gītā 2.20").
 */
function isVerseReference(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length > 100) return false;
  return /^(?:—|–|-)\s*(?:Bhagavad|Srimad|Śrīmad|Sri |Śrī |Caitanya|Chaitanya|Nectar of|Īśopaniṣad|Isopanisad|Brahma[- ]?sa[ṁm]hit[āa]|Śikṣāṣṭaka|Siksastaka|Upani[ṣs]ad|Teachings of|BG|Bg\.|SB|ŚB|CC|ISO|NOD|NOI|TLK|TQK|POP|LOB|KB)/i.test(trimmed)
    || /^(?:Bhagavad[- ]?g[īi]t[āa]|Srimad|Śrīmad|Nectar of (?:Devotion|Instruction)|Īśopaniṣad|Isopanisad|Brahma[- ]?sa[ṁm]hit[āa]|BG|Bg\.|SB|ŚB|CC)\s+\d+(?:\.\d+)*$/i.test(trimmed);
}

/**
 * Detect if a line is a quoted English translation immediately following a verse.
 */
function isTranslation(line: string, prevBlock: Block | undefined): boolean {
  if (!prevBlock || (prevBlock.type !== "verse" && prevBlock.type !== "quote")) return false;
  const trimmed = line.trim().replace(/^\*\*|\*\*$/g, "").trim();

  if (trimmed.startsWith('"') || trimmed.startsWith("\u201c")) {
    const words = tokenize(trimmed);
    return countEnglish(words) >= 2;
  }
  return false;
}

// ─── Block Parser ─────────────────────────────────────────────────

type Block =
  | { type: "h1"; text: string }
  | { type: "h2"; text: string }
  | { type: "h3"; text: string }
  | { type: "verse"; text: string }
  | { type: "translation"; text: string }
  | { type: "verse-ref"; text: string }
  | { type: "quote"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "mantra"; text: string }
  | { type: "bullet-list"; items: string[] }
  | { type: "numbered-list"; items: string[] }
  | { type: "verse-card"; lines: string[]; translation?: string; ref?: string };

const MANTRA_RE = /Hare\s+K[ṛr][ṣs][ṇn]a(?:[,/\s]+Hare\s+K[ṛr][ṣs][ṇn]a)?(?:[,/\s]+K[ṛr][ṣs][ṇn]a\s+K[ṛr][ṣs][ṇn]a)?(?:[,/\s]+Hare\s+Hare)(?:[,/\s]+Hare\s+R[āa]ma[,/\s]+Hare\s+R[āa]ma[,/\s]+R[āa]ma\s+R[āa]ma[,/\s]+Hare\s+Hare)?/i;

/** Only classify as a standalone mantra card if non-mantra text on the line is short (<= 25 chars). */
function isStandaloneMantra(line: string): boolean {
  const cleaned = stripOuterItalics(line);
  if (!/Hare\s+K[ṛr][ṣs][ṇn]a.*Hare\s+K[ṛr][ṣs][ṇn]a.*K[ṛr][ṣs][ṇn]a\s+K[ṛr][ṣs][ṇn]a.*Hare\s+Hare/i.test(cleaned)) {
    return false;
  }
  const residue = cleaned.replace(MANTRA_RE, "").replace(/[\s.,;:!?"'"'\u201c\u201d()—–/-]/g, "");
  return residue.length <= 25;
}

function parseBlocks(text: string): Block[] {
  // Ensure inline markdown headers start on their own lines
  const preprocessed = text.replace(/([^\n#])(#{1,3} )/g, "$1\n$2");
  const lines = preprocessed.split("\n");
  const blocks: Block[] = [];
  let currentParagraph: string[] = [];
  let currentBullets: string[] = [];
  let currentNumbered: string[] = [];

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      const joined = currentParagraph.join(" ").trim();
      if (joined) blocks.push({ type: "paragraph", text: joined });
      currentParagraph = [];
    }
  };

  const flushBullets = () => {
    if (currentBullets.length > 0) {
      blocks.push({ type: "bullet-list", items: [...currentBullets] });
      currentBullets = [];
    }
  };

  const flushNumbered = () => {
    if (currentNumbered.length > 0) {
      blocks.push({ type: "numbered-list", items: [...currentNumbered] });
      currentNumbered = [];
    }
  };

  const flushAll = () => {
    flushParagraph();
    flushBullets();
    flushNumbered();
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flushAll();
      continue;
    }

    // Horizontal rules
    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushAll();
      continue;
    }

    // Blockquote lines (> text)
    if (trimmed.startsWith(">")) {
      flushAll();
      const inner = trimmed.replace(/^>\s*/, "").trim();
      if (!inner) continue;
      if (isVerseReference(inner)) {
        blocks.push({ type: "verse-ref", text: inner.replace(/^[—–-]\s*/, "") });
      } else if (isItalicSanskritLine(inner) || isSanskritVerse(inner)) {
        const cleanedVerse = stripOuterItalics(inner).replace(/^[""\u201c]|[""\u201d]$/g, "").trim();
        blocks.push({ type: "verse", text: cleanedVerse });
      } else {
        blocks.push({
          type: "translation",
          text: inner.replace(/^\*\*|\*\*$/g, "").replace(/^[""\u201c]|[""\u201d]$/g, "").trim(),
        });
      }
      continue;
    }

    // Numbered list items (1. or 1))
    const numberedMatch = trimmed.match(/^\d+[.)]\s+(.+)/);
    if (numberedMatch) {
      flushParagraph();
      flushBullets();
      currentNumbered.push(numberedMatch[1]);
      continue;
    } else if (currentNumbered.length > 0) {
      flushNumbered();
    }

    // Unordered bullet items (-, *, •) — avoid matching *italic verse* lines
    const bulletMatch = trimmed.match(/^[-•]\s+(.+)/) || (trimmed.startsWith("* ") ? [trimmed, trimmed.slice(2)] : null);
    if (bulletMatch) {
      flushParagraph();
      flushNumbered();
      currentBullets.push(bulletMatch[1]);
      continue;
    } else if (currentBullets.length > 0) {
      flushBullets();
    }

    // Markdown headers
    if (trimmed.startsWith("### ")) {
      flushAll();
      blocks.push({ type: "h3", text: trimmed.slice(4).trim() });
      continue;
    }
    if (trimmed.startsWith("## ")) {
      flushAll();
      blocks.push({ type: "h2", text: trimmed.slice(3).trim() });
      continue;
    }
    if (trimmed.startsWith("# ")) {
      flushAll();
      blocks.push({ type: "h1", text: trimmed.slice(2).trim() });
      continue;
    }

    // Hare Krishna maha-mantra (standalone only — never hijack instructional paragraphs)
    if (isStandaloneMantra(trimmed)) {
      flushAll();
      blocks.push({ type: "mantra", text: stripOuterItalics(trimmed) });
      continue;
    }

    // Verse reference line
    if (isVerseReference(trimmed)) {
      flushAll();
      blocks.push({ type: "verse-ref", text: trimmed.replace(/^[—–-]\s*/, "") });
      continue;
    }

    // Translation right after a verse
    const lastBlock = blocks[blocks.length - 1];
    if (isTranslation(trimmed, lastBlock)) {
      flushAll();
      const cleanText = trimmed
        .replace(/^\*\*|\*\*$/g, "")
        .replace(/^[""\u201c]|[""\u201d]$/g, "")
        .trim();
      blocks.push({ type: "translation", text: cleanText });
      continue;
    }

    // Quoted Sanskrit verse
    if ((trimmed.startsWith('"') || trimmed.startsWith("\u201c")) && isSanskritVerse(trimmed)) {
      flushAll();
      blocks.push({ type: "quote", text: trimmed.replace(/^[""\u201c]|[""\u201d]$/g, "") });
      continue;
    }

    // Standalone Sanskrit verse line (handles italic *sanskrit* and *"sanskrit"* too)
    if (isItalicSanskritLine(trimmed) || isSanskritVerse(trimmed)) {
      flushAll();
      const cleanedVerse = stripOuterItalics(trimmed).replace(/^[""\u201c]|[""\u201d]$/g, "").trim();
      blocks.push({ type: "verse", text: cleanedVerse });
      continue;
    }

    currentParagraph.push(trimmed);
  }

  flushAll();
  return mergeVerseCards(blocks);
}

/**
 * Merge consecutive verse, translation, verse-ref, and quote blocks into unified verse cards.
 */
function mergeVerseCards(blocks: Block[]): Block[] {
  const merged: Block[] = [];
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];

    if (block.type === "verse" || block.type === "quote") {
      const lines: string[] = [block.text.replace(/^[""\u201c]|[""\u201d]$/g, "").trim()];
      let translation: string | undefined;
      let ref: string | undefined;
      i++;

      while (i < blocks.length) {
        const next = blocks[i];
        if (next.type === "verse" || next.type === "quote") {
          lines.push(next.text.replace(/^[""\u201c]|[""\u201d]$/g, "").trim());
          i++;
        } else if (next.type === "translation") {
          // Concatenate multi-line blockquote translations into the same verse card
          translation = translation ? `${translation} ${next.text}` : next.text;
          i++;
        } else if (next.type === "verse-ref" && !ref) {
          ref = next.text;
          i++;
        } else {
          break;
        }
      }

      merged.push({ type: "verse-card", lines, translation, ref });
      continue;
    }

    if (block.type === "translation") {
      let ref: string | undefined;
      if (i + 1 < blocks.length && blocks[i + 1].type === "verse-ref") {
        ref = (blocks[i + 1] as { type: "verse-ref"; text: string }).text;
        i += 2;
      } else {
        i++;
      }
      merged.push({ type: "verse-card", lines: [], translation: block.text, ref });
      continue;
    }

    if (block.type === "verse-ref") {
      merged.push({ type: "verse-card", lines: [], ref: block.text });
      i++;
      continue;
    }

    merged.push(block);
    i++;
  }

  return merged;
}

// ─── Voice Mode Splitter ──────────────────────────────────────────

/**
 * Format voice-mode prose into airy, scannable paragraphs & verse/mantra cards.
 * Always runs mergeVerseCards() so detected Sanskrit verses never disappear.
 */
function splitVoiceText(text: string): Block[] {
  // If the text already has paragraph breaks or markdown structure, parse cleanly
  if (text.includes("\n\n") || text.includes("# ") || text.includes("\n- ") || text.includes("\n> ")) {
    return parseBlocks(text);
  }

  // Fallback for legacy single-paragraph voice answers: group 3 sentences per paragraph
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [text];
  const blocks: Block[] = [];
  const SENTENCES_PER_PARAGRAPH = 3;

  let i = 0;
  while (i < sentences.length) {
    const sentence = sentences[i].trim();
    if (!sentence) {
      i++;
      continue;
    }

    if (isStandaloneMantra(sentence)) {
      blocks.push({ type: "mantra", text: stripOuterItalics(sentence) });
      i++;
      continue;
    }

    if (isSanskritVerse(sentence)) {
      blocks.push({ type: "verse", text: stripOuterItalics(sentence) });
      i++;
      continue;
    }

    // Collect up to 3 prose sentences, stopping early if a mantra/verse appears
    const group: string[] = [sentence];
    let step = 1;
    while (step < SENTENCES_PER_PARAGRAPH && i + step < sentences.length) {
      const next = sentences[i + step].trim();
      if (!next) {
        step++;
        continue;
      }
      if (isStandaloneMantra(next) || isSanskritVerse(next)) break;
      group.push(next);
      step++;
    }
    blocks.push({ type: "paragraph", text: group.join(" ") });
    i += step;
  }

  return mergeVerseCards(blocks);
}

// ─── Inline Formatting (Bold, Italic, Scripture Chips, Sanskrit) ──

function renderPlainWithRefsAndSanskrit(text: string): React.ReactNode {
  // First split inline scripture references into subtle badges
  const refParts = text.split(INLINE_SCRIPTURE_REF_RE);
  if (refParts.length === 1) {
    return highlightSanskrit(text);
  }

  return refParts.map((part, idx) => {
    if (!part) return null;
    // Odd indices are captured scripture references
    if (idx % 2 === 1) {
      return (
        <span key={idx} className="scripture-chip">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{highlightSanskrit(part)}</React.Fragment>;
  });
}

function renderInlineText(text: string, allowRefChips = true): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let key = 0;
  const segments = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);

  for (const seg of segments) {
    if (!seg) continue;

    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
      const inner = seg.slice(2, -2);
      parts.push(
        <strong key={key++} className="font-semibold" style={{ color: "var(--text-primary)" }}>
          {inner}
        </strong>
      );
      continue;
    }

    if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) {
      const inner = seg.slice(1, -1);
      const isSanskritTerm = DIACRITICAL_REGEX.test(inner) || countSanskritWords(inner) >= 1;
      parts.push(
        <em
          key={key++}
          className={isSanskritTerm ? "italic font-serif font-medium" : "italic"}
          style={{ color: isSanskritTerm ? "var(--sanskrit-ink)" : "var(--text-primary)" }}
        >
          {inner}
        </em>
      );
      continue;
    }

    parts.push(
      <React.Fragment key={key++}>
        {allowRefChips ? renderPlainWithRefsAndSanskrit(seg) : highlightSanskrit(seg)}
      </React.Fragment>
    );
  }

  return parts.length > 0 ? parts : text;
}

function highlightSanskrit(text: string): React.ReactNode {
  const words = text.split(/(\s+)/);
  const result: React.ReactNode[] = [];
  let sanskritRun: string[] = [];
  let normalRun: string[] = [];
  let key = 0;

  const flushNormal = () => {
    if (normalRun.length > 0) {
      result.push(<span key={key++}>{normalRun.join("")}</span>);
      normalRun = [];
    }
  };

  const flushSanskrit = () => {
    if (sanskritRun.length > 0) {
      const joined = sanskritRun.join("");
      const sanskritWordCount = countSanskritWords(joined);
      if (sanskritWordCount >= 2) {
        flushNormal();
        result.push(
          <span key={key++} style={{ color: "var(--sanskrit-ink)" }} className="italic font-serif font-medium">
            {joined}
          </span>
        );
      } else {
        normalRun.push(...sanskritRun);
      }
      sanskritRun = [];
    }
  };

  for (const token of words) {
    if (/^\s+$/.test(token)) {
      if (sanskritRun.length > 0) sanskritRun.push(token);
      else normalRun.push(token);
      continue;
    }

    const clean = token.replace(/[.,;:!?"'"'\u201c\u201d()[\]{}]/g, "").toLowerCase();
    const isSanskrit =
      ALL_SANSKRIT.has(clean) || (clean.length >= 4 && SANSKRIT_ENDINGS.test(clean)) || DIACRITICAL_REGEX.test(token);

    if (isSanskrit) {
      sanskritRun.push(token);
    } else {
      flushSanskrit();
      normalRun.push(token);
    }
  }

  flushSanskrit();
  flushNormal();

  return result.length > 0 ? result : text;
}

// ─── Component ────────────────────────────────────────────────────

export default function RichAnswer({ text, mode = "text", isStreaming }: Props) {
  const blocks = useMemo(() => {
    if (!text) return [];
    if (mode === "voice") return splitVoiceText(text);
    // Guard against legacy single-paragraph cached blobs with no line breaks or markdown headers:
    // automatically format into readable paragraphs instead of a 20-line wall of text!
    if (!text.includes("\n\n") && !text.includes("# ") && text.length > 420) {
      return splitVoiceText(text);
    }
    return parseBlocks(text);
  }, [text, mode]);

  if (!text && !isStreaming) return null;

  // Treat the opening paragraph as an Essence callout when the answer has structured sections
  const hasSectionHeadings = blocks.some((b) => b.type === "h2" || b.type === "h1");

  return (
    <div className={`rich-answer space-y-5 ${isStreaming ? "streaming-cursor" : ""}`}>
      {blocks.map((block, i) => {
        switch (block.type) {
          case "h1":
            return (
              <h2
                key={i}
                className="font-serif font-bold text-[1.5rem] leading-snug pt-3 pb-2"
                style={{
                  color: "var(--text-primary)",
                  borderBottom: "1px solid var(--glass-border)",
                  letterSpacing: "-0.015em",
                }}
              >
                {renderInlineText(block.text, false)}
              </h2>
            );

          case "h2":
            return (
              <h3
                key={i}
                className="font-serif font-bold text-[1.3rem] leading-snug pt-5 pb-1 flex items-center gap-3"
                style={{ color: "var(--text-primary)", letterSpacing: "-0.015em" }}
              >
                <span
                  className="w-1 h-6 rounded-full inline-block shrink-0"
                  style={{ background: "linear-gradient(180deg, var(--gold), var(--gold-dim))" }}
                />
                <span>{renderInlineText(block.text, false)}</span>
              </h3>
            );

          case "h3":
            return (
              <h4
                key={i}
                className="font-serif font-semibold text-[1.15rem] leading-snug pt-2"
                style={{ color: "var(--text-primary)" }}
              >
                {renderInlineText(block.text, false)}
              </h4>
            );

          case "verse-card":
            return (
              <blockquote key={i} className="verse-card my-6 px-5 py-4 sm:px-6 sm:py-5">
                <div className="space-y-3">
                  {block.lines.length > 0 && (
                    <div className="space-y-1.5">
                      <p
                        className="text-[0.7rem] font-sans font-bold uppercase tracking-[0.14em]"
                        style={{ color: "var(--gold-dim)" }}
                      >
                        Sanskrit Verse
                      </p>
                      <div className="space-y-1">
                        {block.lines.map((line, j) => (
                          <p
                            key={j}
                            className="font-serif italic text-[1.08rem] leading-relaxed font-medium"
                            style={{ color: "var(--sanskrit-ink)" }}
                          >
                            {j === 0 ? "\u201c" : ""}
                            {line}
                            {j === block.lines.length - 1 ? "\u201d" : ""}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                  {block.translation && (
                    <p
                      className="font-serif text-[1.1rem] leading-relaxed font-medium"
                      style={{
                        color: "var(--text-primary)",
                        borderTop:
                          block.lines.length > 0 ? "1px solid rgba(201,168,76,0.24)" : undefined,
                        paddingTop: block.lines.length > 0 ? "0.75rem" : undefined,
                      }}
                    >
                      &ldquo;{renderInlineText(block.translation, false)}&rdquo;
                    </p>
                  )}
                  {block.ref && (
                    <div className="flex items-center gap-2 pt-0.5">
                      <span
                        className="inline-block px-2.5 py-0.5 rounded-full text-[0.78rem] font-sans font-semibold uppercase tracking-wider"
                        style={{
                          color: "var(--gold-dim)",
                          background: "rgba(201,168,76,0.16)",
                          border: "1px solid rgba(201,168,76,0.32)",
                        }}
                      >
                        {block.ref}
                      </span>
                    </div>
                  )}
                </div>
              </blockquote>
            );

          case "mantra":
            return (
              <div
                key={i}
                className="mantra-block my-6 py-5 px-5 sm:px-8 rounded-xl text-center"
                style={{
                  background:
                    "linear-gradient(135deg, rgba(201,168,76,0.12), rgba(184,68,34,0.06), rgba(201,168,76,0.12))",
                  border: "1px solid rgba(201,168,76,0.32)",
                }}
              >
                <p
                  className="font-serif italic text-[1.18rem] leading-loose tracking-wide font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {renderInlineText(block.text, false)}
                </p>
              </div>
            );

          case "numbered-list":
            return (
              <ol key={i} className="space-y-3.5 my-4">
                {block.items.map((item, j) => (
                  <li key={j} className="flex items-start gap-3.5">
                    <span
                      className="mt-1 w-7 h-7 rounded-full flex items-center justify-center shrink-0 font-serif font-bold text-[0.875rem]"
                      style={{
                        background: "linear-gradient(135deg, rgba(201,168,76,0.22), rgba(201,168,76,0.1))",
                        border: "1px solid rgba(201,168,76,0.45)",
                        color: "var(--gold-dim)",
                      }}
                    >
                      {j + 1}
                    </span>
                    <span
                      className="font-sans text-[1.0625rem] leading-[1.78] flex-1"
                      style={{ color: "var(--text-body)" }}
                    >
                      {renderInlineText(item)}
                    </span>
                  </li>
                ))}
              </ol>
            );

          case "bullet-list":
            return (
              <ul key={i} className="space-y-2.5 pl-1 my-3">
                {block.items.map((item, j) => (
                  <li key={j} className="flex items-start gap-3">
                    <span
                      className="mt-[0.7rem] w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: "var(--gold-dim)" }}
                    />
                    <span
                      className="font-sans text-[1.0625rem] leading-[1.78] flex-1"
                      style={{ color: "var(--text-body)" }}
                    >
                      {renderInlineText(item)}
                    </span>
                  </li>
                ))}
              </ul>
            );

          case "paragraph": {
            const isEssenceLead = i === 0 && hasSectionHeadings && mode === "text";
            if (isEssenceLead) {
              return (
                <div key={i} className="essence-callout px-5 py-4 mb-2">
                  <p
                    className="font-serif text-[1.15rem] leading-[1.75] font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {renderInlineText(block.text)}
                  </p>
                </div>
              );
            }
            return (
              <p
                key={i}
                className={
                  mode === "voice"
                    ? "font-serif text-[1.125rem] leading-[1.85]"
                    : "font-sans text-[1.0625rem] leading-[1.8]"
                }
                style={{ color: "var(--text-body)" }}
              >
                {renderInlineText(block.text)}
              </p>
            );
          }

          default:
            return null;
        }
      })}
    </div>
  );
}
