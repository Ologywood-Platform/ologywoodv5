import type Stripe from "stripe";
/** Defer optional provider configuration until first provider use. No fallback keys. */
export function deferredStripe(create: () => Stripe): Stripe {
  let instance: Stripe | undefined;
  return new Proxy({} as Stripe, {
    get(_target, property) {
      const client = (instance ??= create());
      const value = Reflect.get(client, property, client);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });
}
