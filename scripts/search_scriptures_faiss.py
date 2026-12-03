#!/usr/bin/env python3
"""
FAISS-accelerated scripture search (Phase 3 Part 2)
Expected: 50-100x faster than brute-force
Query time: 10s → 0.1-0.2s
"""
import gc
import json
import logging
import sqlite3
import threading
import time
import os
from pathlib import Path
from typing import List, Dict, Optional
from functools import lru_cache
from dotenv import load_dotenv
import numpy as np
import faiss
import requests

# Load environment variables
load_dotenv()

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).parent.parent

# Support DATA_DIR (Railway persistent volume) or fallback to project root.
# Check persistent volume first — resolved LFS files are saved there.
_data_dir = os.getenv("DATA_DIR")
_vol_index_dir = Path(_data_dir) / "faiss_indexes" if _data_dir else None
if _vol_index_dir and (_vol_index_dir / "scripture_ivf100.index").exists() and (_vol_index_dir / "scripture_ivf100.index").stat().st_size > 1000000:
    INDEX_DIR = _vol_index_dir
    logger.info("Using FAISS data from persistent volume: %s", INDEX_DIR)
else:
    INDEX_DIR = PROJECT_ROOT / "faiss_indexes"
INDEX_FILE = INDEX_DIR / "scripture_ivf100.index"
METADATA_FILE = INDEX_DIR / "metadata.json"

# Voyage AI configuration
VOYAGE_API_URL = "https://api.voyageai.com/v1/embeddings"
EMBEDDING_MODEL = "voyage-3-large"
VOYAGE_REQUEST_TIMEOUT = 30  # seconds — fail fast rather than hang
VOYAGE_MAX_RETRIES = 3

# Thread-local HTTP session for safe keep-alive connection pooling to Voyage AI
_voyage_local = threading.local()


def _get_voyage_session() -> requests.Session:
    session = getattr(_voyage_local, "session", None)
    if session is None:
        session = requests.Session()
        _voyage_local.session = session
    return session

# Query validation
MAX_QUERY_LENGTH = 1000
MAX_TOP_K = 50

# Thread-safe global state — prevents double-loading under concurrent requests
_INDEX = None
_METADATA = None
_LOADED = False
_FAISS_MMAP = False
_METADATA_BACKEND = "none"  # "sqlite" | "json" | "none"
_LOAD_LOCK = threading.Lock()


def _sqlite_ro_uri(path: Path) -> str:
    """Return a properly percent-encoded read-only SQLite file: URI."""
    return f"{path.resolve().as_uri()}?mode=ro"


class _SqliteMetadataStore:
    """
    Low-memory read-only SQLite store for 161K+ scripture chunk metadata rows.
    Replaces loading a 540 MB JSON file (~1.7 GB Python heap!) with <1 MB RAM
    and <0.3ms indexed rowid lookups per query.
    """

    def __init__(self, db_path: Path, count: int) -> None:
        self.db_path = db_path
        self._count = count
        self._local = threading.local()

    def _get_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            try:
                conn.execute("SELECT 1")
                return conn
            except sqlite3.Error:
                try:
                    conn.close()
                except Exception:
                    pass
                self._local.conn = None
        uri = _sqlite_ro_uri(self.db_path)
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA query_only=ON")
        self._local.conn = conn
        return conn

    def __len__(self) -> int:
        return self._count

    def __getitem__(self, idx: int) -> Dict:
        row = self._get_conn().execute(
            "SELECT scripture, chunk_id, text FROM chunks WHERE idx = ?",
            (int(idx),),
        ).fetchone()
        if row is None:
            raise IndexError(f"Metadata index out of range: {idx}")
        return {"scripture": row[0], "chunk_id": row[1], "text": row[2]}

    def get_many(self, indices: List[int]) -> Dict[int, Dict]:
        """Batch-fetch metadata for top-K FAISS indices in a single SQLite query."""
        valid = [int(i) for i in indices if int(i) >= 0]
        if not valid:
            return {}
        placeholders = ",".join("?" for _ in valid)
        rows = self._get_conn().execute(
            f"SELECT idx, scripture, chunk_id, text FROM chunks WHERE idx IN ({placeholders})",
            valid,
        ).fetchall()
        return {
            r[0]: {"scripture": r[1], "chunk_id": r[2], "text": r[3]}
            for r in rows
        }


def _iter_json_array_streaming(filepath: Path, chunk_size: int = 2 * 1024 * 1024):
    """Stream-parse a top-level JSON array from disk with O(1) RAM (~4-8 MB peak)."""
    decoder = json.JSONDecoder()
    buf = ""
    pos = 0
    started = False
    eof = False

    with open(filepath, "r", encoding="utf-8") as f:
        while True:
            # Refill sliding buffer when near the end
            if not eof and (len(buf) - pos) < (chunk_size // 2):
                if pos > 0:
                    buf = buf[pos:]
                    pos = 0
                piece = f.read(chunk_size)
                if piece:
                    buf += piece
                else:
                    eof = True

            # Skip whitespace
            n = len(buf)
            while pos < n and buf[pos] in " \t\r\n":
                pos += 1

            if pos >= n:
                if eof:
                    break
                continue

            if not started:
                if buf[pos] != "[":
                    raise ValueError(f"Expected JSON array '[' in {filepath}")
                started = True
                pos += 1
                continue

            ch = buf[pos]
            if ch == ",":
                pos += 1
                continue
            if ch == "]":
                break

            try:
                obj, next_pos = decoder.raw_decode(buf, pos)
                pos = next_pos
                yield obj
            except json.JSONDecodeError:
                if eof:
                    raise
                # Need more bytes from file to finish current JSON object
                if pos > 0:
                    buf = buf[pos:]
                    pos = 0
                piece = f.read(chunk_size)
                if not piece:
                    eof = True
                else:
                    buf += piece


def _build_metadata_sqlite(json_path: Path, db_path: Path) -> int:
    """One-time OOM-free conversion of metadata.json → metadata.sqlite (<40 MB RAM)."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = db_path.with_suffix(".sqlite.tmp")
    if tmp_path.exists():
        tmp_path.unlink(missing_ok=True)

    source_size = json_path.stat().st_size
    t0 = time.time()
    logger.info("Building low-RAM SQLite metadata store from %s → %s ...", json_path, db_path)
    conn = sqlite3.connect(str(tmp_path))
    try:
        conn.execute("PRAGMA synchronous=OFF")
        conn.execute("PRAGMA journal_mode=OFF")
        conn.execute("PRAGMA temp_store=MEMORY")
        conn.execute("""
            CREATE TABLE chunks (
                idx INTEGER PRIMARY KEY,
                scripture TEXT NOT NULL,
                chunk_id TEXT NOT NULL,
                text TEXT NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE meta (
                k TEXT PRIMARY KEY,
                v TEXT NOT NULL
            )
        """)
        batch = []
        count = 0
        for idx, item in enumerate(_iter_json_array_streaming(json_path)):
            batch.append((
                idx,
                str(item.get("scripture", "Unknown")),
                str(item.get("chunk_id", "")),
                str(item.get("text", "")),
            ))
            count += 1
            if len(batch) >= 5000:
                conn.executemany(
                    "INSERT INTO chunks (idx, scripture, chunk_id, text) VALUES (?, ?, ?, ?)",
                    batch,
                )
                batch.clear()
        if batch:
            conn.executemany(
                "INSERT INTO chunks (idx, scripture, chunk_id, text) VALUES (?, ?, ?, ?)",
                batch,
            )
            batch.clear()
        conn.execute("INSERT OR REPLACE INTO meta (k, v) VALUES ('source_size', ?)", (str(source_size),))
        conn.commit()
    except Exception:
        conn.close()
        tmp_path.unlink(missing_ok=True)
        raise
    else:
        conn.close()

    try:
        os.replace(tmp_path, db_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    logger.info("Built SQLite metadata store: %d rows in %.2fs", count, time.time() - t0)
    return count


def _load_metadata_store(json_path: Path, expected_count: int):
    """Load low-RAM SQLite metadata store across ordered candidate dirs, with JSON fallback."""
    global _METADATA_BACKEND
    expected_source_size = json_path.stat().st_size

    # Ordered candidate directories: persistent volume first (even on fresh volume where
    # /data exists but /data/faiss_indexes hasn't been created yet), then json_path.parent
    candidate_dirs: List[Path] = []
    if _vol_index_dir and (_vol_index_dir.exists() or _vol_index_dir.parent.exists()):
        candidate_dirs.append(_vol_index_dir)
    if json_path.parent not in candidate_dirs:
        candidate_dirs.append(json_path.parent)

    for sqlite_dir in candidate_dirs:
        db_path = sqlite_dir / "metadata.sqlite"
        try:
            row_count = -1
            stored_size = -1
            if db_path.exists() and db_path.stat().st_size > 4096:
                chk = None
                try:
                    chk = sqlite3.connect(_sqlite_ro_uri(db_path), uri=True)
                    row_count = chk.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]
                    meta_row = chk.execute(
                        "SELECT v FROM meta WHERE k = 'source_size'"
                    ).fetchone()
                    stored_size = int(meta_row[0]) if meta_row else -1
                except Exception as e:
                    logger.warning("Existing metadata.sqlite invalid (%s), rebuilding...", e)
                    row_count = -1
                    stored_size = -1
                finally:
                    if chk is not None:
                        chk.close()

            if row_count != expected_count or stored_size != expected_source_size:
                row_count = _build_metadata_sqlite(json_path, db_path)

            if row_count == expected_count:
                _METADATA_BACKEND = "sqlite"
                return _SqliteMetadataStore(db_path, row_count)
            logger.warning(
                "SQLite metadata count mismatch (%d != %d) in %s",
                row_count, expected_count, sqlite_dir,
            )
        except Exception as e:
            logger.warning("SQLite metadata store unavailable in %s (%s)", sqlite_dir, e)

    # Safe fallback: classic in-memory JSON load
    logger.warning("All SQLite metadata dirs failed — falling back to in-memory JSON load")
    with open(json_path) as f:
        data = json.load(f)
    _METADATA_BACKEND = "json"
    return data


def get_search_runtime_stats() -> Dict:
    """Return non-breaking memory/backend diagnostics for /api/health."""
    return {
        "faiss_mmap": _FAISS_MMAP,
        "metadata_backend": _METADATA_BACKEND,
    }


def _get_voyage_api_key() -> str:
    """Get and validate Voyage API key lazily (not at import time)."""
    api_key = os.getenv("VOYAGE_API_KEY")
    if not api_key:
        raise ValueError(
            "VOYAGE_API_KEY not found in environment variables. "
            "Add it to your .env file."
        )
    return api_key


VECTORS_FILE = INDEX_DIR / "vectors.bin"
VECTORS_META_FILE = INDEX_DIR / "vectors_meta.json"

# GitHub repo for LFS resolution
_LFS_REPO = "shravan-swagwalapm/ai-prabhupada-rag"


def _is_lfs_pointer(filepath: Path) -> bool:
    """Check if a file is a Git LFS pointer (small text file with oid)."""
    try:
        size = filepath.stat().st_size
        if size > 1024:  # Real files are >1KB; pointers are ~130 bytes
            return False
        content = filepath.read_text(errors="ignore")
        return "oid sha256:" in content
    except Exception:
        return False


def _resolve_lfs_pointer(filepath: Path) -> bool:
    """Download actual file content from GitHub LFS if file is a pointer."""
    if not _is_lfs_pointer(filepath):
        return True  # Already resolved

    try:
        content = filepath.read_text().strip()
        oid = None
        size = None
        for line in content.split("\n"):
            if line.startswith("oid sha256:"):
                oid = line.split(":", 1)[1].strip()
            elif line.startswith("size "):
                size = int(line.split(" ", 1)[1].strip())

        if not oid or not size:
            logger.error("Could not parse LFS pointer: %s", filepath)
            return False

        logger.info("Resolving LFS pointer for %s (oid=%s, size=%d)...", filepath.name, oid[:12], size)

        # GitHub LFS batch API — public repos don't need auth
        batch_resp = requests.post(
            f"https://github.com/{_LFS_REPO}.git/info/lfs/objects/batch",
            json={"operation": "download", "objects": [{"oid": oid, "size": size}]},
            headers={
                "Content-Type": "application/json",
                "Accept": "application/vnd.git-lfs+json",
            },
            timeout=30,
        )
        batch_resp.raise_for_status()
        download_url = batch_resp.json()["objects"][0]["actions"]["download"]["href"]
        headers = batch_resp.json()["objects"][0]["actions"]["download"].get("header", {})

        # Download actual content
        logger.info("Downloading %s (%d MB)...", filepath.name, size // (1024 * 1024))
        dl_resp = requests.get(download_url, headers=headers, stream=True, timeout=300)
        dl_resp.raise_for_status()

        with open(filepath, "wb") as f:
            for chunk in dl_resp.iter_content(chunk_size=8192 * 1024):
                f.write(chunk)

        actual_size = filepath.stat().st_size
        logger.info("Downloaded %s: %d bytes (expected %d)", filepath.name, actual_size, size)
        return actual_size == size

    except Exception as e:
        logger.error("Failed to resolve LFS pointer for %s: %s", filepath.name, e)
        return False


def _build_index_from_vectors(vectors: np.ndarray, nlist: int = 100) -> faiss.Index:
    """Build FAISS IVF index from raw numpy vectors (portable across platforms)."""
    n, d = vectors.shape
    logger.info("Building FAISS IVF%d index from %d vectors (%dD)...", nlist, n, d)
    start = time.time()
    quantizer = faiss.IndexFlatIP(d)
    index = faiss.IndexIVFFlat(quantizer, d, nlist, faiss.METRIC_INNER_PRODUCT)
    index.train(vectors)
    index.add(vectors)
    index.nprobe = 10
    elapsed = time.time() - start
    logger.info("Built FAISS index in %.2fs", elapsed)
    return index


def load_faiss_index():
    """Load FAISS index once with double-checked locking for thread safety.

    Tries faiss.read_index first (fast). If that fails (cross-platform binary
    incompatibility), rebuilds from vectors.npy (portable numpy format, ~1s).
    """
    global _INDEX, _METADATA, _LOADED

    # Fast path — no lock needed once loaded
    if _LOADED:
        return _INDEX, _METADATA

    with _LOAD_LOCK:
        # Double-checked locking: re-check after acquiring lock
        if _LOADED:
            return _INDEX, _METADATA

        if not METADATA_FILE.exists():
            logger.error("FAISS metadata not found at %s", METADATA_FILE)
            return None, None

        # Resolve any Git LFS pointers (Railway doesn't pull LFS during build)
        lfs_resolved = False
        for lfs_file in [METADATA_FILE, VECTORS_FILE, INDEX_FILE]:
            if lfs_file.exists() and _is_lfs_pointer(lfs_file):
                _resolve_lfs_pointer(lfs_file)
                lfs_resolved = True

        # Persist resolved files to Railway volume so next restart is instant
        if lfs_resolved and _vol_index_dir and _vol_index_dir != INDEX_DIR:
            try:
                _vol_index_dir.mkdir(parents=True, exist_ok=True)
                import shutil
                for f in INDEX_DIR.iterdir():
                    if f.is_file() and f.stat().st_size > 1000:
                        shutil.copy2(f, _vol_index_dir / f.name)
                logger.info("Persisted FAISS data to volume: %s", _vol_index_dir)
            except Exception as e:
                logger.warning("Could not persist to volume: %s", e)

        start = time.time()

        # Try memory-mapped pre-built index first (cuts FAISS resident RAM dramatically)
        global _FAISS_MMAP
        if INDEX_FILE.exists():
            try:
                logger.info("Loading FAISS index (mmap) from %s...", INDEX_FILE)
                mmap_flags = faiss.IO_FLAG_MMAP | faiss.IO_FLAG_READ_ONLY
                _INDEX = faiss.read_index(str(INDEX_FILE), mmap_flags)
                _INDEX.nprobe = 10
                _FAISS_MMAP = True
            except Exception as mmap_err:
                logger.warning("FAISS mmap load failed (%s), falling back to RAM load...", mmap_err)
                _FAISS_MMAP = False
                try:
                    _INDEX = faiss.read_index(str(INDEX_FILE))
                    _INDEX.nprobe = 10
                except Exception as e:
                    logger.warning("Pre-built FAISS index failed: %s", e)
                    _INDEX = None

        # Fallback: rebuild from portable vectors.npy
        if _INDEX is None and VECTORS_FILE.exists():
            try:
                logger.info("Rebuilding FAISS index from %s...", VECTORS_FILE)
                raw = np.fromfile(str(VECTORS_FILE), dtype=np.float32)
                dim = 1024  # Voyage AI voyage-3-large embedding dimension
                try:
                    with open(VECTORS_META_FILE) as mf:
                        vmeta = json.load(mf)
                    dim = vmeta["shape"][1]
                except Exception:
                    logger.info("vectors_meta.json unavailable, using default dim=%d", dim)
                vectors = raw.reshape(-1, dim)
                _INDEX = _build_index_from_vectors(vectors)
                del vectors, raw
                gc.collect()
            except Exception as e:
                logger.error("Failed to rebuild FAISS index: %s", e, exc_info=True)
                _INDEX = None
                _METADATA = None
                return None, None

        if _INDEX is None:
            logger.error(
                "No FAISS index or vectors.npy found in %s. "
                "Run: python3 scripts/build_faiss_index.py",
                INDEX_DIR,
            )
            return None, None

        # Load metadata (low-RAM SQLite store with automatic JSON fallback)
        try:
            _METADATA = _load_metadata_store(METADATA_FILE, _INDEX.ntotal)
        except Exception as e:
            logger.error("Failed to load metadata: %s", e)
            _INDEX = None
            _METADATA = None
            _FAISS_MMAP = False
            global _METADATA_BACKEND
            _METADATA_BACKEND = "none"
            return None, None

        gc.collect()
        elapsed = time.time() - start
        logger.info(
            "Loaded %d vectors in %.2fs (mmap=%s, metadata=%s)",
            _INDEX.ntotal, elapsed, _FAISS_MMAP, _METADATA_BACKEND,
        )
        _LOADED = True

    return _INDEX, _METADATA


def create_embedding(text: str) -> list:
    """Create embedding with cache and exponential-backoff retry on failure."""
    # Import embedding cache (Phase 2 reuse)
    import sys
    if str(PROJECT_ROOT / "scripts") not in sys.path:
        sys.path.insert(0, str(PROJECT_ROOT / "scripts"))
    from embedding_cache import get_cache

    cache = get_cache()
    cached = cache.get(text)

    if cached:
        logger.debug("Embedding cache hit")
        return cached

    logger.debug("Calling Voyage AI API for embedding")
    api_key = _get_voyage_api_key()

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }
    payload = {"input": [text], "model": EMBEDDING_MODEL}

    last_error: Exception = RuntimeError("No attempts made")
    for attempt in range(VOYAGE_MAX_RETRIES):
        try:
            response = _get_voyage_session().post(
                VOYAGE_API_URL,
                headers=headers,
                json=payload,
                timeout=VOYAGE_REQUEST_TIMEOUT,
            )
            response.raise_for_status()
            embedding = response.json()["data"][0]["embedding"]
            cache.set(text, embedding)
            logger.debug("Embedding created and cached")
            return embedding

        except requests.exceptions.Timeout:
            last_error = TimeoutError(
                f"Voyage AI API timed out after {VOYAGE_REQUEST_TIMEOUT}s"
            )
            logger.warning(
                "Attempt %d/%d: Voyage AI timeout", attempt + 1, VOYAGE_MAX_RETRIES
            )
        except requests.exceptions.HTTPError as e:
            if e.response is not None and e.response.status_code == 429:
                wait = 2 ** attempt
                logger.warning(
                    "Voyage AI rate limited, retrying in %ds (attempt %d/%d)",
                    wait, attempt + 1, VOYAGE_MAX_RETRIES,
                )
                time.sleep(wait)
                last_error = e
                continue
            # Non-retriable HTTP error
            logger.error("Voyage AI HTTP error %s: %s", e.response.status_code if e.response else "?", e)
            raise
        except Exception as e:
            last_error = e
            logger.warning("Attempt %d/%d failed: %s", attempt + 1, VOYAGE_MAX_RETRIES, e)

        if attempt < VOYAGE_MAX_RETRIES - 1:
            time.sleep(2 ** attempt)

    raise RuntimeError(
        f"Failed to create embedding after {VOYAGE_MAX_RETRIES} attempts: {last_error}"
    ) from last_error


def search_scriptures_faiss(
    query: str,
    top_k: int = 5,
    scripture_filter: Optional[str] = None,
) -> List[Dict]:
    """
    FAISS-accelerated search (Phase 3 Part 2).
    Expected: 50-100x faster than brute-force (10s → 0.1-0.2s).

    Raises:
        ValueError: For invalid inputs.
        RuntimeError: If the FAISS index is not loaded or embedding fails.
    """
    # Input validation
    if not query or not query.strip():
        raise ValueError("Query cannot be empty")
    if len(query) > MAX_QUERY_LENGTH:
        raise ValueError(f"Query too long: {len(query)} chars (max {MAX_QUERY_LENGTH})")
    if not isinstance(top_k, int) or top_k < 1 or top_k > MAX_TOP_K:
        raise ValueError(f"top_k must be an integer between 1 and {MAX_TOP_K}")

    query = query.strip()
    logger.info("FAISS search: '%s...' top_k=%d", query[:80], top_k)

    index, metadata = load_faiss_index()

    if index is None or metadata is None:
        logger.error("FAISS index not loaded — cannot search")
        return []

    # Create and normalize query embedding
    query_embedding = create_embedding(query)
    query_vector = np.array([query_embedding], dtype=np.float32)
    faiss.normalize_L2(query_vector)

    # FAISS search
    start = time.time()
    search_k = top_k * 10 if scripture_filter else top_k
    similarities, indices = index.search(query_vector, search_k)
    search_time = time.time() - start

    logger.debug("FAISS search: %.1fms (%d candidates)", search_time * 1000, search_k)

    # Build results (batch-fetch if using SQLite store for 1 round-trip)
    batch_meta = (
        metadata.get_many([int(i) for i in indices[0] if i >= 0])
        if hasattr(metadata, "get_many")
        else None
    )
    results = []
    for sim, idx in zip(similarities[0], indices[0]):
        if idx < 0:  # FAISS returns -1 for empty slots
            continue

        chunk_meta = batch_meta.get(int(idx)) if batch_meta is not None else metadata[int(idx)]
        if chunk_meta is None:
            logger.warning("Metadata row missing for FAISS idx=%d", int(idx))
            continue

        # Apply scripture filter if specified
        if scripture_filter and chunk_meta.get("scripture") != scripture_filter:
            continue

        results.append({
            "scripture": chunk_meta.get("scripture", "Unknown"),
            "chunk_id": chunk_meta.get("chunk_id", ""),
            "text": chunk_meta.get("text", ""),
            "similarity": float(sim),
        })

        if len(results) >= top_k:
            break

    logger.info("Returning %d results for query '%s...'", len(results), query[:40])
    return results


def search_with_embedding(
    query: str,
    top_k: int = 5,
    scripture_filter: Optional[str] = None,
) -> tuple:
    """
    Like search_scriptures_faiss() but also returns the normalized query embedding.
    Returns (results: List[Dict], query_vector: np.ndarray of shape (dim,), dtype float32).
    This avoids calling Voyage AI twice when the cache needs the embedding.
    """
    if not query or not query.strip():
        raise ValueError("Query cannot be empty")
    if len(query) > MAX_QUERY_LENGTH:
        raise ValueError(f"Query too long: {len(query)} chars (max {MAX_QUERY_LENGTH})")
    if not isinstance(top_k, int) or top_k < 1 or top_k > MAX_TOP_K:
        raise ValueError(f"top_k must be an integer between 1 and {MAX_TOP_K}")

    query = query.strip()
    logger.info("FAISS search (with embedding): '%s...' top_k=%d", query[:80], top_k)

    index, metadata = load_faiss_index()
    if index is None or metadata is None:
        logger.error("FAISS index not loaded — cannot search")
        return [], np.zeros(0, dtype=np.float32)

    # Create and normalize query embedding
    query_embedding = create_embedding(query)
    query_vector = np.array([query_embedding], dtype=np.float32)
    faiss.normalize_L2(query_vector)

    # FAISS search
    start = time.time()
    search_k = top_k * 10 if scripture_filter else top_k
    similarities, indices = index.search(query_vector, search_k)
    search_time = time.time() - start

    logger.debug("FAISS search: %.1fms (%d candidates)", search_time * 1000, search_k)

    batch_meta = (
        metadata.get_many([int(i) for i in indices[0] if i >= 0])
        if hasattr(metadata, "get_many")
        else None
    )
    results = []
    for sim, idx in zip(similarities[0], indices[0]):
        if idx < 0:
            continue
        chunk_meta = batch_meta.get(int(idx)) if batch_meta is not None else metadata[int(idx)]
        if chunk_meta is None:
            logger.warning("Metadata row missing for FAISS idx=%d", int(idx))
            continue
        if scripture_filter and chunk_meta.get("scripture") != scripture_filter:
            continue
        results.append({
            "scripture": chunk_meta.get("scripture", "Unknown"),
            "chunk_id": chunk_meta.get("chunk_id", ""),
            "text": chunk_meta.get("text", ""),
            "similarity": float(sim),
        })
        if len(results) >= top_k:
            break

    logger.info("Returning %d results for query '%s...'", len(results), query[:40])
    # Return the normalized vector (shape: (dim,)) alongside results
    return results, query_vector[0]


@lru_cache(maxsize=1000)
def search_scriptures_faiss_cached(
    query: str,
    top_k: int = 5,
    scripture_filter: Optional[str] = None,
) -> tuple:
    """
    Cached version with LRU eviction for repeated queries.
    Returns a tuple of dicts (treat as read-only — mutating cached results
    corrupts the cache).
    """
    results = search_scriptures_faiss(query, top_k, scripture_filter)
    # Shallow-copy each dict so callers get their own instance
    return tuple(dict(r) for r in results)


def main():
    """Interactive search interface with FAISS."""
    logging.basicConfig(
        level=logging.WARNING,  # Keep quiet in interactive mode
        format="%(levelname)s %(name)s: %(message)s",
    )
    print("AI Prabhupada RAG - FAISS Search (Phase 3)")
    print("=" * 50)

    while True:
        try:
            query = input("\n🔍 Enter search query (or 'quit' to exit): ").strip()
        except (KeyboardInterrupt, EOFError):
            print("\nGoodbye!")
            break

        if query.lower() in ["quit", "exit", "q"]:
            print("Goodbye!")
            break

        if not query:
            continue

        try:
            results = list(search_scriptures_faiss_cached(query, top_k=3))
        except Exception as e:
            print(f"Search failed: {e}")
            continue

        if not results:
            print("No results found.")
            continue

        print(f"\nTop {len(results)} results:\n")
        for i, result in enumerate(results, 1):
            print(f"{i}. [{result['scripture']}] (similarity: {result['similarity']:.3f})")
            print(f"   {result['text'][:200]}...")
            print()


if __name__ == "__main__":
    main()
