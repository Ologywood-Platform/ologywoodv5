import { describe, expect, it, vi } from "vitest";
import { deferredStripe } from "./services/deferredStripe";
describe("deferred optional Stripe client", () => {
  it("does not need a credential to import unrelated routes, but fails closed at provider use", () => {
    const make = vi.fn(() => {
      throw new Error("not configured");
    });
    const client = deferredStripe(make);
    expect(make).not.toHaveBeenCalled();
    expect(() => client.customers).toThrow("not configured");
    expect(make).toHaveBeenCalledOnce();
  });
  it("constructs once on first use and preserves SDK method context", () => {
    const instance = {
      customers: { retrieve: vi.fn() },
      value: 7,
      method() {
        return this.value;
      },
    };
    const make = vi.fn(() => instance as any),
      client = deferredStripe(make) as any;
    expect(client.customers).toBe(instance.customers);
    expect(client.method()).toBe(7);
    expect(make).toHaveBeenCalledOnce();
  });
});
