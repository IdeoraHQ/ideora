export type RequestPendingTier = 'fresh' | 'nudge_48h' | 'escalated_7d' | 'stale_14d';

export interface RequestPendingAge {
  daysPending: number;
  label: string;
  tier: RequestPendingTier;
}

export function getRequestPendingAge(
  createdAtIso: string,
  nowMs: number = Date.now()
): RequestPendingAge {
  const createdMs = Date.parse(createdAtIso);
  if (Number.isNaN(createdMs) || createdMs > nowMs) {
    return {
      daysPending: 0,
      label: 'Today',
      tier: 'fresh',
    };
  }

  const elapsedHours = (nowMs - createdMs) / 3_600_000;
  const daysPending = Math.floor(elapsedHours / 24);

  if (daysPending >= 14) {
    return {
      daysPending,
      label: `Waiting ${daysPending}d (14d+)`,
      tier: 'stale_14d',
    };
  }
  if (daysPending >= 7) {
    return {
      daysPending,
      label: `Waiting ${daysPending}d`,
      tier: 'escalated_7d',
    };
  }
  if (elapsedHours >= 48) {
    return {
      daysPending: Math.max(daysPending, 2),
      label: `Waiting ${Math.max(daysPending, 2)}d`,
      tier: 'nudge_48h',
    };
  }

  return {
    daysPending,
    label: daysPending >= 1 ? `${daysPending}d ago` : 'New',
    tier: 'fresh',
  };
}
