import { getSupabasePublicUrl } from './env';

export function browserStorageUrl(signedUrl: string): string {
  return `${getSupabasePublicUrl()}${signedUrl.slice(signedUrl.indexOf('/storage/v1/'))}`;
}
