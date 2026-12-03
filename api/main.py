#!/usr/bin/env python3
"""
FastAPI Backend — Prabhupada AI RAG API

Endpoints:
    POST /api/auth/google     — Google Sign-In → JWT
    GET  /api/user            — Current user info + quota
    GET  /api/history         — Paginated question history
    POST /api/waitlist        — Join waitlist for more quota
    POST /api/query           — Ask a question, get scripture results + AI answer + audio
    GET  /api/query/stream    — SSE streaming, word-by-word
    GET  /api/audio/{id}      — Serve generated audio files
    GET  /api/audio/{id}/status — Poll audio status
    GET  /api/health          — Health check

Start:
    cd ~/ai-prabhupada-rag
    uvicorn api.main:app --reload --port 8000
"""
from __future__ import annotations

import collections
import json as json_module
import logging
import os
import re
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Dict, List, Optional

import asyncio
import queue
from fastapi import FastAPI, Depends, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator

from api.auth import verify_google_token, create_jwt
from api.circuit_breaker import CircuitBreaker
from api.database import (
    init_db, upsert_user, get_user, get_quota, decrement_quota, refund_quota,
    save_question, get_history, save_waitlist, reset_quota, find_cached_answer,
)
from api.middleware import get_current_user
from api.models import (
    GoogleAuthRequest, AuthResponse, UserInfo,
    HistoryEntry, HistoryResponse, WaitlistRequest,
)

# ── Logging ──────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("api.main")

# ── Paths & startup ───────────────────────────────────────────────────────────
PROJECT_ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "scripts"))

AUDIO_CACHE_DIR = Path(os.getenv("DATA_DIR", str(PROJECT_ROOT / "data_local"))) / "audio_cache"
AUDIO_CACHE_DIR.mkdir(parents=True, exist_ok=True)

MIN_RELEVANCE_SCORE = float(os.getenv("MIN_RELEVANCE_SCORE", "0.50"))

# ── Global search function (loaded once) ─────────────────────────────────────
_search_func = None
_search_with_embedding_func = None
_faiss_loaded = False

# ── Semantic answer cache ────────────────────────────────────────────────────
_answer_cache = None

# ── FAQ pre-rendered answers (loaded at startup, zero cost) ─────────────────
_faq_data: Dict[str, dict] = {}  # normalized question -> {answer_text, passages}

# ── Circuit breaker for ElevenLabs ───────────────────────────────────────────
_elevenlabs_breaker = CircuitBreaker()

# ── Audio job registry (bounded to prevent unbounded memory growth) ───────────
# audio_id -> {
#   "status": "pending"|"streaming"|"ready"|"error"|"unavailable",
#   "bytes_ready": int,
#   "buffer": Optional[bytearray],   # held ONLY while actively streaming; cleared on ready/error
#   "waiters": list[tuple[asyncio.AbstractEventLoop, asyncio.Event]],
# }
_audio_jobs: Dict[str, dict] = {}
_MAX_AUDIO_JOBS = 500
_audio_jobs_lock = threading.Lock()

# Disk cache cap for AUDIO_CACHE_DIR (prevents Railway volume exhaustion)
_AUDIO_CACHE_MAX_BYTES = int(os.getenv("AUDIO_CACHE_MAX_MB", "500")) * 1024 * 1024
_last_audio_prune_ts = 0.0
_audio_prune_lock = threading.Lock()

# ── Thread pool for voice synthesis (bounded concurrency) ─────────────────────
_voice_executor = ThreadPoolExecutor(max_workers=10, thread_name_prefix="voice")

# ── Rate limiting (simple sliding-window, per client IP) ─────────────────────
_RATE_LIMIT_REQUESTS = int(os.getenv("RATE_LIMIT_REQUESTS", "10"))
_RATE_LIMIT_WINDOW_SECS = int(os.getenv("RATE_LIMIT_WINDOW_SECS", "60"))
_rate_limit_store: Dict[str, collections.deque] = {}
_rate_limit_lock = threading.Lock()
_MAX_RATE_LIMIT_IPS = 10_000

# ── CORS ──────────────────────────────────────────────────────────────────────
_default_origins = "http://localhost:3000,http://localhost:3001,http://localhost:8000"
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv("ALLOWED_ORIGINS", _default_origins).split(",")
    if o.strip()
]


# ── Helpers ───────────────────────────────────────────────────────────────────

def _notify_audio_waiters_locked(job: dict) -> None:
    """Signal all asyncio stream consumers waiting on new bytes/status. Caller must hold _audio_jobs_lock."""
    for loop, event in list(job.get("waiters", ())):
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            pass


def _store_audio_job(audio_id: str, status: str, bytes_ready: int = 0) -> None:
    """Store an audio job, evicting the oldest entry if at capacity."""
    with _audio_jobs_lock:
        if len(_audio_jobs) >= _MAX_AUDIO_JOBS:
            oldest_key = next(iter(_audio_jobs))
            del _audio_jobs[oldest_key]
            logger.debug("Evicted oldest audio job to stay under limit")
        _audio_jobs[audio_id] = {
            "status": status,
            "bytes_ready": bytes_ready,
            "buffer": bytearray() if status in ("pending", "streaming") else None,
            "waiters": [],
        }


def _append_audio_bytes(audio_id: str, chunk: bytes, total_bytes: int) -> None:
    """Append newly synthesized MP3 bytes to the live buffer and wake waiting HTTP streams immediately."""
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is None:
            return
        buf = job.get("buffer")
        if buf is not None:
            buf.extend(chunk)
        job["status"] = "streaming"
        job["bytes_ready"] = total_bytes
        _notify_audio_waiters_locked(job)


def _update_audio_job(audio_id: str, status: str, bytes_ready: int = 0) -> None:
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is not None:
            job["status"] = status
            job["bytes_ready"] = bytes_ready
            # Release in-memory byte buffer once terminal AND no active stream consumers remain
            if status in ("ready", "error", "unavailable") and not job.get("waiters"):
                job["buffer"] = None
            _notify_audio_waiters_locked(job)
        else:
            _audio_jobs[audio_id] = {
                "status": status,
                "bytes_ready": bytes_ready,
                "buffer": bytearray() if status in ("pending", "streaming") else None,
                "waiters": [],
            }


def _get_audio_job(audio_id: str) -> Optional[dict]:
    """Return a shallow metadata copy of the audio job dict, or None if not found."""
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is None:
            return None
        return {"status": job["status"], "bytes_ready": job["bytes_ready"]}


def _read_audio_buffer_slice(audio_id: str, offset: int) -> tuple[str, bytes]:
    """Read any buffered bytes past `offset` and current status atomically."""
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is None:
            return "missing", b""
        buf = job.get("buffer")
        data = bytes(buf[offset:]) if (buf is not None and len(buf) > offset) else b""
        return job["status"], data


def _register_audio_waiter(audio_id: str, loop: asyncio.AbstractEventLoop, event: asyncio.Event) -> bool:
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is None:
            return False
        job["waiters"].append((loop, event))
        return True


def _unregister_audio_waiter(audio_id: str, loop: asyncio.AbstractEventLoop, event: asyncio.Event) -> None:
    with _audio_jobs_lock:
        job = _audio_jobs.get(audio_id)
        if job is None:
            return
        try:
            job["waiters"].remove((loop, event))
        except ValueError:
            pass
        if not job["waiters"] and job["status"] in ("ready", "error", "unavailable"):
            job["buffer"] = None


def _prune_audio_cache_if_needed() -> None:
    """Keep AUDIO_CACHE_DIR under _AUDIO_CACHE_MAX_BYTES by evicting oldest completed MP3s (>1h old)."""
    global _last_audio_prune_ts
    now = time.time()
    if now - _last_audio_prune_ts < 600:  # At most once every 10 minutes
        return
    if not _audio_prune_lock.acquire(blocking=False):
        return
    try:
        _last_audio_prune_ts = now
        mp3_files = []
        total_size = 0
        for p in AUDIO_CACHE_DIR.glob("*.mp3"):
            if p.name.endswith(".partial.mp3"):
                continue
            try:
                st = p.stat()
                total_size += st.st_size
                mp3_files.append((st.st_mtime, st.st_size, p))
            except OSError:
                continue
        if total_size <= _AUDIO_CACHE_MAX_BYTES:
            return
        target = int(_AUDIO_CACHE_MAX_BYTES * 0.85)
        mp3_files.sort(key=lambda item: item[0])  # oldest first
        removed = 0
        for mtime, size, p in mp3_files:
            if total_size <= target:
                break
            if now - mtime < 3600:
                continue  # Never evict recently generated audio
            try:
                p.unlink(missing_ok=True)
                total_size -= size
                removed += 1
            except OSError:
                pass
        if removed:
            logger.info("Pruned %d old cached MP3s (remaining: %.1f MB)", removed, total_size / (1024 * 1024))
    finally:
        _audio_prune_lock.release()


def _is_rate_limited(client_ip: str) -> bool:
    """Return True if the client IP has exceeded the rate limit."""
    now = time.monotonic()
    with _rate_limit_lock:
        if client_ip not in _rate_limit_store:
            _rate_limit_store[client_ip] = collections.deque()

        window = _rate_limit_store[client_ip]
        while window and now - window[0] > _RATE_LIMIT_WINDOW_SECS:
            window.popleft()

        if len(window) >= _RATE_LIMIT_REQUESTS:
            return True

        window.append(now)

        # Hard cap: evict stale first, then oldest-seen if still over limit
        if len(_rate_limit_store) > _MAX_RATE_LIMIT_IPS:
            stale = [
                k for k, v in _rate_limit_store.items()
                if not v or now - v[-1] > _RATE_LIMIT_WINDOW_SECS * 2
            ]
            for k in stale:
                del _rate_limit_store[k]
            # If still over cap after stale eviction, evict oldest-seen IPs
            if len(_rate_limit_store) > _MAX_RATE_LIMIT_IPS:
                by_last_seen = sorted(
                    _rate_limit_store.items(),
                    key=lambda item: item[1][-1] if item[1] else 0,
                )
                evict_count = len(_rate_limit_store) - _MAX_RATE_LIMIT_IPS
                for k, _ in by_last_seen[:evict_count]:
                    del _rate_limit_store[k]

        return False


def load_search() -> None:
    """Load FAISS search function and eagerly load the index at startup."""
    global _search_func, _search_with_embedding_func, _faiss_loaded
    try:
        from search_scriptures_faiss import search_scriptures_faiss as sf
        from search_scriptures_faiss import search_with_embedding as swe
        from search_scriptures_faiss import load_faiss_index
        # Eagerly load the index now — catch format errors at startup, not first query
        index, metadata = load_faiss_index()
        if index is None:
            raise RuntimeError("FAISS index failed to load (returned None)")
        _search_func = sf
        _search_with_embedding_func = swe
        _faiss_loaded = True
        logger.info("FAISS index loaded successfully at startup (%d vectors)", index.ntotal)
    except Exception as e:
        logger.warning("FAISS not available (%s), falling back to brute-force", e)
        try:
            from search_scriptures import search_scriptures_cached as sf
            _search_func = sf
            _faiss_loaded = False
        except Exception as e2:
            logger.error("Could not load any search backend: %s", e2)
            _search_func = None
            _faiss_loaded = False


def _load_faq() -> None:
    """Load pre-rendered FAQ answers from data/faq.json."""
    global _faq_data
    faq_path = PROJECT_ROOT / "data" / "faq.json"
    if not faq_path.exists():
        logger.warning("FAQ file not found at %s — FAQ disabled", faq_path)
        return
    try:
        with open(faq_path) as f:
            entries = json_module.load(f)
        for entry in entries:
            key = entry["question"].strip().lower()
            _faq_data[key] = entry
        logger.info("Loaded %d FAQ entries", len(_faq_data))
    except Exception as e:
        logger.error("Failed to load FAQ: %s", e)


def _init_answer_cache() -> None:
    """Initialize the semantic answer cache at startup."""
    global _answer_cache
    try:
        from api.answer_cache import SemanticAnswerCache
        _answer_cache = SemanticAnswerCache()
        _answer_cache.load()
        logger.info("Semantic answer cache initialized (%d entries)", _answer_cache.size())
    except Exception as e:
        logger.warning("Failed to initialize answer cache: %s", e)
        _answer_cache = None


# ── Lifespan ──────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    _load_faq()
    # Load FAISS in a background thread — LFS downloads can take 5-7 min
    # on Railway. The health endpoint returns 200 immediately so the
    # Railway healthcheck passes while FAISS loads.
    import threading
    def _load_in_background():
        load_search()
        _init_answer_cache()
    bg = threading.Thread(target=_load_in_background, daemon=True)
    bg.start()
    yield
    _voice_executor.shutdown(wait=True, cancel_futures=True)
    logger.info("API server shutting down")


# ── App ───────────────────────────────────────────────────────────────────────

app = FastAPI(
    title="Prabhupada AI RAG API",
    description=(
        "Spiritual question-answering powered by FAISS search, "
        "Claude, and Prabhupada's voice"
    ),
    version="2.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Authorization"],
)


# ── Rate-limiting middleware ───────────────────────────────────────────────────

@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    """Apply rate limiting to expensive query endpoints."""
    if request.url.path in ("/api/query", "/api/query/stream"):
        forwarded = request.headers.get("x-forwarded-for")
        client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "unknown")
        if _is_rate_limited(client_ip):
            logger.warning("Rate limit hit for IP %s on %s", client_ip, request.url.path)
            return JSONResponse(
                status_code=429,
                content={
                    "error": "Rate limit exceeded",
                    "detail": (
                        f"Maximum {_RATE_LIMIT_REQUESTS} requests per "
                        f"{_RATE_LIMIT_WINDOW_SECS}s. Please wait."
                    ),
                },
            )
    response = await call_next(request)
    # Immutable cache headers for hashed Next.js static assets
    if request.url.path.startswith("/_next/static/") and response.status_code == 200:
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response


# ── Request / Response models ─────────────────────────────────────────────────

class QueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    top_k: int = Field(default=5, ge=1, le=20)
    include_ai: bool = True
    include_voice: bool = False

    @field_validator("question")
    @classmethod
    def sanitize_question(cls, v: str) -> str:
        return v.strip()


class PassageResult(BaseModel):
    scripture: str
    text: str
    similarity: float
    chunk_id: str = ""


class QueryResponse(BaseModel):
    question: str
    passages: List[PassageResult]
    ai_answer: Optional[str] = None
    audio_id: Optional[str] = None
    search_method: str = ""
    cached: bool = False
    message: Optional[str] = None


# ── Audio background tasks (standard + sentence-pipelined) ───────────────────

_TTS_ABORT_SENTINEL = object()
_SENTENCE_BOUNDARY_RE = re.compile(r"(?<=[.!?])(?:\s+|\n+)")


class _SentenceChunker:
    """Accumulates streamed LLM tokens and yields natural sentence-aligned TTS chunks.

    Chunk 1 flushes early (~140 chars on first sentence/paragraph boundary) so
    ElevenLabs starts speaking ~1.5-2s after the first Claude token. Subsequent
    chunks flush at ~360 chars to preserve natural multi-sentence prosody.
    """

    def __init__(self, first_min_chars: int = 140, next_min_chars: int = 360) -> None:
        self._buf = ""
        self._first_min = first_min_chars
        self._next_min = next_min_chars
        self._emitted = 0

    def feed(self, token: str) -> List[str]:
        self._buf += token
        out: List[str] = []
        while True:
            threshold = self._first_min if self._emitted == 0 else self._next_min
            # Paragraph break early flush when enough text is buffered
            para_idx = self._buf.find("\n\n")
            if para_idx >= 90 and (self._emitted == 0 or para_idx >= threshold - 80):
                segment = self._buf[:para_idx].strip()
                self._buf = self._buf[para_idx + 2:]
                if segment:
                    out.append(segment)
                    self._emitted += 1
                continue

            if len(self._buf) < threshold:
                break

            # Find the last sentence boundary at or past threshold (or first after threshold)
            split_pos = -1
            for m in _SENTENCE_BOUNDARY_RE.finditer(self._buf):
                if m.start() >= threshold:
                    split_pos = m.end()
                    break
            if split_pos == -1:
                # Don't let buffer grow unbounded if punctuation is missing
                if len(self._buf) >= threshold + 220:
                    last_space = self._buf.rfind(" ", threshold, threshold + 220)
                    split_pos = last_space + 1 if last_space > 0 else threshold + 200
                else:
                    break

            segment = self._buf[:split_pos].strip()
            self._buf = self._buf[split_pos:]
            if segment:
                out.append(segment)
                self._emitted += 1
        return out

    def flush(self) -> Optional[str]:
        rem = self._buf.strip()
        self._buf = ""
        return rem if rem else None


def _has_live_audio(audio_id: Optional[str]) -> bool:
    """Return True if an audio_id has a real MP3 on disk or an active streaming/ready job."""
    if not audio_id:
        return False
    job = _get_audio_job(audio_id)
    if job is not None and job["status"] in ("streaming", "ready"):
        return True
    return (AUDIO_CACHE_DIR / f"{audio_id}.mp3").exists()


def generate_audio_background(
    audio_id: str,
    text: str,
    on_ready=None,
) -> None:
    """Background task: stream voice audio chunks to disk + memory buffer with circuit breaker."""
    if _elevenlabs_breaker.is_open():
        logger.warning("ElevenLabs circuit breaker is OPEN, skipping audio %s", audio_id)
        _update_audio_job(audio_id, "unavailable")
        return

    partial_path = AUDIO_CACHE_DIR / f"{audio_id}.partial.mp3"
    final_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
    bytes_written = 0

    try:
        from voice_synthesizer import synthesize_speech_streaming
        _update_audio_job(audio_id, "streaming", bytes_ready=0)

        with open(partial_path, "wb") as f:
            for chunk in synthesize_speech_streaming(text):
                f.write(chunk)
                f.flush()
                bytes_written += len(chunk)
                _append_audio_bytes(audio_id, chunk, bytes_written)

        partial_path.rename(final_path)
        _update_audio_job(audio_id, "ready", bytes_ready=bytes_written)
        _elevenlabs_breaker.record_success()
        logger.info("Audio ready: %s (%d bytes)", audio_id, bytes_written)
        if on_ready is not None:
            try:
                on_ready()
            except Exception as cb_err:
                logger.warning("Audio on_ready callback failed: %s", cb_err)
        _prune_audio_cache_if_needed()

    except FileNotFoundError as e:
        logger.warning("Voice not configured: %s", e)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)
    except Exception as e:
        logger.error("Audio generation failed for %s: %s", audio_id, e, exc_info=True)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _elevenlabs_breaker.record_failure()
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)


def generate_audio_pipelined(
    audio_id: str,
    text_queue: "queue.Queue",
    abort_event: threading.Event,
    on_ready_holder: Optional[dict] = None,
) -> None:
    """
    Sentence-pipelined voice synthesizer.
    Reads text chunks from `text_queue` WHILE Claude is still streaming, synthesizes
    each chunk sequentially via ElevenLabs (passing `previous_text` for prosody
    continuity), strips secondary ID3v2 headers cleanly even across split TCP reads,
    and pushes bytes directly to waiting HTTP streams with zero polling lag.
    """
    if _elevenlabs_breaker.is_open():
        logger.warning("ElevenLabs circuit breaker is OPEN, skipping pipelined audio %s", audio_id)
        _update_audio_job(audio_id, "unavailable")
        return

    partial_path = AUDIO_CACHE_DIR / f"{audio_id}.partial.mp3"
    final_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
    bytes_written = 0
    chunk_index = 0
    prev_text: Optional[str] = None
    t_start = time.monotonic()

    try:
        from voice_synthesizer import synthesize_speech_streaming, id3v2_header_length

        with open(partial_path, "wb") as f:
            while True:
                if abort_event.is_set():
                    raise _PipelinedAbort("Client disconnected or upstream aborted")
                item = text_queue.get(timeout=150)
                if abort_event.is_set() or item is _TTS_ABORT_SENTINEL:
                    raise _PipelinedAbort("Upstream aborted pipelined TTS")
                if item is None:
                    break
                segment = str(item).strip()
                if not segment:
                    continue

                if chunk_index == 0:
                    _update_audio_job(audio_id, "streaming", bytes_ready=bytes_written)

                # Accumulate leading bytes on chunk 1+ until any split ID3v2 tag is stripped
                strip_pending = chunk_index > 0
                hdr_buf = bytearray()

                for raw_chunk in synthesize_speech_streaming(segment, previous_text=prev_text):
                    if abort_event.is_set():
                        raise _PipelinedAbort("Aborted mid-ElevenLabs stream")

                    if strip_pending:
                        hdr_buf.extend(raw_chunk)
                        hdr_len = id3v2_header_length(bytes(hdr_buf))
                        if hdr_len == -1:
                            continue  # Need more bytes to read 10-byte ID3v2 header
                        if hdr_len > 0 and len(hdr_buf) < hdr_len:
                            continue  # Need more bytes to skip full ID3v2 tag
                        data = bytes(hdr_buf[hdr_len:]) if hdr_len > 0 else bytes(hdr_buf)
                        hdr_buf.clear()
                        strip_pending = False
                    else:
                        data = raw_chunk

                    if not data:
                        continue
                    f.write(data)
                    f.flush()
                    if bytes_written == 0:
                        logger.info(
                            "Pipelined audio first byte: %s in %.2fs",
                            audio_id, time.monotonic() - t_start,
                        )
                    bytes_written += len(data)
                    _append_audio_bytes(audio_id, data, bytes_written)

                prev_text = segment
                chunk_index += 1

        if bytes_written == 0:
            if partial_path.exists():
                partial_path.unlink(missing_ok=True)
            _update_audio_job(audio_id, "error", bytes_ready=0)
            return

        partial_path.rename(final_path)
        _update_audio_job(audio_id, "ready", bytes_ready=bytes_written)
        _elevenlabs_breaker.record_success()
        logger.info(
            "Pipelined audio ready: %s (%d bytes, %d chunks, %.2fs)",
            audio_id, bytes_written, chunk_index, time.monotonic() - t_start,
        )
        # Only cache voice answers after MP3 is verified on disk (prevents cache poisoning)
        if on_ready_holder and callable(on_ready_holder.get("fn")):
            try:
                on_ready_holder["fn"]()
            except Exception as cb_err:
                logger.warning("Pipelined audio cache callback failed: %s", cb_err)
        _prune_audio_cache_if_needed()

    except _PipelinedAbort as e:
        logger.info("Pipelined audio aborted cleanly for %s: %s", audio_id, e)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)
    except queue.Empty:
        logger.warning("Pipelined audio timed out waiting for LLM chunks (%s)", audio_id)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)
    except FileNotFoundError as e:
        logger.warning("Voice not configured: %s", e)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)
    except Exception as e:
        logger.error("Pipelined audio failed for %s: %s", audio_id, e, exc_info=True)
        if partial_path.exists():
            partial_path.unlink(missing_ok=True)
        _elevenlabs_breaker.record_failure()
        _update_audio_job(audio_id, "error", bytes_ready=bytes_written)


class _PipelinedAbort(Exception):
    """Internal signal for clean cancellation of pipelined TTS without tripping breaker."""
    pass


# ── Auth Endpoints ───────────────────────────────────────────────────────────

@app.post("/api/auth/google", response_model=AuthResponse)
async def auth_google(req: GoogleAuthRequest):
    """Verify Google ID token, create/update user, return JWT + user info."""
    google_info = await asyncio.to_thread(verify_google_token, req.id_token)

    user_id = upsert_user(
        google_id=google_info["sub"],
        email=google_info["email"],
        name=google_info["name"],
        photo_url=google_info.get("picture"),
    )

    token = create_jwt(user_id, google_info["email"])
    user = get_user(user_id)

    return AuthResponse(
        token=token,
        user=UserInfo(
            id=user["id"],
            email=user["email"],
            name=user["name"],
            photo_url=user.get("photo_url"),
            text_quota=user["text_quota"],
            voice_quota=user["voice_quota"],
        ),
    )


@app.get("/api/user", response_model=UserInfo)
async def get_current_user_info(user_id: str = Depends(get_current_user)):
    """Get current user info with fresh quota counts."""
    user = get_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    return UserInfo(
        id=user["id"],
        email=user["email"],
        name=user["name"],
        photo_url=user.get("photo_url"),
        text_quota=user["text_quota"],
        voice_quota=user["voice_quota"],
    )


@app.get("/api/history", response_model=HistoryResponse)
async def get_user_history(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user_id: str = Depends(get_current_user),
):
    """Get paginated question history for the current user."""
    result = get_history(user_id, limit=limit, offset=offset)

    entries = [
        HistoryEntry(
            id=e["id"],
            question=e["question"],
            answer_text=e["answer_text"],
            answer_mode=e["answer_mode"],
            audio_id=e.get("audio_id"),
            passages_json=e.get("passages_json"),
            created_at=e["created_at"],
        )
        for e in result["entries"]
    ]

    return HistoryResponse(entries=entries, total=result["total"])


@app.post("/api/waitlist")
async def join_waitlist(
    req: WaitlistRequest,
    user_id: str = Depends(get_current_user),
):
    """Add email to waitlist for more quota."""
    save_waitlist(req.email, user_id=user_id)
    return {"status": "ok"}


# ── Admin Endpoints ──────────────────────────────────────────────────────────

ADMIN_SECRET = os.getenv("ADMIN_SECRET", "")


class AdminResetRequest(BaseModel):
    email: str = Field(..., min_length=1, max_length=320)
    text_quota: int = Field(default=5, ge=0, le=1000)
    voice_quota: int = Field(default=2, ge=0, le=1000)


@app.post("/api/admin/reset-quota")
async def admin_reset_quota(
    request: Request,
):
    """Reset a user's quota by email. Requires ADMIN_SECRET header."""
    auth = request.headers.get("x-admin-secret", "")
    if not ADMIN_SECRET or auth != ADMIN_SECRET:
        return JSONResponse(status_code=403, content={"detail": "Forbidden"})

    body = await request.json()
    req = AdminResetRequest(**body)

    found = reset_quota(req.email, text_quota=req.text_quota, voice_quota=req.voice_quota)
    if not found:
        return JSONResponse(status_code=404, content={"detail": f"User {req.email} not found"})

    return {"status": "ok", "email": req.email, "text_quota": req.text_quota, "voice_quota": req.voice_quota}


# ── Query Endpoints (with auth + quota) ──────────────────────────────────────

@app.get("/api/health")
async def health_check():
    """Health check. Always returns 200 so Railway healthcheck passes during
    FAISS loading (LFS download can take 5-7 min on first deploy).
    Clients should check 'search_ready' field before querying."""
    ready = _search_func is not None
    runtime_stats = {"faiss_mmap": False, "metadata_backend": "none"}
    if _faiss_loaded:
        try:
            from search_scriptures_faiss import get_search_runtime_stats
            runtime_stats = get_search_runtime_stats()
        except Exception:
            pass
    return {
        "status": "ok" if ready else "starting",
        "faiss_loaded": _faiss_loaded,
        "search_ready": ready,
        "cache_entries": _answer_cache.size() if _answer_cache else 0,
        **runtime_stats,
    }


@app.post("/api/query", response_model=QueryResponse)
async def query_scriptures(
    req: QueryRequest,
    user_id: str = Depends(get_current_user),
):
    """
    Main query endpoint with auth + quota enforcement.

    1. Check quota
    2. Check semantic cache
    3. FAISS search for scripture passages
    4. Claude generates answer
    5. ElevenLabs voice synthesis in background
    6. Decrement quota + save to history
    """
    mode = "voice" if req.include_voice else "text"

    # ── FAQ check (pre-rendered, no quota consumed, no FAISS needed) ─────
    faq_key = req.question.strip().lower()
    faq_entry = _faq_data.get(faq_key)
    if faq_entry and (not req.include_voice or _has_live_audio(faq_entry.get("audio_id"))):
        logger.info("FAQ HIT for user=%s question='%s...'", user_id[:8], req.question[:40])
        passages = [PassageResult(**p) for p in faq_entry["passages"]]
        return QueryResponse(
            question=req.question,
            passages=passages,
            ai_answer=faq_entry["answer_text"],
            audio_id=faq_entry.get("audio_id") if req.include_voice else None,
            search_method="faq",
            cached=True,
        )

    if _search_func is None:
        raise HTTPException(status_code=503, detail="Search backend not ready")

    # Quota check — atomic decrement to prevent TOCTOU race
    quota_ok = decrement_quota(user_id, mode)
    if not quota_ok:
        return JSONResponse(
            status_code=402,
            content={
                "detail": f"Your {mode} quota is exhausted",
                "quota_type": mode,
                "remaining": 0,
            },
        )
    quota_decremented = True

    logger.info(
        "POST /api/query user=%s question='%s...' top_k=%d voice=%s",
        user_id[:8], req.question[:60], req.top_k, req.include_voice,
    )

    # ── Exact-match history cache (zero-cost DB lookup, mode-matched) ────
    cached_answer = find_cached_answer(user_id, req.question, mode=mode)
    if cached_answer and (not req.include_voice or _has_live_audio(cached_answer.get("audio_id"))):
        logger.info("Exact-match cache HIT for user=%s question='%s...'", user_id[:8], req.question[:40])
        refund_quota(user_id, mode)
        try:
            passages = [PassageResult(**p) for p in json_module.loads(cached_answer.get("passages_json") or "[]")]
        except Exception:
            passages = []
        return QueryResponse(
            question=req.question,
            passages=passages,
            ai_answer=cached_answer.get("answer_text"),
            audio_id=cached_answer.get("audio_id"),
            search_method="cache",
            cached=True,
        )

    # Try semantic cache first (if embedding search available)
    if _answer_cache and _search_with_embedding_func:
        try:
            raw_results, embedding = await asyncio.to_thread(
                _search_with_embedding_func, req.question, req.top_k
            )
            cached = _answer_cache.lookup(embedding, mode)
            if cached and (not req.include_voice or _has_live_audio(cached.get("audio_id"))):
                logger.info("Cache HIT for query: '%s...'", req.question[:40])
                passages = [
                    PassageResult(
                        scripture=r.get("scripture", ""),
                        text=r.get("text", ""),
                        similarity=r.get("similarity", 0.0),
                        chunk_id=str(r.get("chunk_id", "")),
                    )
                    for r in raw_results
                ]
                save_question(user_id, req.question, cached["answer_text"], mode,
                              cached.get("audio_id"), cached.get("passages_json", "[]"))
                return QueryResponse(
                    question=req.question,
                    passages=passages,
                    ai_answer=cached["answer_text"],
                    audio_id=cached.get("audio_id"),
                    search_method="faiss",
                    cached=True,
                )
        except Exception as e:
            logger.warning("Cache/embedding search failed, falling back: %s", e)
            raw_results = None
            embedding = None
    else:
        raw_results = None
        embedding = None

    # Standard FAISS search (if not already done via search_with_embedding)
    if raw_results is None:
        try:
            raw_results = await asyncio.to_thread(lambda: list(_search_func(req.question, top_k=req.top_k)))
        except Exception as e:
            logger.error("Search failed: %s", e, exc_info=True)
            refund_quota(user_id, mode)
            raise HTTPException(status_code=500, detail=f"Search failed: {e}")

    passages = [
        PassageResult(
            scripture=r.get("scripture", ""),
            text=r.get("text", ""),
            similarity=r.get("similarity", 0.0),
            chunk_id=str(r.get("chunk_id", "")),
        )
        for r in raw_results
    ]

    # Relevance floor — return early if no passage meets MIN_RELEVANCE_SCORE
    relevant_results = [r for r in raw_results if r.get("similarity", 0) >= MIN_RELEVANCE_SCORE]
    if not relevant_results:
        refund_quota(user_id, mode)  # No answer generated — refund the upfront decrement
        return QueryResponse(
            question=req.question,
            passages=passages,
            ai_answer=None,
            audio_id=None,
            search_method="faiss" if _faiss_loaded else "brute_force",
            message="I could not find a direct teaching on this topic. Try rephrasing with specific scripture terms.",
        )

    ai_answer: Optional[str] = None
    audio_id: Optional[str] = None

    # AI answer
    if req.include_ai and relevant_results:
        try:
            from generate_answer import generate_answer
            answer_mode = "concise" if req.include_voice else "full"
            ai_answer = await asyncio.to_thread(
                generate_answer, req.question, relevant_results, answer_mode
            )
        except Exception as e:
            logger.error("Answer generation failed: %s", e, exc_info=True)
            refund_quota(user_id, mode)  # AI failed — refund the upfront decrement
            raise HTTPException(status_code=500, detail=f"Answer generation failed: {e}")

    # Save history + cache (for voice mode, only populate semantic cache after MP3 is verified ready)
    passages_json = ""
    if ai_answer:
        passages_json = json_module.dumps([
            {"scripture": r.get("scripture", ""), "text": r.get("text", ""),
             "similarity": round(r.get("similarity", 0.0), 4),
             "chunk_id": str(r.get("chunk_id", ""))}
            for r in relevant_results
        ])

    # Voice synthesis (background)
    if req.include_voice and ai_answer and not _elevenlabs_breaker.is_open():
        audio_id = str(uuid.uuid4())
        _store_audio_job(audio_id, "pending")
        on_ready_cache = None
        if _answer_cache and embedding is not None:
            _emb, _q, _ans, _aid, _m, _pj = embedding, req.question, ai_answer, audio_id, mode, passages_json
            on_ready_cache = lambda: _answer_cache.store(_emb, _q, _ans, _aid, _m, _pj)
        _voice_executor.submit(generate_audio_background, audio_id, ai_answer, on_ready_cache)

    if ai_answer:
        save_question(user_id, req.question, ai_answer, mode, audio_id, passages_json)

        # Store text answers in semantic cache immediately; voice answers store in on_ready_cache
        if not req.include_voice and _answer_cache and embedding is not None:
            try:
                _answer_cache.store(embedding, req.question, ai_answer, audio_id, mode, passages_json)
            except Exception as e:
                logger.warning("Failed to store in cache: %s", e)

    return QueryResponse(
        question=req.question,
        passages=passages,
        ai_answer=ai_answer,
        audio_id=audio_id,
        search_method="faiss" if _faiss_loaded else "brute_force",
    )


async def _replay_text_sse(text: str):
    """Stream cached/FAQ text over SSE while strictly preserving paragraph and line structure."""
    paragraphs = text.split("\n\n")
    for pi, para in enumerate(paragraphs):
        if para.strip():
            # Preserve single newlines inside verse/blockquote/list blocks
            if "\n" in para and (
                para.lstrip().startswith((">", "-", "*", "•", "1.", "#"))
                or "\n>" in para
                or "\n*" in para
            ):
                yield f"data: {json_module.dumps({'type': 'answer_chunk', 'data': para})}\n\n"
                await asyncio.sleep(0.015)
            else:
                sentences = re.split(r'(?<=[.!?])[ \t]+', para)
                for si, sentence in enumerate(sentences):
                    if sentence.strip():
                        suffix = " " if si < len(sentences) - 1 else ""
                        yield f"data: {json_module.dumps({'type': 'answer_chunk', 'data': sentence + suffix})}\n\n"
                        await asyncio.sleep(0.012)
        if pi < len(paragraphs) - 1:
            yield f"data: {json_module.dumps({'type': 'answer_chunk', 'data': chr(10) + chr(10)})}\n\n"


@app.get("/api/query/stream")
async def query_stream(
    request: Request,
    question: str = Query(..., min_length=1, max_length=500),
    top_k: int = Query(default=5, ge=1, le=20),
    include_voice: bool = Query(default=False),
    user_id: str = Depends(get_current_user),
):
    """
    Streaming endpoint with auth + quota + semantic cache.
    Streams AI answer word-by-word via SSE and pipelines TTS during generation.
    """
    question = question.strip()
    mode = "voice" if include_voice else "text"

    # ── FAQ check (pre-rendered, no quota consumed, no FAISS needed) ─────
    # Skip text-only FAQ hits when user explicitly asked for Voice mode (unless FAQ has live audio)
    faq_key = question.strip().lower()
    faq_entry = _faq_data.get(faq_key)
    if faq_entry and (not include_voice or _has_live_audio(faq_entry.get("audio_id"))):
        logger.info("FAQ HIT for user=%s question='%s...'", user_id[:8], question[:40])

        async def faq_stream():
            yield f"data: {json_module.dumps({'type': 'passages', 'data': faq_entry['passages']})}\n\n"
            if include_voice and faq_entry.get("audio_id"):
                yield f"data: {json_module.dumps({'type': 'audio_id', 'data': faq_entry['audio_id']})}\n\n"
            async for sse_chunk in _replay_text_sse(faq_entry["answer_text"]):
                yield sse_chunk
            yield f"data: {json_module.dumps({'type': 'done', 'cached': True})}\n\n"

        return StreamingResponse(
            faq_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
        )

    # ── From here on, FAISS is required ──────────────────────────────────
    if _search_func is None:
        raise HTTPException(status_code=503, detail="Search backend not ready")

    # Quota check — atomic decrement to prevent TOCTOU race
    quota_ok = decrement_quota(user_id, mode)
    if not quota_ok:
        return JSONResponse(
            status_code=402,
            content={
                "detail": f"Your {mode} quota is exhausted",
                "quota_type": mode,
                "remaining": 0,
            },
        )

    logger.info(
        "GET /api/query/stream user=%s question='%s...' top_k=%d voice=%s",
        user_id[:8], question[:60], top_k, include_voice,
    )

    # ── Step 0: Exact-match history cache (zero-cost DB lookup, mode-matched) ──
    cached_answer = find_cached_answer(user_id, question, mode=mode)
    if cached_answer and (not include_voice or _has_live_audio(cached_answer.get("audio_id"))):
        logger.info("Exact-match cache HIT for user=%s question='%s...'", user_id[:8], question[:40])
        refund_quota(user_id, mode)

        async def cached_stream():
            passages_json = cached_answer.get("passages_json") or "[]"
            try:
                passages = json_module.loads(passages_json)
            except Exception:
                passages = []
            yield f"data: {json_module.dumps({'type': 'passages', 'data': passages})}\n\n"

            if include_voice and cached_answer.get("audio_id"):
                yield f"data: {json_module.dumps({'type': 'audio_id', 'data': cached_answer['audio_id']})}\n\n"

            async for sse_chunk in _replay_text_sse(cached_answer.get("answer_text", "")):
                yield sse_chunk

            yield f"data: {json_module.dumps({'type': 'done', 'cached': True})}\n\n"

        return StreamingResponse(
            cached_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
        )

    async def event_stream():
        nonlocal question, mode

        quota_settled = False
        full_answer: List[str] = []
        tts_queue: Optional[queue.Queue] = None
        abort_event = threading.Event()
        tts_signaled = False

        async def _client_gone() -> bool:
            return await request.is_disconnected()

        try:
            # Step 1: FAISS search (with embedding for cache)
            raw_results = None
            embedding = None

            if _search_with_embedding_func:
                try:
                    raw_results, embedding = await asyncio.to_thread(_search_with_embedding_func, question, top_k)
                except Exception as e:
                    logger.warning("Embedding search failed: %s", e)

            if raw_results is None:
                try:
                    raw_results = await asyncio.to_thread(lambda: list(_search_func(question, top_k=top_k)))
                except Exception as e:
                    logger.error("Search failed in stream: %s", e)
                    yield f"data: {json_module.dumps({'type': 'error', 'message': 'Search failed'})}\n\n"
                    return

            passages = [
                {
                    "scripture": r.get("scripture", ""),
                    "text": r.get("text", ""),
                    "similarity": r.get("similarity", 0.0),
                    "chunk_id": str(r.get("chunk_id", "")),
                }
                for r in raw_results
            ]
            yield f"data: {json_module.dumps({'type': 'passages', 'data': passages})}\n\n"

            # Relevance floor — skip answer if no passage meets MIN_RELEVANCE_SCORE
            relevant_results = [r for r in raw_results if r.get("similarity", 0) >= MIN_RELEVANCE_SCORE]
            if not relevant_results:
                yield f"data: {json_module.dumps({'type': 'no_match', 'message': 'I could not find a direct teaching on this topic. Try rephrasing with specific scripture terms.'})}\n\n"
                yield f"data: {json_module.dumps({'type': 'done'})}\n\n"
                return

            # Step 2: Check semantic cache (verify live audio for voice mode!)
            if _answer_cache and embedding is not None:
                cached = _answer_cache.lookup(embedding, mode)
                if cached and (not include_voice or _has_live_audio(cached.get("audio_id"))):
                    logger.info("Stream cache HIT for: '%s...'", question[:40])
                    cached_text = cached["answer_text"]
                    quota_settled = True

                    if include_voice and cached.get("audio_id"):
                        yield f"data: {json_module.dumps({'type': 'audio_id', 'data': cached['audio_id']})}\n\n"

                    async for sse_chunk in _replay_text_sse(cached_text):
                        yield sse_chunk

                    save_question(user_id, question, cached_text, mode,
                                  cached.get("audio_id"), cached.get("passages_json", "[]"))

                    yield f"data: {json_module.dumps({'type': 'done', 'cached': True})}\n\n"
                    return

            # Step 3: Stream fresh AI answer + sentence-pipelined TTS in parallel
            if await _client_gone():
                logger.info("Client disconnected before answer generation — will refund quota")
                return

            answer_mode = "concise" if include_voice else "full"
            audio_id: Optional[str] = None
            chunker: Optional[_SentenceChunker] = None
            on_ready_holder: dict = {}

            # Start pipelined TTS worker BEFORE Claude finishes so chunk 1 plays within ~3-5s
            if include_voice:
                if _elevenlabs_breaker.is_open():
                    # Do NOT assign dead audio_id or poison voice cache; refund voice quota
                    yield f"data: {json_module.dumps({'type': 'audio_status', 'data': 'unavailable'})}\n\n"
                else:
                    audio_id = str(uuid.uuid4())
                    _store_audio_job(audio_id, "pending")
                    tts_queue = queue.Queue()
                    chunker = _SentenceChunker()
                    _voice_executor.submit(
                        generate_audio_pipelined,
                        audio_id,
                        tts_queue,
                        abort_event,
                        on_ready_holder,
                    )
                    yield f"data: {json_module.dumps({'type': 'audio_id', 'data': audio_id})}\n\n"

            if relevant_results:
                try:
                    from generate_answer import generate_answer_streaming_async
                    disconnected = False
                    async for item in generate_answer_streaming_async(
                        question, relevant_results, mode=answer_mode
                    ):
                        if await _client_gone():
                            disconnected = True
                            logger.info("Client disconnected mid-stream — stopping Claude generation")
                            break
                        full_answer.append(item)
                        if chunker is not None and tts_queue is not None:
                            for seg in chunker.feed(item):
                                tts_queue.put(seg)
                        yield f"data: {json_module.dumps({'type': 'answer_chunk', 'data': item})}\n\n"

                    if disconnected:
                        abort_event.set()
                        if tts_queue is not None:
                            tts_queue.put(_TTS_ABORT_SENTINEL)
                            tts_signaled = True
                        if full_answer:
                            quota_settled = True
                        return

                    # Save history & wire deferred voice cache callback BEFORE flushing final TTS sentinel
                    if full_answer:
                        quota_settled = True
                        answer_text = "".join(full_answer)
                        passages_json = json_module.dumps([
                            {"scripture": r.get("scripture", ""), "text": r.get("text", ""),
                             "similarity": round(r.get("similarity", 0.0), 4),
                             "chunk_id": str(r.get("chunk_id", ""))}
                            for r in raw_results
                        ])
                        save_question(user_id, question, answer_text, mode, audio_id, passages_json)

                        if _answer_cache and embedding is not None:
                            if include_voice and audio_id is not None:
                                # Populate semantic cache ONLY once MP3 finishes cleanly
                                _emb, _q, _ans, _aid, _m, _pj = (
                                    embedding, question, answer_text, audio_id, mode, passages_json
                                )
                                on_ready_holder["fn"] = lambda: _answer_cache.store(
                                    _emb, _q, _ans, _aid, _m, _pj
                                )
                            elif not include_voice:
                                try:
                                    _answer_cache.store(
                                        embedding, question, answer_text, None, mode, passages_json
                                    )
                                except Exception as e:
                                    logger.warning("Failed to store in cache: %s", e)

                    # Flush remaining sentence tail & signal clean EOF to TTS worker
                    if chunker is not None and tts_queue is not None:
                        tail = chunker.flush()
                        if tail:
                            tts_queue.put(tail)
                        if not full_answer:
                            abort_event.set()
                            tts_queue.put(_TTS_ABORT_SENTINEL)
                        else:
                            tts_queue.put(None)
                        tts_signaled = True

                except Exception as e:
                    logger.error("Streaming generation failed: %s", e)
                    abort_event.set()
                    if tts_queue is not None and not tts_signaled:
                        tts_queue.put(_TTS_ABORT_SENTINEL)
                        tts_signaled = True
                    if full_answer:
                        quota_settled = True
                    yield f"data: {json_module.dumps({'type': 'error', 'message': 'Answer generation failed'})}\n\n"

            yield f"data: {json_module.dumps({'type': 'done'})}\n\n"

        finally:
            # Handles CancelledError / GeneratorExit / early returns safely:
            # 1. Never leak TTS worker threads on client drop
            if tts_queue is not None and not tts_signaled:
                abort_event.set()
                tts_queue.put(_TTS_ABORT_SENTINEL)
            # 2. Refund quota if no answer was produced (or voice breaker was open)
            if not quota_settled:
                refund_quota(user_id, mode)
                logger.info("Refunded %s quota for unsettled stream (user=%s)", mode, user_id[:8])

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ── Audio Endpoints ──────────────────────────────────────────────────────────

STREAM_POLL_TIMEOUT_S = 300  # Max time to stream partial audio (5 minutes)

async def _stream_partial_audio(audio_id: str):
    """Push-notified async generator that streams MP3 bytes with ~0ms lag as ElevenLabs produces them."""
    partial_path = AUDIO_CACHE_DIR / f"{audio_id}.partial.mp3"
    final_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
    bytes_sent = 0
    started = time.monotonic()
    loop = asyncio.get_running_loop()
    event = asyncio.Event()
    registered = _register_audio_waiter(audio_id, loop, event)

    try:
        while True:
            if time.monotonic() - started > STREAM_POLL_TIMEOUT_S:
                logger.warning("Stream timeout for audio %s after %ds", audio_id, STREAM_POLL_TIMEOUT_S)
                return

            event.clear()
            status, mem_chunk = _read_audio_buffer_slice(audio_id, bytes_sent)

            if mem_chunk:
                bytes_sent += len(mem_chunk)
                yield mem_chunk
                continue

            if status == "ready":
                # Drain any remaining bytes from final file (buffer is cleared on ready)
                if final_path.exists():
                    try:
                        with open(final_path, "rb") as f:
                            f.seek(bytes_sent)
                            remaining = f.read()
                            if remaining:
                                yield remaining
                    except OSError:
                        pass
                return

            if status in ("error", "unavailable", "missing"):
                # Disk fallback if job vanished after restart
                if status == "missing" and final_path.exists():
                    try:
                        with open(final_path, "rb") as f:
                            f.seek(bytes_sent)
                            remaining = f.read()
                            if remaining:
                                yield remaining
                    except OSError:
                        pass
                return

            # Fallback disk read if buffer wasn't populated (e.g. post-restart partial file)
            if not registered and partial_path.exists():
                try:
                    with open(partial_path, "rb") as f:
                        f.seek(bytes_sent)
                        disk_data = f.read()
                        if disk_data:
                            bytes_sent += len(disk_data)
                            yield disk_data
                            continue
                except OSError:
                    pass

            # Wait for push signal from TTS worker (wakes immediately on next chunk)
            try:
                await asyncio.wait_for(event.wait(), timeout=0.5)
            except asyncio.TimeoutError:
                pass
    finally:
        if registered:
            _unregister_audio_waiter(audio_id, loop, event)


@app.get("/api/audio/{audio_id}")
async def get_audio(audio_id: str):
    """Serve a generated audio file. Streams partial audio immediately during synthesis."""
    if not re.fullmatch(r"[a-zA-Z0-9\-]{1,64}", audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio ID format")

    job = _get_audio_job(audio_id)

    # Disk fallback if container restarted and registry was cleared
    if job is None:
        audio_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
        if audio_path.exists():
            _store_audio_job(audio_id, "ready")
            return FileResponse(
                audio_path,
                media_type="audio/mpeg",
                filename=f"prabhupada_{audio_id}.mp3",
                headers={"Cache-Control": "public, max-age=86400, immutable"},
            )
        raise HTTPException(status_code=404, detail="Audio ID not found")

    status = job["status"]

    if status == "pending":
        return JSONResponse(
            status_code=202,
            content={"status": "pending", "message": "Audio is being generated..."},
        )

    if status == "unavailable":
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "message": "Voice temporarily unavailable"},
        )

    if status == "error":
        raise HTTPException(status_code=500, detail="Audio generation failed")

    if status == "streaming":
        return StreamingResponse(
            _stream_partial_audio(audio_id),
            media_type="audio/mpeg",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    # status == "ready"
    audio_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
    if not audio_path.exists():
        logger.error("Audio file missing despite ready status: %s", audio_path)
        raise HTTPException(status_code=404, detail="Audio file not found")

    return FileResponse(
        audio_path,
        media_type="audio/mpeg",
        filename=f"prabhupada_{audio_id}.mp3",
        headers={"Cache-Control": "public, max-age=86400, immutable"},
    )


@app.get("/api/audio/{audio_id}/status")
async def audio_status(audio_id: str):
    """Check audio generation status."""
    if not re.fullmatch(r"[a-zA-Z0-9\-]{1,64}", audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio ID format")

    job = _get_audio_job(audio_id)

    # Fallback: check disk if not in memory registry (survives container restarts)
    if job is None:
        audio_path = AUDIO_CACHE_DIR / f"{audio_id}.mp3"
        if audio_path.exists():
            _store_audio_job(audio_id, "ready")  # Repopulate registry
            return {"audio_id": audio_id, "status": "ready"}
        # Orphaned partial file from a crashed process — only clean up if old (>60s)
        partial_path = AUDIO_CACHE_DIR / f"{audio_id}.partial.mp3"
        if partial_path.exists():
            age = time.time() - partial_path.stat().st_mtime
            if age > 60:
                partial_path.unlink(missing_ok=True)
                logger.warning("Cleaned up orphaned partial audio (age=%.0fs): %s", age, audio_id)
                return {"audio_id": audio_id, "status": "error"}
            else:
                # Recent partial file — synthesis may still be running after a restart
                return {"audio_id": audio_id, "status": "streaming", "bytes_ready": partial_path.stat().st_size}
        raise HTTPException(status_code=404, detail="Audio ID not found")

    status = job["status"]
    result: dict = {"audio_id": audio_id, "status": status}
    if status == "streaming":
        result["bytes_ready"] = job.get("bytes_ready", 0)
    return result


# ---------------------------------------------------------------------------
# Static frontend serving (MUST be LAST — catches all non-API routes)
# ---------------------------------------------------------------------------
from fastapi.staticfiles import StaticFiles

_frontend_dir = PROJECT_ROOT / "web" / "out"
if _frontend_dir.exists():
    # Explicit HTML routes — bypass StaticFiles content negotiation which can
    # serve index.txt (RSC payload) instead of index.html on some CDN edges
    _page_routes = ["/", "/auth", "/auth/", "/history", "/history/"]

    for _route in _page_routes:
        # Determine which index.html to serve
        _segments = _route.strip("/")
        _html_path = _frontend_dir / (_segments if _segments else "") / "index.html"
        if _html_path.exists():
            _path = str(_html_path)
            app.get(_route, response_class=FileResponse, include_in_schema=False)(
                lambda p=_path: FileResponse(p, media_type="text/html")
            )

    # Everything else (JS, CSS, images, etc.) via StaticFiles
    app.mount("/", StaticFiles(directory=str(_frontend_dir)), name="frontend")
    logger.info("Serving frontend from %s", _frontend_dir)
