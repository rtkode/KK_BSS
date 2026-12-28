"""A small in-process sliding-window limiter (sign-in attempts, the public Store API...).

Good enough for a single API instance. When the API runs on several instances this moves to
Redis (planned with the job queue in Milestone 4).
"""

from __future__ import annotations

import threading
import time
from collections import deque


class RateLimiter:
    def __init__(self, limit: int, window_seconds: float = 60.0) -> None:
        self.limit = limit
        self.window = window_seconds
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._swept = time.monotonic()

    def allow(self, key: str) -> bool:
        return self.take(key)[0]

    def take(self, key: str, limit: int | None = None) -> tuple[bool, int]:
        """Count a call: whether it is allowed, and how many are left in this window. `limit`:
        this caller's own, instead of the limiter's."""
        limit = self.limit if limit is None else limit
        now = time.monotonic()
        with self._lock:
            if now - self._swept > self.window:
                self._sweep(now)
            hits = self._hits.setdefault(key, deque())
            while hits and now - hits[0] > self.window:
                hits.popleft()
            if len(hits) >= limit:
                return False, 0
            hits.append(now)
            return True, limit - len(hits)

    def _sweep(self, now: float) -> None:
        """Forget callers not seen for a whole window, so many addresses can't fill the memory."""
        self._swept = now
        for k in [k for k, h in self._hits.items() if not h or now - h[-1] > self.window]:
            del self._hits[k]
