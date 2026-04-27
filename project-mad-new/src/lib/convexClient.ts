import { ConvexReactClient } from 'convex/react';

import { runLocalConvexCall } from '@/lib/localBackend';

const rawUrl = process.env.EXPO_PUBLIC_CONVEX_URL?.trim();
const hasConfiguredBackend = Boolean(rawUrl) && !rawUrl.includes('your-convex-url') && !rawUrl.includes('example.convex.cloud');

if (!hasConfiguredBackend) {
  // eslint-disable-next-line no-console
  console.warn('EXPO_PUBLIC_CONVEX_URL belum dikonfigurasi. Memakai mode lokal sementara agar Expo Go tetap bisa dibuka.');
}

export const convexClient = new ConvexReactClient(rawUrl ?? 'https://example.convex.cloud');

function isConnectionProblem(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /connection lost|failed to fetch|network request failed|fetch failed|timed out|request failed|offline/i.test(message);
}

async function callRemote<T>(kind: 'query' | 'mutation' | 'action', functionName: string, args?: Record<string, unknown>) {
  const client = convexClient as any;
  return client[kind](functionName, args ?? {}) as Promise<T>;
}

async function callWithFallback<T>(kind: 'query' | 'mutation' | 'action', functionName: string, args?: Record<string, unknown>) {
  if (hasConfiguredBackend) {
    try {
      return await callRemote<T>(kind, functionName, args);
    } catch (error) {
      if (!isConnectionProblem(error)) {
        throw error;
      }
      // eslint-disable-next-line no-console
      console.warn(`Convex ${kind} ${functionName} gagal, memakai fallback lokal.`, error);
    }
  }

  return runLocalConvexCall(kind, functionName, args ?? {} as Record<string, unknown>) as Promise<T>;
}

export async function runConvexQuery(functionName: string, args?: Record<string, unknown>) {
  return callWithFallback('query', functionName, args);
}

export async function runConvexMutation(functionName: string, args?: Record<string, unknown>) {
  return callWithFallback('mutation', functionName, args);
}

export async function runConvexAction(functionName: string, args?: Record<string, unknown>) {
  return callWithFallback('action', functionName, args);
}
