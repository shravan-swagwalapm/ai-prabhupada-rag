#!/usr/bin/env python3
"""
Voice Synthesizer — ElevenLabs integration for Prabhupada's voice
Converts text to speech using cloned Prabhupada voice via ElevenLabs SDK v1.x.

Usage as module:
    from voice_synthesizer import synthesize_speech, synthesize_and_play
    audio_path = synthesize_and_play("The soul is eternal...")
"""

import logging
import os
import shutil
import subprocess
import sys
import json
import threading
import time
import requests
from pathlib import Path
from datetime import datetime
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).parent.parent
SCRIPTS_DIR = Path(__file__).parent
AUDIO_DIR = PROJECT_ROOT / "audio_responses"
CONFIG_PATH = PROJECT_ROOT / "config" / "voice_config.json"

# Optional recordings mirror — configure via env var, not hardcoded path.
# Leave unset to skip auto-copy.
_RECORDINGS_DIR_ENV = os.getenv("PRABHUPADA_RECORDINGS_DIR", "").strip()
RECORDINGS_DIR = Path(_RECORDINGS_DIR_ENV) if _RECORDINGS_DIR_ENV else None

load_dotenv(PROJECT_ROOT / ".env")

logger = logging.getLogger(__name__)

# Ensure scripts dir is on path so sanskrit_pronunciation can always be found
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

# ElevenLabs limits
MAX_TEXT_CHARS = 5000        # ElevenLabs hard limit per request
ELEVENLABS_TIMEOUT = 180     # seconds — long audio can take time
ELEVENLABS_MAX_RETRIES = 3
# 64kbps 44.1kHz MP3 cuts bandwidth ~50% vs 128kbps while preserving voice clarity on mobile
DEFAULT_OUTPUT_FORMAT = os.getenv("ELEVENLABS_OUTPUT_FORMAT", "mp3_44100_64")

# Thread-local HTTP sessions for safe TLS/TCP keep-alive reuse across worker threads
_http_local = threading.local()


def _get_http_session() -> requests.Session:
    session = getattr(_http_local, "session", None)
    if session is None:
        session = requests.Session()
        _http_local.session = session
    return session


def id3v2_header_length(data: bytes) -> int:
    """Return total byte length of a leading ID3v2 header, or 0 if not present.
    Returns -1 if `data` starts with b'ID3' (or prefix) and needs more bytes (< 10).
    """
    if len(data) < 3:
        return -1 if b"ID3".startswith(data) else 0
    if data[:3] != b"ID3":
        return 0
    if len(data) < 10:
        return -1
    size = (
        ((data[6] & 0x7F) << 21)
        | ((data[7] & 0x7F) << 14)
        | ((data[8] & 0x7F) << 7)
        | (data[9] & 0x7F)
    )
    header_len = 10 + size
    if data[5] & 0x10:
        header_len += 10
    return header_len


def strip_id3v2_header(data: bytes) -> bytes:
    """Strip a complete leading ID3v2 header from an MP3 byte buffer if present."""
    header_len = id3v2_header_length(data)
    if header_len <= 0:
        return data
    return data[header_len:] if header_len < len(data) else b""


def load_voice_config() -> dict:
    """Load and validate voice configuration."""
    if not CONFIG_PATH.exists():
        raise FileNotFoundError(
            f"voice_config.json not found at {CONFIG_PATH}\n"
            "Run: python save_voice_config.py <voice_id>"
        )
    with open(CONFIG_PATH, "r") as f:
        config = json.load(f)

    # Validate required fields
    if not config.get("voice_id"):
        raise ValueError(
            f"voice_id is missing or empty in {CONFIG_PATH}. "
            "Run: python save_voice_config.py <voice_id>"
        )

    return config


def get_elevenlabs_api_key() -> str:
    """Get ElevenLabs API key from environment."""
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise ValueError("ELEVENLABS_API_KEY not found in .env")
    return api_key


def _preprocess_text(text: str) -> str:
    """Validate length and preprocess text for voice synthesis."""
    if not text or not text.strip():
        raise ValueError("Text for synthesis cannot be empty")

    # Warn on long text; truncate at hard limit with clear logging
    if len(text) > MAX_TEXT_CHARS:
        logger.warning(
            "Text too long (%d chars), truncating to %d for ElevenLabs",
            len(text), MAX_TEXT_CHARS,
        )
        text = text[:MAX_TEXT_CHARS]

    # Preprocess Sanskrit diacriticals → ElevenLabs-friendly phonetics
    try:
        from sanskrit_pronunciation import preprocess_for_voice
        text = preprocess_for_voice(text)
    except ImportError:
        logger.warning("sanskrit_pronunciation not available; skipping preprocessing")

    return text


def _build_elevenlabs_payload(
    text: str,
    config: dict,
    previous_text: str | None = None,
) -> dict:
    """Build the ElevenLabs API request payload from config."""
    settings = config.get("settings", {})
    payload = {
        "text": text,
        "model_id": config.get("model", "eleven_v3"),
        "voice_settings": {
            "stability": settings.get("stability", 0.5),
            "similarity_boost": settings.get("similarity_boost", 0.75),
            "style": settings.get("style", 0.3),
            "use_speaker_boost": settings.get("use_speaker_boost", True),
        },
    }
    if previous_text:
        payload["previous_text"] = previous_text[-300:]
    return payload


def synthesize_speech(text: str, output_path: Path = None) -> Path:
    """
    Synthesize speech from text using Prabhupada's cloned voice.
    Automatically preprocesses Sanskrit terms and diacriticals for pronunciation.
    Retries up to ELEVENLABS_MAX_RETRIES times on transient failures.

    Args:
        text: Text to synthesize (may contain Sanskrit, IAST, markdown)
        output_path: Optional specific output path. If None, auto-generates.

    Returns:
        Path to saved MP3 file

    Raises:
        ValueError: If text is empty or config is invalid
        requests.HTTPError: On non-retriable ElevenLabs API error
        RuntimeError: If all retries fail
    """
    text = _preprocess_text(text)
    config = load_voice_config()
    api_key = get_elevenlabs_api_key()

    voice_id = config["voice_id"]
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }
    payload = _build_elevenlabs_payload(text, config)

    logger.info(
        "Synthesizing speech: %d chars, voice=%s, model=%s",
        len(text), voice_id[:8] + "...", config.get("model", "eleven_v3"),
    )

    last_error: Exception = RuntimeError("No attempts made")
    for attempt in range(ELEVENLABS_MAX_RETRIES):
        try:
            response = _get_http_session().post(
                url,
                headers=headers,
                json=payload,
                params={"output_format": config.get("output_format", DEFAULT_OUTPUT_FORMAT)},
                timeout=ELEVENLABS_TIMEOUT,
            )
            response.raise_for_status()
            break  # Success

        except requests.exceptions.Timeout:
            last_error = TimeoutError(
                f"ElevenLabs timed out after {ELEVENLABS_TIMEOUT}s"
            )
            logger.warning(
                "Attempt %d/%d: ElevenLabs timeout",
                attempt + 1, ELEVENLABS_MAX_RETRIES,
            )
        except requests.exceptions.HTTPError as e:
            status = e.response.status_code if e.response is not None else 0
            if status == 429:
                wait = 2 ** attempt
                logger.warning(
                    "ElevenLabs rate limited, retrying in %ds (attempt %d/%d)",
                    wait, attempt + 1, ELEVENLABS_MAX_RETRIES,
                )
                time.sleep(wait)
                last_error = e
                continue
            # Non-retriable: bad voice ID, invalid auth, bad payload, etc.
            logger.error("ElevenLabs HTTP %d error: %s", status, e)
            raise
        except Exception as e:
            last_error = e
            logger.warning("Attempt %d/%d failed: %s", attempt + 1, ELEVENLABS_MAX_RETRIES, e)

        if attempt < ELEVENLABS_MAX_RETRIES - 1:
            time.sleep(2 ** attempt)
    else:
        raise RuntimeError(
            f"ElevenLabs synthesis failed after {ELEVENLABS_MAX_RETRIES} attempts: {last_error}"
        ) from last_error

    # Determine output path
    if output_path is None:
        AUDIO_DIR.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        output_path = AUDIO_DIR / f"response_{timestamp}.mp3"

    output_path.parent.mkdir(parents=True, exist_ok=True)

    with open(output_path, "wb") as f:
        f.write(response.content)

    file_size_kb = output_path.stat().st_size / 1024
    logger.info("Audio saved to %s (%.0f KB)", output_path, file_size_kb)

    # Optional: mirror to recordings folder (configured via env var, never hardcoded)
    if RECORDINGS_DIR is not None:
        try:
            RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(output_path), str(RECORDINGS_DIR / output_path.name))
            logger.debug("Audio mirrored to %s", RECORDINGS_DIR)
        except Exception as e:
            logger.debug("Could not mirror audio to recordings dir: %s", e)
            # Never fail synthesis because the copy failed

    return output_path


def synthesize_and_play(text: str) -> Path:
    """
    Synthesize speech and auto-play on macOS.

    Args:
        text: Text to synthesize

    Returns:
        Path to saved MP3 file
    """
    audio_path = synthesize_speech(text)

    file_size_kb = audio_path.stat().st_size / 1024
    print(f"Audio: {audio_path} ({file_size_kb:.0f} KB)")

    # Auto-play on macOS (non-blocking — runs in background)
    try:
        subprocess.Popen(
            ["afplay", str(audio_path)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print("Playing...")
    except FileNotFoundError:
        print(f"Play with: open \"{audio_path}\"")

    return audio_path


def synthesize_speech_streaming(
    text: str,
    previous_text: str | None = None,
    output_format: str | None = None,
):
    """
    Stream audio bytes as they're generated.
    Uses HTTP keep-alive and supports optional `previous_text` for seamless
    multi-chunk prosody continuity. If ElevenLabs rejects `previous_text`
    (400/422), automatically falls back without it so production never fails.

    Args:
        text: Text to synthesize (may contain Sanskrit, IAST, markdown)
        previous_text: Optional preceding spoken context for prosody continuity
        output_format: Optional ElevenLabs output_format (defaults to mp3_44100_64)

    Yields:
        bytes: Audio chunks
    """
    text = _preprocess_text(text)
    if not text:
        return
    prev_clean = _preprocess_text(previous_text) if previous_text and previous_text.strip() else None

    config = load_voice_config()
    api_key = get_elevenlabs_api_key()

    voice_id = config["voice_id"]
    fmt = output_format or config.get("output_format", DEFAULT_OUTPUT_FORMAT)
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream"
    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }
    payload = _build_elevenlabs_payload(text, config, previous_text=prev_clean)

    logger.info("Streaming synthesis: %d chars, voice=%s, fmt=%s", len(text), voice_id[:8] + "...", fmt)

    def _stream_once(req_payload: dict, req_params: dict):
        with _get_http_session().post(
            url,
            headers=headers,
            json=req_payload,
            params=req_params,
            stream=True,
            timeout=ELEVENLABS_TIMEOUT,
        ) as response:
            response.raise_for_status()
            for chunk in response.iter_content(chunk_size=4096):
                if chunk:
                    yield chunk

    try:
        yield from _stream_once(payload, {"output_format": fmt})
    except requests.exceptions.HTTPError as e:
        status = e.response.status_code if e.response is not None else 0
        if status in (400, 422) and "previous_text" in payload:
            # Drop previous_text while PRESERVING output_format so bitrate never shifts mid-stream
            logger.warning(
                "ElevenLabs HTTP %d with previous_text — retrying chunk without previous_text (keeping %s)",
                status, fmt,
            )
            fallback_payload = _build_elevenlabs_payload(text, config, previous_text=None)
            yield from _stream_once(fallback_payload, {"output_format": fmt})
        elif status in (400, 422) and previous_text is None and fmt != "mp3_44100_128":
            # Chunk 0 itself rejected custom output_format — fall back cleanly before any bytes sent
            logger.warning(
                "ElevenLabs HTTP %d with output_format=%s — retrying with default format",
                status, fmt,
            )
            fallback_payload = _build_elevenlabs_payload(text, config, previous_text=None)
            yield from _stream_once(fallback_payload, {})
        else:
            logger.error("Streaming synthesis failed: %s", e, exc_info=True)
            raise
    except Exception as e:
        logger.error("Streaming synthesis failed: %s", e, exc_info=True)
        raise
