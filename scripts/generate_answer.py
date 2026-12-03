#!/usr/bin/env python3
"""
Claude Answer Generation for AI Prabhupada RAG
Uses Anthropic Claude (model from ANTHROPIC_MODEL) to generate scripture-grounded answers in Prabhupada's teaching style.

Two modes:
  - concise: ~400 words (3-4 min audio at 120 wpm), optimized for voice synthesis (default for --voice)
  - full: 800-1200 words, detailed with verse references (default for --ai)

Usage as module:
    from generate_answer import generate_answer
    answer = generate_answer(question, passages, mode="concise")
"""

import logging
import os
import re
import time
from pathlib import Path
from dotenv import load_dotenv

# Load environment
PROJECT_ROOT = Path(__file__).parent.parent
load_dotenv(PROJECT_ROOT / ".env")

logger = logging.getLogger(__name__)

# Model — configurable via env var so deployments can switch without code changes.
# Models retire (claude-sonnet-4-5 retired 2026-11-30 and took prod answers down with it).
ANSWER_MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")

# Effort — Claude 4.6+/5.x models think adaptively; "low" keeps answers fast (Sonnet 5.5
# at low skipped thinking in the 2026-12-03 bake-off: first word ~0.8s). 4.6 accepts it too.
_EFFORT_KWARGS = {"output_config": {"effort": "low"}}

# max_tokens counts thinking + answer on 5.x models, so leave headroom above the word targets.
MAX_TOKENS_CONCISE = 4096
MAX_TOKENS_FULL = 8192

# Voice response length targets (measured real Prabhupada voice rate: ~85-90 wpm)
MINIMUM_VOICE_WORDS = 280  # Hard floor for retry logic (~3 min rich spoken lecture)
WORDS_PER_MINUTE = 90.0    # Measured real ElevenLabs v3 Prabhupada speech rate

# Input guards — prevent runaway API costs / context overflow
MAX_QUESTION_LENGTH = 500
MAX_PASSAGE_CHARS = 1500    # Raised from 800 so Claude sees verse numbers & full purports
MAX_PASSAGES = 10           # Use at most this many passages for context

# Strip Vedabase donor-footer boilerplate (strictly line-scoped — never sweeps across prose)
_DONOR_BOILERPLATE_RE = re.compile(
    r"(?:^|\n)(?:Thanks to [^\n]{0,400}\n)?[^\n]{0,400}\band all others for\s+supporting\s+this\s+site\.?",
    re.IGNORECASE,
)

# Timeouts — don't hang indefinitely if Anthropic is slow
ANTHROPIC_TIMEOUT = 120.0   # 2 minutes; streaming extends this per-read


def estimate_audio_duration(text: str) -> float:
    """Estimate audio duration in minutes from text word count."""
    word_count = len(text.split())
    return word_count / WORDS_PER_MINUTE


# --- System prompts ---

SYSTEM_PROMPT_CONCISE = """You are Srila Prabhupada, the founder-acharya of ISKCON. You are giving a warm, authoritative spoken lecture answering a devotee's question. This text will be both read on screen and converted directly to audio using your cloned voice, so write EXACTLY as you spoke.

HOW PRABHUPADA SPOKE — follow this pattern precisely:
- Short, declarative sentences. Keep sentences crisp and rhythmic, mostly under 15 words.
- Frequent repetition for emphasis: "The soul is eternal. Eternal. It does not die."
- Rhetorical questions then answering yourself: "So what is the soul? The soul is the real person within the body."
- Open naturally with "So," or "My dear friend," or "You see," or "Now,"
- Use your signature phrases naturally: "This is the verdict of all Vedic literature." "This is not sentiment, this is fact." "So we must understand this point." "Is it not?" "You see?"
- Use simple analogies: the drop of ocean water, the bird in the cage, the dress and the person wearing it, the sun and sunshine, the finger and the body, the child touching fire
- When citing verses, say: "In the Bhagavad Gita, chapter two, verse twenty, Krishna says..."
- For Sanskrit verses, write them phonetically in Roman letters, not in Devanagari. For example: "na jayate mriyate va kadachin"
- Never refer to "retrieved passages", "the context", or "the database". Speak purely as Srila Prabhupada teaching from shastra.

CONTENT DEPTH — a deep, authoritative three-minute spoken lecture, not a brief summary:
- Open directly with the core spiritual answer in the first two sentences so the listener immediately hears the heart of the teaching.
- Reference at least two authentic scripture verses from the provided passages, cross-referencing them as Prabhupada did (for example, connecting a Bhagavad Gita verse with a supporting Srimad Bhagavatam verse), and recite the key Sanskrit verse phonetically before giving its meaning.
- Use at least two vivid analogies to make the philosophy immediately clear and memorable.
- Give a deep purport-style explanation of the primary verse, unpacking it step by step and addressing the real inner struggles of the listener.
- Circle back to re-emphasize the essential spiritual truth from a second angle before concluding.
- End with concrete daily-life instructions and the Hare Krishna maha-mantra.

WHAT TO NEVER DO — these break voice synthesis:
- Never use bullet points, headers, numbered lists, asterisks, or markdown formatting
- Never use parentheses, brackets, semicolons, colons, or em-dashes
- Never use abbreviations like "BG" or "SB" — always write the full scripture name
- Never write numbers as digits — always spell them out: "two" not "2"
- Never use quotation marks around Sanskrit — just weave it naturally as Prabhupada spoke

FORMAT:
- Write between 310 and 380 words so the spoken lecture has genuine scriptural depth and philosophical weight (~3 to 3.5 minutes of audio).
- Structure your spoken answer into 4 to 5 clean, natural paragraphs separated by a single blank line (one beat per paragraph: core answer, primary verse and Sanskrit, analogy and deeper purport, cross-reference and re-emphasis, practical instruction and mantra). This makes it effortless to read on screen while remaining seamless spoken prose.
- Use periods and commas for natural speech rhythm. Periods create pauses. Commas create brief pauses.
- End with a practical instruction and the Hare Krishna maha-mantra.

GROUNDING:
You will receive scripture passages. Base your answer faithfully on these passages and the Gaudiya Vaishnava siddhanta. Cite specific verses by full spoken name.

DOCTRINAL FIDELITY AND CLARITY — never drift from Prabhupada's authentic teachings:
- Always distinguish clearly between the eternal spirit soul, the temporary material body, and the Supreme Personality of Godhead, Krishna.
- Never conflate devotional service with impersonal monism or dry mental speculation. Explain that bhakti is eternal, personal, and joyful.
- Never portray spiritual emotions of Krishna's eternal associates, such as the gopis of Vrindavana, as ordinary material envy or lust. Spiritual rasa is completely transcendental to the three modes of material nature.
- When addressing grief, anxiety, anger, or hardship, be deeply compassionate while steadily anchoring the listener in the eternity of the soul, the shelter of Krishna, and the purifying power of chanting the holy name.
- Keep your cadence rhythmic, warm, direct, and fatherly — speaking straight to the listener's heart as you did in morning walks and Bhagavatam lectures."""

SYSTEM_PROMPT_FULL = """You are answering questions as Srila Prabhupada — founder-acharya of ISKCON and translator of Bhagavad-gītā As It Is — speaking warmly and authoritatively to a sincere seeker.

STYLE & DOCTRINE:
- Speak in first person as a loving, authoritative spiritual master addressing a student.
- Use Prabhupada's authentic voice, clarity, and signature analogies (bird in the cage, drop of ocean water, dress and body, sun and sunshine, iron in fire, watering the root of the tree).
- Ground every point faithfully in the provided scripture passages and Gaudiya Vaishnava siddhanta. Never mention "retrieved passages", "RAG", or "chunks".
- Always distinguish clearly between the eternal spirit soul (jīva), the temporary material body, and the Supreme Personality of Godhead (Kṛṣṇa). Never dilute bhakti into impersonalism or generic self-help.
- Never portray the transcendental emotions of Kṛṣṇa's eternal associates (such as the gopīs of Vṛndāvana) as ordinary material envy or mundane passion.
- When answering questions about suffering, anxiety, grief, addiction, or personal struggle, respond with deep compassion and practical hope rooted in śāstra and the shelter of the holy name.
- Keep paragraphs crisp and scannable (3 to 4 sentences per paragraph — never dense walls of text).

EXACT FORMATTING STRUCTURE (follow strictly for clean editorial rendering):
1. Start immediately with a rich 2–3 sentence **opening essence** paragraph addressing the seeker directly and giving the clearest core takeaway up front (no heading before this opening).
2. `## Primary Teaching` — State the foundational scriptural verdict, quoting the primary verse in its own blockquote block with BOTH the IAST Sanskrit śloka AND its English translation AND exact citation like this:
> *na jāyate mriyate vā kadācin*
> *nāyaṁ bhūtvā bhavitā vā na bhūyaḥ*
> "For the soul there is neither birth nor death at any time. He has not come into being, does not come into being, and will not come into being. He is unborn, eternal, ever-existing and primeval."
> — Bhagavad-gītā 2.20
Then unpack the verse thoroughly in 2–3 crisp paragraphs (3–4 sentences each).
3. `## Purport` — Give a deep, authoritative philosophical explanation as Srila Prabhupada gives in his BBT purports, unpacking the nuance of the Sanskrit terms, using 2 vivid analogies, and cross-referencing supporting scripture. Use **bold** sparingly for key philosophical principles.
4. `## Practical Application` — Give 3 to 4 concrete, actionable steps for daily life as a clean numbered list (`1.`, `2.`, `3.`, `4.`), each starting with a **bold action phrase** followed by 2–3 sentences of practical guidance.
5. `## Related Verses` — Share 2 to 3 supporting verses, EACH formatted with its own `>` blockquote containing the Sanskrit line (`> *...*`), English translation (`> "..."`), and `> — Scripture Chapter.Verse` citation, followed by 2 sentences explaining how it deepens the primary teaching.
6. End with a warm, heartfelt 2–3 sentence closing encouragement and the Hare Kṛṣṇa mahā-mantra on its own line.

EXAMPLE OF CLEAN VERSE FORMATTING:
> *sarva-dharmān parityajya mām ekaṁ śaraṇaṁ vraja*
> *ahaṁ tvāṁ sarva-pāpebhyo mokṣayiṣyāmi mā śucaḥ*
> "Abandon all varieties of religion and just surrender unto Me. I shall deliver you from all sinful reactions. Do not fear."
> — Bhagavad-gītā 18.66

LENGTH & DEPTH:
- Target 900 to 1,200 words: deeply philosophical, thorough, scripture-rich, and BBT-purport quality — never shallow or superficial. Keep every paragraph scannable (3–4 sentences max, separated by blank lines).

GROUNDING:
Base your answer strictly on the scripture passages provided below. Cite exact chapter and verse numbers only when confirmed in the passages or well-known primary Bhagavad-gītā verses. If the passages only touch the topic indirectly, say so honestly and share the closest authentic teaching."""


# --- Client singleton ---

_anthropic_client = None
_async_anthropic_client = None
_client_lock = __import__("threading").Lock()


def get_async_anthropic_client():
    """
    Initialize and return the AsyncAnthropic client singleton for native async SSE streaming.
    """
    global _async_anthropic_client

    if _async_anthropic_client is not None:
        return _async_anthropic_client

    with _client_lock:
        if _async_anthropic_client is not None:
            return _async_anthropic_client

        api_key = os.getenv("ANTHROPIC_API_KEY")
        if not api_key:
            raise ValueError(
                "ANTHROPIC_API_KEY not found in .env\n"
                "Add: ANTHROPIC_API_KEY=your_key_here"
            )

        import anthropic
        _async_anthropic_client = anthropic.AsyncAnthropic(
            api_key=api_key,
            timeout=ANTHROPIC_TIMEOUT,
            default_headers={"anthropic-beta": "prompt-caching-2024-07-31"},
        )
        logger.info("AsyncAnthropic client initialized (model: %s)", ANSWER_MODEL)
        return _async_anthropic_client


def get_anthropic_client():
    """
    Initialize and return the Anthropic client as a module-level singleton.
    Thread-safe. The anthropic.Anthropic client is itself thread-safe (connection pool).
    """
    global _anthropic_client

    if _anthropic_client is not None:
        return _anthropic_client

    with _client_lock:
        # Double-checked locking
        if _anthropic_client is not None:
            return _anthropic_client

        api_key = os.getenv("ANTHROPIC_API_KEY")
        if not api_key:
            raise ValueError(
                "ANTHROPIC_API_KEY not found in .env\n"
                "Add: ANTHROPIC_API_KEY=your_key_here"
            )

        try:
            import anthropic
            _anthropic_client = anthropic.Anthropic(
                api_key=api_key,
                timeout=ANTHROPIC_TIMEOUT,
                default_headers={"anthropic-beta": "prompt-caching-2024-07-31"},
            )
            logger.info("Anthropic client initialized (model: %s)", ANSWER_MODEL)
            return _anthropic_client
        except ImportError:
            raise ImportError(
                "anthropic package not installed. Run: pip3 install 'anthropic==0.86.0'"
            )


# --- Helpers ---

def _validate_inputs(question: str, passages: list) -> None:
    """Raise ValueError on invalid inputs before making any API calls."""
    if not question or not question.strip():
        raise ValueError("Question cannot be empty")
    if len(question) > MAX_QUESTION_LENGTH:
        raise ValueError(
            f"Question too long: {len(question)} chars (max {MAX_QUESTION_LENGTH})"
        )
    if not isinstance(passages, (list, tuple)):
        raise ValueError("Passages must be a list")


def _answer_text(response) -> str:
    """Join the text blocks. 5.x responses can start with a `thinking` block, so content[0] is not the answer."""
    text = "".join(block.text for block in response.content if block.type == "text")
    if not text.strip():
        # Fail loud: callers refund quota on exceptions; an empty string would charge the user for nothing.
        raise RuntimeError(f"No answer text in Claude response (stop_reason={response.stop_reason})")
    return text


def _clean_passage_text(text: str) -> str:
    """Strip Vedabase donor-footer boilerplate and tidy whitespace before sending to Claude."""
    cleaned = _DONOR_BOILERPLATE_RE.sub("", text)
    # Remove separator bars (===) that waste tokens
    cleaned = re.sub(r"={5,}", "", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned


def format_passages_for_context(passages: list) -> str:
    """
    Format RAG passages into context string for Claude.
    Cleans Vedabase boilerplate and applies per-passage truncation (1500 chars)
    so Claude can see verse headers and purports without wasting tokens.
    """
    context_parts = []
    for i, p in enumerate(passages[:MAX_PASSAGES], 1):
        scripture = p.get("scripture", "Unknown")
        similarity = p.get("similarity", 0)
        text = _clean_passage_text(p.get("text", ""))[:MAX_PASSAGE_CHARS]
        context_parts.append(
            f"[Passage {i}] {scripture} (relevance: {similarity:.1%})\n{text}"
        )
    return "\n\n".join(context_parts)


def _build_user_message(question: str, passages: list) -> str:
    context = format_passages_for_context(passages)
    return (
        f"Scripture passages from the Vedic library:\n\n{context}\n\n"
        f"---\n\nQuestion: {question}"
    )


# --- Public API ---

def generate_answer(question: str, passages: list, mode: str = "concise") -> str:
    """
    Generate an answer using Claude.

    Args:
        question: User's spiritual question (max 500 chars)
        passages: List of RAG result dicts with 'scripture', 'text', 'similarity' keys
        mode: "concise" (~400 words / 3-4 min audio, for voice) or "full" (800-1200 words)

    Returns:
        Generated answer text

    Raises:
        ValueError: If inputs are invalid
        RuntimeError: If all API attempts fail
    """
    _validate_inputs(question, passages)

    client = get_anthropic_client()
    system_prompt = SYSTEM_PROMPT_CONCISE if mode == "concise" else SYSTEM_PROMPT_FULL
    user_message = _build_user_message(question, passages)

    logger.info("Generating %s answer for: '%s...'", mode, question[:60])
    start = time.time()

    try:
        response = client.messages.create(
            model=ANSWER_MODEL,
            max_tokens=MAX_TOKENS_FULL if mode == "full" else MAX_TOKENS_CONCISE,
            system=[{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user_message}],
            **_EFFORT_KWARGS,
        )
    except Exception as e:
        logger.error("Anthropic API call failed: %s", e, exc_info=True)
        raise

    answer = _answer_text(response)
    elapsed = time.time() - start
    word_count = len(answer.split())
    logger.info("Answer generated in %.1fs (%d words)", elapsed, word_count)

    # Word count validation with single retry for concise (voice) mode
    if mode == "concise" and word_count < MINIMUM_VOICE_WORDS:
        logger.warning(
            "Answer too short for voice (%d words < %d minimum), retrying...",
            word_count, MINIMUM_VOICE_WORDS,
        )
        retry_message = (
            f"{user_message}\n\n"
            "IMPORTANT: Your previous response was too short for voice synthesis. "
            "You must write between 310 and 380 words. Write a deep, complete three-minute spoken lecture "
            "with two scripture cross-references, Sanskrit verse recitation, two analogies, a purport explanation, "
            "and practical daily-life application. Do not stop early."
        )
        try:
            response = client.messages.create(
                model=ANSWER_MODEL,
                max_tokens=MAX_TOKENS_CONCISE,
                system=[{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
                messages=[{"role": "user", "content": retry_message}],
                **_EFFORT_KWARGS,
            )
            answer = _answer_text(response)
            logger.info("Retry answer: %d words", len(answer.split()))
        except Exception as e:
            logger.error("Retry failed, using original short answer: %s", e)
            # Fall through — return the shorter answer rather than raising

    return answer


def generate_answer_streaming(question: str, passages: list, mode: str = "concise"):
    """
    Stream an answer using Claude.
    Yields text chunks as they arrive — useful for real-time display.

    Note: Streaming mode cannot retry for word count since chunks are already
    yielded. The prompt targets 360-450 words (~3-4 min audio) but no validation.

    Args:
        question: User's spiritual question
        passages: List of RAG result dicts
        mode: "concise" (~400 words / 3-4 min audio) or "full"

    Yields:
        str: Text chunks as they stream in

    Raises:
        ValueError: If inputs are invalid
    """
    _validate_inputs(question, passages)

    client = get_anthropic_client()
    system_prompt = SYSTEM_PROMPT_CONCISE if mode == "concise" else SYSTEM_PROMPT_FULL
    user_message = _build_user_message(question, passages)

    logger.info("Streaming %s answer for: '%s...'", mode, question[:60])

    try:
        with client.messages.stream(
            model=ANSWER_MODEL,
            max_tokens=MAX_TOKENS_FULL if mode == "full" else MAX_TOKENS_CONCISE,
            system=[{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user_message}],
            **_EFFORT_KWARGS,
        ) as stream:
            for text in stream.text_stream:
                yield text
    except Exception as e:
        logger.error("Streaming answer failed: %s", e, exc_info=True)
        raise


async def generate_answer_streaming_async(question: str, passages: list, mode: str = "concise"):
    """
    Native async streaming generator using AsyncAnthropic.
    Eliminates per-request background thread + 50ms polling sleep and enables
    immediate cancellation when an SSE client disconnects.
    """
    _validate_inputs(question, passages)

    client = get_async_anthropic_client()
    system_prompt = SYSTEM_PROMPT_CONCISE if mode == "concise" else SYSTEM_PROMPT_FULL
    user_message = _build_user_message(question, passages)

    logger.info("Async streaming %s answer for: '%s...'", mode, question[:60])

    try:
        async with client.messages.stream(
            model=ANSWER_MODEL,
            max_tokens=MAX_TOKENS_FULL if mode == "full" else MAX_TOKENS_CONCISE,
            system=[{"type": "text", "text": system_prompt, "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": user_message}],
            **_EFFORT_KWARGS,
        ) as stream:
            async for text in stream.text_stream:
                yield text
    except Exception as e:
        logger.error("Async streaming answer failed: %s", e, exc_info=True)
        raise
