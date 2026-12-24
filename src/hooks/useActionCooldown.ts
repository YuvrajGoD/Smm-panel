import { useCallback, useEffect, useState } from 'react';
import {
  ACTION_RATE_LIMITS,
  type ActionRateLimitKey,
  applyForcedCooldown,
  checkAndRecordAction,
  formatCooldownLabel,
  getActionRetryAfterSeconds,
  loadActionBuckets,
  saveActionBuckets,
} from '../utils/rateLimitPolicy';

export { formatCooldownLabel };

function computeRemainingMap(keys: readonly ActionRateLimitKey[]): Record<ActionRateLimitKey, number> {
  const nowMs = Date.now();
  const state = loadActionBuckets(undefined, nowMs);
  const next = {} as Record<ActionRateLimitKey, number>;
  for (const key of keys) {
    next[key] = getActionRetryAfterSeconds(state, key, nowMs);
  }
  return next;
}

export function useActionCooldowns<K extends ActionRateLimitKey>(keys: readonly K[]) {
  const keySignature = keys.join('|');
  const [remainingMap, setRemainingMap] = useState<Record<ActionRateLimitKey, number>>(() =>
    computeRemainingMap(keys)
  );

  const hasActiveCooldown = keys.some((k) => (remainingMap[k] ?? 0) > 0);

  useEffect(() => {
    setRemainingMap(computeRemainingMap(keySignature ? (keySignature.split('|') as K[]) : []));
  }, [keySignature]);

  useEffect(() => {
    if (!hasActiveCooldown) return;
    const activeKeys = keySignature ? (keySignature.split('|') as K[]) : [];
    const timer = window.setInterval(() => {
      const updated = computeRemainingMap(activeKeys);
      setRemainingMap(updated);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveCooldown, keySignature]);

  const getRemaining = useCallback(
    (actionKey: K): number => remainingMap[actionKey] ?? 0,
    [remainingMap]
  );

  const consume = useCallback(
    (actionKey: K): { allowed: boolean; retryAfterSeconds: number; message?: string } => {
      const nowMs = Date.now();
      const state = loadActionBuckets(undefined, nowMs);
      const result = checkAndRecordAction(state, actionKey, nowMs);
      saveActionBuckets(state, undefined, nowMs);

      setRemainingMap((prev) => ({
        ...prev,
        [actionKey]: result.allowed ? result.cooldownActiveSeconds : result.retryAfterSeconds,
      }));

      if (!result.allowed) {
        const label = ACTION_RATE_LIMITS[actionKey].label;
        return {
          allowed: false,
          retryAfterSeconds: result.retryAfterSeconds,
          message: `Too many ${label.toLowerCase()} attempts. Please wait ${result.retryAfterSeconds}s and try again.`,
        };
      }

      return { allowed: true, retryAfterSeconds: 0 };
    },
    []
  );

  const applyServerCooldown = useCallback((actionKey: K, retryAfterSeconds: number): number => {
    const nowMs = Date.now();
    const state = loadActionBuckets(undefined, nowMs);
    const applied = applyForcedCooldown(state, actionKey, retryAfterSeconds, nowMs);
    saveActionBuckets(state, undefined, nowMs);
    setRemainingMap((prev) => ({
      ...prev,
      [actionKey]: applied,
    }));
    return applied;
  }, []);

  return {
    getRemaining,
    consume,
    applyServerCooldown,
  };
}

export function useActionCooldown<K extends ActionRateLimitKey>(actionKey: K) {
  const [singleKeys] = useState<readonly [K]>(() => [actionKey]);
  const { getRemaining, consume, applyServerCooldown } = useActionCooldowns(singleKeys);
  const remainingSeconds = getRemaining(actionKey);

  return {
    remainingSeconds,
    isCoolingDown: remainingSeconds > 0,
    consume: () => consume(actionKey),
    applyServerCooldown: (retryAfterSeconds: number) => applyServerCooldown(actionKey, retryAfterSeconds),
  };
}
