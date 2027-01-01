/// <reference types="node" />

export function getSupabaseClientKeys() {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!url) {
    throw new Error('Missing required environment variable: SUPABASE_URL');
  }

  if (!anonKey) {
    throw new Error('Missing required environment variable: SUPABASE_ANON_KEY');
  }

  return { url, anonKey };
}

export function getSupabasePublicUrl() {
  const publicUrl = process.env.SUPABASE_PUBLIC_URL;

  if (!publicUrl) {
    throw new Error(
      'Missing required environment variable: SUPABASE_PUBLIC_URL',
    );
  }

  return publicUrl.replace(/\/+$/, '');
}

export function getSupabaseServiceRoleKey() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!serviceRoleKey) {
    throw new Error(
      'Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY',
    );
  }

  return serviceRoleKey;
}
