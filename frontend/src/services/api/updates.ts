import { supabase } from '@/services/supabase/client';

export interface PlatformUpdateItem {
  id: string;
  subject: string;
  body: string;
  cta_label: string | null;
  cta_path: string | null;
  audience_segment: string | null;
  sent_at: string | null;
  created_at: string;
}

export async function fetchPlatformUpdates(limit = 50): Promise<{
  data: PlatformUpdateItem[];
  error: Error | null;
}> {
  try {
    const { data, error } = await supabase.rpc('get_platform_updates', {
      p_limit: limit,
    });

    if (error) {
      return { data: [], error: new Error(error.message) };
    }

    const rows = Array.isArray(data) ? data : [];
    return { data: rows, error: null };
  } catch (err) {
    return { data: [], error: err as Error };
  }
}
