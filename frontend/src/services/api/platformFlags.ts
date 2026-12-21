import { supabase } from '@/services/supabase/client';

export interface PublicPlatformFlags {
  allowNewRegistrations: boolean;
  feedbackPromptEnabled: boolean;
  maintenanceModeEnabled: boolean;
  maintenanceMessage: string;
}

export const DEFAULT_PLATFORM_FLAGS: PublicPlatformFlags = {
  allowNewRegistrations: true,
  feedbackPromptEnabled: true,
  maintenanceModeEnabled: false,
  maintenanceMessage: 'Scheduled maintenance is in progress.',
};

export const PLATFORM_FLAGS_REFRESH_EVENT = 'ideora:platform-flags:refresh';

let cachedFlags: { data: PublicPlatformFlags; timestamp: number } | null = null;
const CACHE_TTL_MS = 30_000;

export function invalidatePlatformFlagsCache(): void {
  cachedFlags = null;
}

export function triggerPlatformFlagsRefresh(): void {
  invalidatePlatformFlagsCache();
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(PLATFORM_FLAGS_REFRESH_EVENT));
  } catch {
    // Ignore dispatch errors
  }
}

export function onPlatformFlagsRefresh(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = () => handler();
  window.addEventListener(PLATFORM_FLAGS_REFRESH_EVENT, listener);
  return () => {
    window.removeEventListener(PLATFORM_FLAGS_REFRESH_EVENT, listener);
  };
}

/**
 * Fetch non-sensitive global platform flags from Supabase via SECURITY DEFINER RPC.
 * Degrades safely to DEFAULT_PLATFORM_FLAGS if the migration is not yet applied.
 */
export async function fetchPublicPlatformFlags(
  options: { force?: boolean } = {}
): Promise<PublicPlatformFlags> {
  if (!options.force && cachedFlags && Date.now() - cachedFlags.timestamp < CACHE_TTL_MS) {
    return cachedFlags.data;
  }

  try {
    const { data, error } = await (
      supabase.rpc as unknown as (
        fn: string
      ) => Promise<{ data: unknown; error: Error | null }>
    )('get_public_platform_flags');

    if (error) throw error;

    const row = (Array.isArray(data) ? data[0] : data) as
      | {
          allow_new_registrations?: boolean | null;
          feedback_prompt_enabled?: boolean | null;
          maintenance_mode_enabled?: boolean | null;
          maintenance_message?: string | null;
        }
      | undefined;

    const resolved: PublicPlatformFlags = {
      allowNewRegistrations:
        typeof row?.allow_new_registrations === 'boolean'
          ? row.allow_new_registrations
          : DEFAULT_PLATFORM_FLAGS.allowNewRegistrations,
      feedbackPromptEnabled:
        typeof row?.feedback_prompt_enabled === 'boolean'
          ? row.feedback_prompt_enabled
          : DEFAULT_PLATFORM_FLAGS.feedbackPromptEnabled,
      maintenanceModeEnabled: row?.maintenance_mode_enabled === true,
      maintenanceMessage:
        row?.maintenance_message?.trim() || DEFAULT_PLATFORM_FLAGS.maintenanceMessage,
    };

    cachedFlags = { data: resolved, timestamp: Date.now() };
    return resolved;
  } catch {
    return cachedFlags?.data ?? { ...DEFAULT_PLATFORM_FLAGS };
  }
}
