import { type NextRequest, NextResponse } from 'next/server';

import { createServerClient } from '@supabase/ssr';

import createMiddleware from 'next-intl/middleware';

import { SESSION_COOKIE } from '@odb/supabase';

import { routing } from '~/i18n/routing';

const handleI18nRouting = createMiddleware(routing);

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|api/|keystatic|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff|woff2|ttf|otf|css|js|map)$).*)',
    '/supabase/:path*',
  ],
};

export default async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (
    /^\/supabase\/(auth|rest|storage|realtime)\/v1\//.test(pathname) &&
    !/%(2f|5c)/i.test(pathname)
  ) {
    return NextResponse.rewrite(
      `${process.env.SUPABASE_URL}${pathname.slice('/supabase'.length)}${search}`,
    );
  }

  if (pathname.startsWith('/supabase/')) {
    return new NextResponse(null, { status: 404 });
  }

  request.headers.set(
    'x-request-path',
    request.nextUrl.pathname + request.nextUrl.search,
  );

  const response = handleI18nRouting(request);

  const supabase = createServerClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    {
      cookieOptions: { name: SESSION_COOKIE },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  await supabase.auth.getUser();

  return response;
}
