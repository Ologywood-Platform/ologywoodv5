import { PassThrough } from 'node:stream';
import { renderToPipeableStream, renderToString } from 'react-dom/server';
import { QueryClient, dehydrate } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { PublicApp } from './ssr/PublicApp';
import type { PublicQuerySeed } from './ssr/publicTypes';

/** No network/context/auth/mutations. Plain queries read seeded display data;
 * an unexpected suspense fetch fails closed into the working CSR fallback. */
export async function render(url: string, seeds: PublicQuerySeed[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000, gcTime: Infinity } } });
  for (const seed of seeds) queryClient.setQueryData([seed.procedure, { ...(seed.input === undefined ? {} : { input: seed.input }), type: 'query' }], seed.data);
  const client = trpc.createClient({ links: [() => () => observable(observer => { observer.error(TRPCClientError.from(new Error('Unallowlisted SSR query attempted'))); })] });
  try {
    await new Promise<string>((resolve, reject) => {
      const destination = new PassThrough();
      const chunks: Buffer[] = [];
      let renderError: unknown;
      destination.on('data', chunk => chunks.push(Buffer.from(chunk)));
      destination.on('error', reject);
      destination.on('end', () => renderError ? reject(renderError) : resolve(Buffer.concat(chunks).toString('utf8')));
      const timer = setTimeout(() => { stream.abort(); reject(new Error('Public SSR render timeout')); }, 8000);
      const stream = renderToPipeableStream(<PublicApp client={client} queryClient={queryClient} url={url} />, {
        onAllReady() { clearTimeout(timer); if (renderError) { stream.abort(); reject(renderError); } else setImmediate(() => stream.pipe(destination)); },
        onShellError(error) { clearTimeout(timer); reject(error); },
        onError(error) { renderError = error; },
      });
    });
    // The awaited stream resolves lazy module imports. React19 may retain its
    // earlier fallback/reveal-script segments even after onAllReady; a second
    // synchronous pass emits the now-resolved identical tree directly, visible
    // without reveal JavaScript and still carrying hydration boundary markers.
    const html = renderToString(<PublicApp client={client} queryClient={queryClient} url={url} />);
    if (html.includes('<!--$!-->') || html.includes('<!--$?-->')) throw new Error('Public SSR left an unresolved boundary');
    return { html, state: dehydrate(queryClient) };
  } finally { queryClient.clear(); }
}
