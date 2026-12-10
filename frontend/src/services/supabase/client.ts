import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database.types';
import { inspectResponseForAccountRestriction } from '@/utils/restrictionSignal';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    supabaseUrl !== 'https://your-project-id.supabase.co' &&
    supabaseAnonKey !== 'your-anon-key-here'
);

if (!isSupabaseConfigured) {
  console.info(
    '[IDEORA] Supabase environment variables not configured yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local to enable Supabase features.'
  );
}

const restrictionAwareFetch: typeof fetch = async (input, init) => {
  const response = await globalThis.fetch(input, init);
  const requestUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  if (response.status >= 400) {
    void inspectResponseForAccountRestriction(requestUrl, response.status, () =>
      response.clone().text()
    );
  }

  return response;
};

// Typed Supabase client with schema definition
export const supabase: SupabaseClient<Database> = createClient<Database>(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    global: {
      fetch: restrictionAwareFetch,
    },
  }
);
