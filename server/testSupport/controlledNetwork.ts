import http from "node:http";
import https from "node:https";
// Activated only by the explicit offline runner; tests may replace transport with mocks.
if (process.env.CONTROLLED_TEST_NO_EXTERNAL === "1") {
  const local = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  function permit(host: string) {
    if (!local.has(host))
      throw new Error(
        `Controlled regression blocked external network: ${host}`
      );
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    permit(
      new URL(
        typeof input === "string" || input instanceof URL ? input : input.url
      ).hostname
    );
    return originalFetch(input, init);
  }) as typeof fetch;
  for (const transport of [http, https]) {
    const original = transport.request;
    transport.request = ((...args: any[]) => {
      const input = args[0];
      const hostname =
        typeof input === "string" || input instanceof URL
          ? new URL(input).hostname
          : input.hostname || String(input.host || "localhost").split(":")[0];
      permit(hostname);
      return (original as any)(...args);
    }) as typeof original;
    transport.get = ((...args: any[]) => {
      const request = (transport.request as any)(...args);
      request.end();
      return request;
    }) as typeof transport.get;
  }
}
