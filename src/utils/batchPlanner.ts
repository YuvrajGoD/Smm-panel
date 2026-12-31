export type DeliveryCurveKey =
  | 'direct'
  | 'natural'
  | 'viral_burst'
  | 'slow_burn'
  | 'wave_pulse'
  | 'steady_drip';

export interface DeliveryCurveProfile {
  key: DeliveryCurveKey;
  label: string;
  shortLabel: string;
  tagline: string;
  durationLabel: string;
  badge?: string;
  /** Relative share weights for each wave (sum does not need to equal 1 exactly; normalized internally) */
  weights: number[];
  /** Default spacing between waves in minutes */
  defaultIntervalMinutes: number;
  /** Default organic jitter percentage (0–40) */
  defaultJitterPercent: number;
}

export const DELIVERY_CURVE_PROFILES: readonly DeliveryCurveProfile[] = [
  {
    key: 'direct',
    label: 'Direct / Instant',
    shortLabel: 'Direct',
    tagline: 'Send 100% right away in one shot',
    durationLabel: 'Instant',
    weights: [1],
    defaultIntervalMinutes: 1,
    defaultJitterPercent: 0,
  },
  {
    key: 'natural',
    label: 'Natural Organic',
    shortLabel: 'Natural',
    tagline: 'Organic waves (~100–120) every ~10 mins',
    durationLabel: '~100–120 / 10m',
    badge: 'Recommended',
    weights: [0.95, 1.08, 0.99, 1.12, 0.96, 1.11, 1.02, 1.14, 1.03],
    defaultIntervalMinutes: 10,
    defaultJitterPercent: 15,
  },
  {
    key: 'viral_burst',
    label: 'Early Viral Spike',
    shortLabel: 'Viral Spike',
    tagline: 'Strong opening push, gentle taper',
    durationLabel: '~1.5 hours',
    weights: [0.35, 0.25, 0.18, 0.12, 0.1],
    defaultIntervalMinutes: 20,
    defaultJitterPercent: 10,
  },
  {
    key: 'slow_burn',
    label: 'Slow Burn',
    shortLabel: 'Slow Burn',
    tagline: 'Starts quiet, builds real momentum',
    durationLabel: '~4 hours',
    weights: [0.08, 0.12, 0.18, 0.26, 0.36],
    defaultIntervalMinutes: 60,
    defaultJitterPercent: 10,
  },
  {
    key: 'wave_pulse',
    label: 'Double Wave',
    shortLabel: 'Double Wave',
    tagline: 'Two peaks like reposts & shares',
    durationLabel: '~3 hours',
    weights: [0.12, 0.28, 0.12, 0.3, 0.18],
    defaultIntervalMinutes: 40,
    defaultJitterPercent: 12,
  },
  {
    key: 'steady_drip',
    label: 'All-Day Steady',
    shortLabel: 'All-Day',
    tagline: 'Calm, even growth across 6 waves',
    durationLabel: '~6 hours',
    weights: [0.16, 0.17, 0.17, 0.17, 0.17, 0.16],
    defaultIntervalMinutes: 72,
    defaultJitterPercent: 6,
  },
] as const;

const PROFILE_BY_KEY = new Map<DeliveryCurveKey, DeliveryCurveProfile>(
  DELIVERY_CURVE_PROFILES.map((p) => [p.key, p])
);

export function isValidDeliveryCurveKey(value: unknown): value is DeliveryCurveKey {
  return typeof value === 'string' && PROFILE_BY_KEY.has(value as DeliveryCurveKey);
}

export function getDeliveryCurveProfile(key?: DeliveryCurveKey | string | null): DeliveryCurveProfile {
  if (key && PROFILE_BY_KEY.has(key as DeliveryCurveKey)) {
    return PROFILE_BY_KEY.get(key as DeliveryCurveKey)!;
  }
  return PROFILE_BY_KEY.get('natural')!;
}

export interface PlannedBatch {
  batchIndex: number;
  totalBatches: number;
  quantity: number;
  scheduledAtMs: number;
}

export const MAX_BATCHES_PER_ORDER = 50;
export const MAX_BATCH_JITTER_PERCENT = 40;
export const MAX_BATCH_INTERVAL_MINUTES = 1440; // 24 hours

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Distributes `totalQty` across `rawWeights` using largest-remainder rounding,
 * while guaranteeing every bucket is >= `minQty` and sum === totalQty.
 */
function distributeWeightedQuantities(
  totalQty: number,
  rawWeights: number[],
  minQty: number
): number[] {
  const count = Math.min(rawWeights.length, Math.max(1, Math.floor(totalQty / minQty)));
  if (count <= 1) return [totalQty];

  // Collapse weights down cleanly if totalQty can only hold fewer waves than rawWeights.length.
  const weights =
    count === rawWeights.length
      ? rawWeights.slice()
      : Array.from({ length: count }, (_, idx) => {
          const start = Math.floor((idx * rawWeights.length) / count);
          const end = Math.max(start + 1, Math.floor(((idx + 1) * rawWeights.length) / count));
          let sum = 0;
          for (let j = start; j < end; j++) sum += rawWeights[j];
          return sum;
        });

  const weightSum = weights.reduce((acc, w) => acc + Math.max(0.01, w), 0);
  const exact = weights.map((w) => (Math.max(0.01, w) / weightSum) * totalQty);
  const floors = exact.map((val) => Math.floor(val));
  let remainder = totalQty - floors.reduce((a, b) => a + b, 0);

  const byFraction = exact
    .map((val, idx) => ({ idx, frac: val - floors[idx] }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remainder; i++) {
    floors[byFraction[i % byFraction.length].idx] += 1;
  }

  // Enforce per-batch minQty by borrowing only from buckets strictly above minQty.
  for (let i = 0; i < floors.length; i++) {
    while (floors[i] < minQty) {
      let donorIdx = -1;
      let donorMax = minQty;
      for (let j = 0; j < floors.length; j++) {
        if (floors[j] > donorMax) {
          donorMax = floors[j];
          donorIdx = j;
        }
      }
      if (donorIdx === -1) break;
      const move = Math.min(minQty - floors[i], floors[donorIdx] - minQty);
      floors[i] += move;
      floors[donorIdx] -= move;
    }
  }

  return floors;
}

/**
 * Splits a single customer order quantity into organic, staggered batches.
 * Guarantees:
 * - sum(batch.quantity) === totalQuantity ALWAYS
 * - First batch (batchIndex = 1) is ALWAYS scheduled immediately at nowMs
 * - Subsequent batches are spaced >= 1 minute apart in strictly ascending order
 * - If curve === 'direct', always returns a single immediate batch
 * - If splitting isn't appropriate (disabled, too small, or below 2x minQuantity), returns a single immediate batch
 */
export function planOrderBatches(params: {
  totalQuantity: number;
  batchSize?: number | null;
  intervalMinutes?: number | null;
  jitterPercent?: number | null;
  minQuantity?: number | null;
  curve?: DeliveryCurveKey | null;
  nowMs?: number;
  /** Optional deterministic RNG returning [0, 1) for tests or live preview */
  rng?: () => number;
}): PlannedBatch[] {
  const totalQty = Math.floor(params.totalQuantity);
  const nowMs = params.nowMs ?? Date.now();
  if (!Number.isFinite(totalQty) || totalQty <= 0) return [];

  if (params.curve === 'direct') {
    return [
      {
        batchIndex: 1,
        totalBatches: 1,
        quantity: totalQty,
        scheduledAtMs: nowMs,
      },
    ];
  }

  const minQty = Math.max(1, Math.floor(params.minQuantity ?? 1));
  const rng = params.rng ?? Math.random;

  // Weighted curve mode (customer selected one of the 5 staggered chart shapes)
  if (params.curve && isValidDeliveryCurveKey(params.curve)) {
    const profile = getDeliveryCurveProfile(params.curve);
    if (totalQty < minQty * 2) {
      return [
        {
          batchIndex: 1,
          totalBatches: 1,
          quantity: totalQty,
          scheduledAtMs: nowMs,
        },
      ];
    }

    const rawBatchSize = Math.floor(params.batchSize ?? 0);
    const shouldScaleEvenByBatchSize =
      (params.curve === 'natural' || params.curve === 'steady_drip') &&
      rawBatchSize > 0;
    const maxWavesByMin = Math.max(1, Math.floor(totalQty / minQty));
    const effectiveJitter = clampInt(
      params.jitterPercent ?? profile.defaultJitterPercent,
      0,
      MAX_BATCH_JITTER_PERCENT
    );
    let effectiveWeights = profile.weights;
    if (shouldScaleEvenByBatchSize) {
      if (params.curve === 'natural' && effectiveJitter > 0) {
        // When batchSize is close to minQty (e.g. both 100), leave ~11% headroom via exact integer math
        // so waves vary organically (~101–122) instead of flat identical 100s.
        const desiredBase = Math.max(minQty, rawBatchSize);
        const targetAvgWave =
          desiredBase <= Math.floor((minQty * 105) / 100)
            ? Math.ceil((minQty * 111) / 100)
            : desiredBase;
        const waveCount = Math.min(
          MAX_BATCHES_PER_ORDER,
          maxWavesByMin,
          Math.max(1, Math.floor(totalQty / targetAvgWave))
        );
        const naturalPattern = [0.95, 1.08, 0.99, 1.12, 0.96, 1.11, 1.02, 1.14, 1.03];
        effectiveWeights = Array.from(
          { length: waveCount },
          (_, idx) => naturalPattern[idx % naturalPattern.length]
        );
      } else {
        effectiveWeights = Array.from(
          {
            length: Math.min(
              MAX_BATCHES_PER_ORDER,
              maxWavesByMin,
              Math.max(1, Math.ceil(totalQty / Math.max(minQty, rawBatchSize)))
            ),
          },
          () => 1
        );
      }
    }

    const quantities = distributeWeightedQuantities(totalQty, effectiveWeights, minQty);
    if (quantities.length <= 1) {
      return [
        {
          batchIndex: 1,
          totalBatches: 1,
          quantity: totalQty,
          scheduledAtMs: nowMs,
        },
      ];
    }

    const jitterPct = clampInt(
      params.jitterPercent ?? profile.defaultJitterPercent,
      0,
      MAX_BATCH_JITTER_PERCENT
    );

    // Subtle organic size variation for the 'natural' curve while keeping exact sum and minQty
    if (params.curve === 'natural' && jitterPct > 0 && quantities.length >= 2) {
      const capSwingPct = Math.min(jitterPct, 20);
      for (let pass = 0; pass < 2; pass++) {
        const offset = pass % 2;
        for (let i = offset; i < quantities.length - 1; i += 2) {
          const a = quantities[i];
          const b = quantities[i + 1];
          const deltaRange = Math.min(
            Math.floor((a * capSwingPct) / 100),
            Math.floor((b * capSwingPct) / 100)
          );
          if (deltaRange <= 0) continue;
          const desired = Math.round((rng() * 2 - 1) * deltaRange);
          const minDelta = Math.max(-(a - minQty), -(deltaRange));
          const maxDelta = Math.min(b - minQty, deltaRange);
          if (minDelta > maxDelta) continue;
          const delta = Math.max(minDelta, Math.min(maxDelta, desired));
          quantities[i] = a + delta;
          quantities[i + 1] = b - delta;
        }
      }
    }

    const baseIntervalMin = clampInt(
      params.intervalMinutes ?? profile.defaultIntervalMinutes,
      1,
      MAX_BATCH_INTERVAL_MINUTES
    );
    const intervalMs = baseIntervalMin * 60_000;
    const batches: PlannedBatch[] = [];
    let prevScheduledAt = nowMs;

    for (let i = 0; i < quantities.length; i++) {
      let scheduledAtMs = nowMs;
      if (i > 0) {
        let stepMs = intervalMs;
        if (jitterPct > 0) {
          const variance = (rng() * 2 - 1) * (jitterPct / 100);
          stepMs = Math.max(60_000, Math.round(intervalMs * (1 + variance)));
        }
        scheduledAtMs = prevScheduledAt + stepMs;
        prevScheduledAt = scheduledAtMs;
      }
      batches.push({
        batchIndex: i + 1,
        totalBatches: quantities.length,
        quantity: quantities[i],
        scheduledAtMs,
      });
    }

    return batches;
  }

  // Legacy fixed-size batch mode (when no explicit curve key is passed)
  const rawBatchSize = Math.floor(params.batchSize ?? 0);
  const intervalMinutes = clampInt(
    params.intervalMinutes ?? 0,
    1,
    MAX_BATCH_INTERVAL_MINUTES
  );

  // If batching isn't configured or total doesn't need splitting, send in one immediate batch.
  if (rawBatchSize <= 0 || totalQty <= rawBatchSize || totalQty < minQty * 2) {
    return [
      {
        batchIndex: 1,
        totalBatches: 1,
        quantity: totalQty,
        scheduledAtMs: nowMs,
      },
    ];
  }

  // Ensure each batch respects both the provider's minQuantity and the max-batches safety cap.
  const effectiveBatchSize = Math.max(
    minQty,
    rawBatchSize,
    Math.ceil(totalQty / MAX_BATCHES_PER_ORDER)
  );
  const maxAllowedBatches = Math.max(1, Math.floor(totalQty / minQty));
  const count = Math.min(
    MAX_BATCHES_PER_ORDER,
    maxAllowedBatches,
    Math.max(1, Math.ceil(totalQty / effectiveBatchSize))
  );

  if (count <= 1) {
    return [
      {
        batchIndex: 1,
        totalBatches: 1,
        quantity: totalQty,
        scheduledAtMs: nowMs,
      },
    ];
  }

  const jitterPct = clampInt(params.jitterPercent ?? 0, 0, MAX_BATCH_JITTER_PERCENT);

  // Start with evenly divided integer quantities summing to totalQty.
  const baseQty = Math.floor(totalQty / count);
  const remainder = totalQty - baseQty * count;
  const quantities = Array.from({ length: count }, (_, idx) =>
    baseQty + (idx < remainder ? 1 : 0)
  );

  // Apply natural size variation by transferring deltas between pairs so the sum never changes
  // and every batch stays >= minQty.
  if (jitterPct > 0 && count >= 2) {
    for (let i = 0; i < count; i += 2) {
      if (i + 1 >= count) break;
      const a = quantities[i];
      const b = quantities[i + 1];
      const maxDeltaA = Math.min(
        Math.floor((a * jitterPct) / 100),
        Math.max(0, a - minQty)
      );
      const maxDeltaB = Math.min(
        Math.floor((b * jitterPct) / 100),
        Math.max(0, b - minQty)
      );
      const maxSwing = Math.min(maxDeltaA, maxDeltaB);
      if (maxSwing <= 0) continue;
      const delta = Math.round((rng() * 2 - 1) * maxSwing);
      quantities[i] = a + delta;
      quantities[i + 1] = b - delta;
    }
  }

  // Schedule batch #1 immediately; stagger remaining batches with optional natural timing jitter.
  const intervalMs = intervalMinutes * 60_000;
  const minStepMs = 60_000;
  const batches: PlannedBatch[] = [];
  let prevScheduledAt = nowMs;

  for (let i = 0; i < count; i++) {
    let scheduledAtMs = nowMs;
    if (i > 0) {
      let stepMs = intervalMs;
      if (jitterPct > 0) {
        const variance = (rng() * 2 - 1) * (jitterPct / 100);
        stepMs = Math.max(minStepMs, Math.round(intervalMs * (1 + variance)));
      }
      scheduledAtMs = prevScheduledAt + stepMs;
      prevScheduledAt = scheduledAtMs;
    }
    batches.push({
      batchIndex: i + 1,
      totalBatches: count,
      quantity: quantities[i],
      scheduledAtMs,
    });
  }

  return batches;
}

/** Deterministic PRNG for stable UI preview examples */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export interface CurvePreviewPoint {
  batchIndex: number;
  offsetMinutes: number;
  quantity: number;
  cumulativeQuantity: number;
}

export function buildCurvePreviewPoints(params: {
  curve: DeliveryCurveKey;
  totalQuantity: number;
  minQuantity?: number | null;
  batchSize?: number | null;
  intervalMinutes?: number | null;
  jitterPercent?: number | null;
}): CurvePreviewPoint[] {
  const start = 1_700_000_000_000;
  const safeTotal = Math.max(1, Math.floor(params.totalQuantity || 1000));
  const planned = planOrderBatches({
    totalQuantity: safeTotal,
    curve: params.curve,
    batchSize: params.batchSize,
    minQuantity: params.minQuantity,
    intervalMinutes: params.intervalMinutes,
    jitterPercent: params.jitterPercent,
    nowMs: start,
    rng: createSeededRng(42),
  });
  let running = 0;
  return planned.map((b) => {
    running += b.quantity;
    return {
      batchIndex: b.batchIndex,
      offsetMinutes: Math.round((b.scheduledAtMs - start) / 60_000),
      quantity: b.quantity,
      cumulativeQuantity: running,
    };
  });
}

export function formatOffsetLabel(offsetMinutes: number): string {
  if (offsetMinutes <= 0) return 'now';
  if (offsetMinutes < 60) return `+${offsetMinutes}m`;
  const hrs = offsetMinutes / 60;
  return Number.isInteger(hrs) ? `+${hrs}h` : `+${hrs.toFixed(1)}h`;
}

export interface OrderGraphSourceBatch {
  batchIndex: number;
  totalBatches: number;
  quantity: number;
  scheduledAt: string;
  status: string;
  remains: number;
  completedQuantity: number;
}

export interface OrderGraphPoint {
  waveIndex: number;
  totalWaves: number;
  targetQuantity: number;
  cumulativeTarget: number;
  completedQuantity: number;
  cumulativeCompleted: number;
  scheduledAt: string;
  offsetMinutes: number;
  status: 'scheduled' | 'delivering' | 'completed' | 'partial' | 'failed' | 'cancelled';
}

function mapBatchStatusToCustomer(
  rawStatus: string,
  orderStatus: string
): OrderGraphPoint['status'] {
  if (orderStatus === 'Completed' && rawStatus !== 'cancelled' && rawStatus !== 'failed') {
    return 'completed';
  }
  switch (rawStatus) {
    case 'completed':
      return 'completed';
    case 'dispatching':
    case 'dispatched':
      return 'delivering';
    case 'partial':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'scheduled';
  }
}

/**
 * Builds a customer-safe delivery growth graph timeline for any order.
 * Never includes provider IDs, costs, profits, or internal error details.
 * Guarantees that completed orders trace the exact chosen curve shape up to 100%.
 */
export function buildCustomerOrderGraphPoints(params: {
  order: {
    quantity: number;
    remains: number;
    completedQuantity?: number;
    status: string;
    createdAt: string;
    deliveryCurve?: DeliveryCurveKey | null;
  };
  batches?: OrderGraphSourceBatch[];
  minWaveQuantity?: number | null;
}): OrderGraphPoint[] {
  const { order } = params;
  const totalQty = Math.max(1, Math.floor(order.quantity || 1));
  const orderCreatedMs = Date.parse(order.createdAt) || Date.now();
  const isOrderCompleted = order.status === 'Completed';
  const isOrderFailed = order.status === 'Failed';
  const isOrderCancelled = order.status === 'Cancelled';

  if (params.batches && params.batches.length > 0) {
    const sorted = [...params.batches].sort((a, b) => a.batchIndex - b.batchIndex);
    const baseMs = Date.parse(sorted[0].scheduledAt) || orderCreatedMs;
    const totalWaves = sorted.length;
    let cumulativeTarget = 0;
    let cumulativeCompleted = 0;

    return sorted.map((b, idx) => {
      const targetQuantity = Math.max(0, Math.floor(b.quantity));
      cumulativeTarget += targetQuantity;

      const status = mapBatchStatusToCustomer(b.status, order.status);
      let completedQuantity = 0;
      if (status === 'completed' || isOrderCompleted) {
        completedQuantity =
          status === 'cancelled' || status === 'failed'
            ? Math.max(0, Math.min(targetQuantity, Math.floor(b.completedQuantity || 0)))
            : targetQuantity;
      } else if (status === 'delivering' || status === 'partial') {
        const reported = Math.floor(b.completedQuantity || 0);
        const fromRemains = Math.max(0, targetQuantity - Math.max(0, Math.floor(b.remains || 0)));
        completedQuantity = Math.max(0, Math.min(targetQuantity, Math.max(reported, fromRemains)));
      }
      cumulativeCompleted += completedQuantity;

      const schedMs = Date.parse(b.scheduledAt) || baseMs;
      const offsetMinutes = idx === 0 ? 0 : Math.max(0, Math.round((schedMs - baseMs) / 60_000));

      return {
        waveIndex: idx + 1,
        totalWaves,
        targetQuantity,
        cumulativeTarget,
        completedQuantity,
        cumulativeCompleted,
        scheduledAt: b.scheduledAt,
        offsetMinutes,
        status,
      };
    });
  }

  // Fallback for direct orders or historical orders without batch rows
  const curveKey: DeliveryCurveKey = isValidDeliveryCurveKey(order.deliveryCurve)
    ? order.deliveryCurve
    : 'direct';
  const totalCompleted = isOrderCompleted
    ? totalQty
    : isOrderFailed || isOrderCancelled
      ? Math.max(0, Math.min(totalQty, Math.floor(order.completedQuantity ?? 0)))
      : Math.max(
          0,
          Math.min(
            totalQty,
            typeof order.completedQuantity === 'number' && order.completedQuantity > 0
              ? Math.floor(order.completedQuantity)
              : totalQty - Math.max(0, Math.floor(order.remains || 0))
          )
        );

  if (curveKey === 'direct') {
    const status: OrderGraphPoint['status'] = isOrderCompleted
      ? 'completed'
      : isOrderFailed
        ? 'failed'
        : isOrderCancelled
          ? 'cancelled'
          : order.status === 'Partial'
            ? 'partial'
            : totalCompleted > 0 || order.status === 'In Progress' || order.status === 'Processing'
              ? 'delivering'
              : 'scheduled';
    return [
      {
        waveIndex: 1,
        totalWaves: 1,
        targetQuantity: totalQty,
        cumulativeTarget: totalQty,
        completedQuantity: totalCompleted,
        cumulativeCompleted: totalCompleted,
        scheduledAt: new Date(orderCreatedMs).toISOString(),
        offsetMinutes: 0,
        status,
      },
    ];
  }

  const preview = buildCurvePreviewPoints({
    curve: curveKey,
    totalQuantity: totalQty,
    minQuantity: params.minWaveQuantity && params.minWaveQuantity > 0 ? params.minWaveQuantity : 100,
  });
  let remainingDelivered = totalCompleted;
  let cumulativeCompleted = 0;

  return preview.map((pt, idx) => {
    const completedQuantity = isOrderCompleted
      ? pt.quantity
      : Math.max(0, Math.min(pt.quantity, remainingDelivered));
    remainingDelivered = Math.max(0, remainingDelivered - completedQuantity);
    cumulativeCompleted += completedQuantity;

    const status: OrderGraphPoint['status'] = isOrderCompleted
      ? 'completed'
      : isOrderFailed && completedQuantity === 0
        ? 'failed'
        : isOrderCancelled && completedQuantity === 0
          ? 'cancelled'
          : completedQuantity >= pt.quantity
            ? 'completed'
            : completedQuantity > 0
              ? 'delivering'
              : idx === 0 && (order.status === 'In Progress' || order.status === 'Processing')
                ? 'delivering'
                : 'scheduled';

    return {
      waveIndex: pt.batchIndex,
      totalWaves: preview.length,
      targetQuantity: pt.quantity,
      cumulativeTarget: pt.cumulativeQuantity,
      completedQuantity,
      cumulativeCompleted,
      scheduledAt: new Date(orderCreatedMs + pt.offsetMinutes * 60_000).toISOString(),
      offsetMinutes: pt.offsetMinutes,
      status,
    };
  });
}
