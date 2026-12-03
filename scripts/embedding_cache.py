#!/usr/bin/env python3
"""
SQLite-based cache for query embeddings (Phase 2 Optimization)
Eliminates redundant Voyage AI API calls by caching query embeddings

Usage:
    from embedding_cache import EmbeddingCache
    cache = EmbeddingCache()

    # Try to get cached embedding
    embedding = cache.get("What is dharma?")
    if not embedding:
        # Cache miss - call API
        embedding = call_voyage_api(...)
        cache.set("What is dharma?", embedding)

    # View statistics
    stats = cache.stats()
    print(f"Cache hit rate: {stats['cache_hit_rate']}%")
"""
import os
import sqlite3
import json
import hashlib
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Optional, List, Dict

_IN_MEM_CACHE_MAX = 512


class EmbeddingCache:
    """
    Persistent cache for query embeddings using SQLite (WAL + thread-local conn)
    with a fast in-memory LRU layer.
    Persists in DATA_DIR (Railway volume) when available so cache survives deploys.
    """

    def __init__(self, cache_file: str = "embeddings_cache.db"):
        """
        Initialize the embedding cache

        Args:
            cache_file: Name of SQLite database file (default: embeddings_cache.db)
        """
        data_dir = os.getenv("DATA_DIR")
        if data_dir and cache_file == "embeddings_cache.db":
            base_dir = Path(data_dir)
            base_dir.mkdir(parents=True, exist_ok=True)
            self.db_path = base_dir / cache_file
        else:
            self.db_path = Path(__file__).parent.parent / cache_file
        self._local = threading.local()
        self._mem_lock = threading.Lock()
        self._mem_cache: "OrderedDict[str, List[float]]" = OrderedDict()
        self._init_db()

    def _get_conn(self) -> sqlite3.Connection:
        """Return a thread-local SQLite connection with WAL mode and busy timeout."""
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            try:
                conn.execute("SELECT 1")
                return conn
            except sqlite3.ProgrammingError:
                self._local.conn = None

        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA journal_mode=WAL")
        self._local.conn = conn
        return conn

    def _init_db(self):
        """Initialize database schema if not exists"""
        conn = self._get_conn()
        conn.execute("""
            CREATE TABLE IF NOT EXISTS query_embeddings (
                query_hash TEXT PRIMARY KEY,
                query_text TEXT NOT NULL,
                embedding BLOB NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                access_count INTEGER DEFAULT 1,
                last_accessed TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.commit()

    def _hash_query(self, query: str) -> str:
        """Create consistent hash for query (case-insensitive, whitespace-normalized)."""
        normalized = query.strip().lower()
        return hashlib.md5(normalized.encode('utf-8')).hexdigest()

    def _mem_put(self, key: str, embedding: List[float]) -> None:
        with self._mem_lock:
            self._mem_cache[key] = embedding
            self._mem_cache.move_to_end(key)
            if len(self._mem_cache) > _IN_MEM_CACHE_MAX:
                self._mem_cache.popitem(last=False)

    def get(self, query: str) -> Optional[List[float]]:
        """Retrieve cached embedding for query (in-memory LRU → SQLite)."""
        query_hash = self._hash_query(query)

        with self._mem_lock:
            mem_hit = self._mem_cache.get(query_hash)
            if mem_hit is not None:
                self._mem_cache.move_to_end(query_hash)
                return mem_hit

        conn = self._get_conn()
        cursor = conn.execute(
            "SELECT embedding FROM query_embeddings WHERE query_hash = ?",
            (query_hash,)
        )
        result = cursor.fetchone()

        if result:
            try:
                conn.execute("""
                    UPDATE query_embeddings
                    SET access_count = access_count + 1,
                        last_accessed = CURRENT_TIMESTAMP
                    WHERE query_hash = ?
                """, (query_hash,))
                conn.commit()
            except sqlite3.OperationalError:
                pass  # Non-critical stats update
            embedding = json.loads(result[0])
            self._mem_put(query_hash, embedding)
            return embedding
        return None

    def set(self, query: str, embedding: List[float]):
        """Store query embedding in memory + SQLite cache."""
        query_hash = self._hash_query(query)
        self._mem_put(query_hash, embedding)

        conn = self._get_conn()
        conn.execute("""
            INSERT OR REPLACE INTO query_embeddings
            (query_hash, query_text, embedding, created_at, access_count, last_accessed)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP, 1, CURRENT_TIMESTAMP)
        """, (query_hash, query, json.dumps(embedding)))
        conn.commit()

    def stats(self) -> Dict:
        """Get cache statistics."""
        conn = self._get_conn()
        cursor = conn.execute("""
            SELECT
                COUNT(*) as total_queries,
                SUM(access_count) as total_accesses,
                AVG(access_count) as avg_accesses
            FROM query_embeddings
        """)
        result = cursor.fetchone()

        total_queries = result[0] or 0
        total_accesses = result[1] or 0
        avg_accesses = result[2] or 0

        api_calls_saved = max(0, total_accesses - total_queries)
        cache_hit_rate = (api_calls_saved / total_accesses * 100) if total_accesses > 0 else 0

        cost_per_query = 0.0012
        cost_saved = api_calls_saved * cost_per_query

        return {
            "total_unique_queries": total_queries,
            "total_accesses": total_accesses,
            "avg_accesses_per_query": round(avg_accesses, 2),
            "cache_hit_rate": round(cache_hit_rate, 1),
            "api_calls_saved": api_calls_saved,
            "cost_saved": round(cost_saved, 4)
        }

    def clear(self):
        """Clear all cached embeddings"""
        with self._mem_lock:
            self._mem_cache.clear()
        conn = self._get_conn()
        conn.execute("DELETE FROM query_embeddings")
        conn.commit()

    def size(self) -> int:
        """Get number of cached queries."""
        conn = self._get_conn()
        cursor = conn.execute("SELECT COUNT(*) FROM query_embeddings")
        result = cursor.fetchone()
        return result[0] if result else 0


# Global cache instance (singleton pattern)
_cache_instance = None


def get_cache() -> EmbeddingCache:
    """
    Get global cache instance (singleton)

    Returns:
        EmbeddingCache instance
    """
    global _cache_instance
    if _cache_instance is None:
        _cache_instance = EmbeddingCache()
    return _cache_instance


if __name__ == "__main__":
    # Test the cache
    print("Testing EmbeddingCache...")

    cache = EmbeddingCache("test_cache.db")

    # Test set/get
    test_embedding = [0.1, 0.2, 0.3] * 683  # Mock 2048-dim embedding
    cache.set("What is dharma?", test_embedding)

    retrieved = cache.get("What is dharma?")
    assert retrieved == test_embedding, "Cache set/get failed!"

    # Test case-insensitive
    retrieved2 = cache.get("WHAT IS DHARMA?")
    assert retrieved2 == test_embedding, "Case-insensitive lookup failed!"

    # Test stats
    cache.get("What is dharma?")  # Access again
    stats = cache.stats()
    print(f"✅ Cache working! Stats: {stats}")

    # Cleanup
    test_db = Path(__file__).parent.parent / "test_cache.db"
    if test_db.exists():
        test_db.unlink()
    print("✅ All tests passed!")
