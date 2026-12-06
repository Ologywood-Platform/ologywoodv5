import { QueryClientProvider, HydrationBoundary, type DehydratedState, type QueryClient } from '@tanstack/react-query';
import { Router } from 'wouter';
import { trpc } from '@/lib/trpc';
import App from '../App';

export function PublicApp({ client, queryClient, state, url }: { client: ReturnType<typeof trpc.createClient>; queryClient: QueryClient; state?: DehydratedState; url?: string }) {
  const question = url?.indexOf('?') ?? -1;
  const ssrPath = url === undefined ? undefined : question === -1 ? url : url.slice(0, question);
  const ssrSearch = url === undefined ? undefined : question === -1 ? '' : url.slice(question + 1);
  return <trpc.Provider client={client} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <HydrationBoundary state={state}>
        <Router ssrPath={ssrPath} ssrSearch={ssrSearch}><App /></Router>
      </HydrationBoundary>
    </QueryClientProvider>
  </trpc.Provider>;
}
