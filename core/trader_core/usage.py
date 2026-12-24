"""Account usage from Codex. Only explicitly timed, observed windows are shown."""
import asyncio
import math
import time


class PlanUsage:
    def __init__(self):
        self._windows = {}
        self.lock = asyncio.Lock()
        self.last_attempt = 0.0

    def _record(self, bucket, label, window):
        if not isinstance(window, dict):
            return
        minutes = window.get("windowDurationMins")
        percent = window.get("usedPercent")
        reset = window.get("resetsAt")
        if type(minutes) is not int or minutes not in (300, 10080):
            return
        if type(percent) not in (int, float) or not math.isfinite(percent) or not 0 <= percent <= 100:
            return
        now = int(time.time())
        if reset is not None and (type(reset) is not int or not now < reset < 253402300800):
            return
        key = (bucket, minutes)
        prior = self._windows.get(key)
        if prior and prior["resetsAt"] and prior["resetsAt"] > now:
            if reset is None:
                reset = prior["resetsAt"]
            if not label:
                label = prior["name"]
        self._windows[key] = dict(bucket=bucket, name=label or bucket, minutes=minutes,
                                  usedPercent=percent, resetsAt=reset, observedAt=now)

    def update(self, payload):
        """Merge sparse account/rateLimits/updated events and full RPC snapshots."""
        if not isinstance(payload, dict):
            return
        by_id = payload.get("rateLimitsByLimitId")
        snapshots = [("codex", payload.get("rateLimits"))]
        if isinstance(by_id, dict):
            snapshots.extend(by_id.items())
        for fallback, snapshot in snapshots:
            if not isinstance(snapshot, dict):
                continue
            bucket = snapshot.get("limitId") or fallback
            label = snapshot.get("limitName")
            if not isinstance(bucket, str) or not isinstance(label, (str, type(None))):
                continue
            for field in ("primary", "secondary"):
                self._record(bucket, label, snapshot.get(field))

    def observe_headers(self, headers):
        # A catalog response may carry the same usage headers as a Codex turn.
        for field in ("primary", "secondary"):
            prefix = f"x-codex-{field}-"
            try:
                reset = headers.get(prefix + "reset-at")
                self._record("codex", None, {
                    "windowDurationMins": int(headers[prefix + "window-minutes"]),
                    "usedPercent": float(headers[prefix + "used-percent"]),
                    "resetsAt": int(reset) if reset else None,
                })
            except (ValueError, KeyError, OverflowError):
                continue

    def windows(self):
        now = time.time()
        return [row for row in self._windows.values()
                if now < (row["resetsAt"] or row["observedAt"] + 900)]
