import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database } from './database.types';
import { getSupabaseClientKeys } from './env';
import { SESSION_COOKIE } from './session-cookie';

let client: SupabaseClient<Database> | undefined;

export function getSupabaseBrowserClient(): SupabaseClient<Database> {
  if (client) {
    return client;
  }

  const keys =
    typeof window === 'undefined'
      ? getSupabaseClientKeys()
      : {
          url: `${window.location.origin}/supabase`,
          anonKey: document.documentElement.dataset.supabaseAnonKey!,
        };

  client = createBrowserClient<Database>(keys.url, keys.anonKey, {
    cookieOptions: { name: SESSION_COOKIE },
  });

  return client;
}
