import { beforeAll, describe, expect, it } from "vitest";
import {
  bucket,
  fingerprint,
  introduction,
  matchingText,
  score,
  similarity,
  rolling,
  risk,
  quotas,
} from "./policy";
import { DAY, hash, replay } from "./store";
import { mockSql } from "./testSupport";
beforeAll(() => {
  process.env.MESSAGING_MATCHING_SECRET =
    "unit-test-matching-secret-not-production";
});
describe("messaging introduction policy", () => {
  it("NFC normalizes and counts Unicode code points, not UTF-16 units", () => {
    expect(introduction("Cafe\u0301")).toBe("Café");
    expect(introduction("😀".repeat(500))).toHaveLength(1000);
    expect(() => introduction("😀".repeat(501))).toThrow();
  });
  it.each([
    "https://evil.test",
    "hxxps://evil.test",
    "example [dot] com",
    "www. example.com",
    "<script>alert(1)</script>",
    "![x](evil)",
  ])("rejects links and executable/embedded markup: %s", input =>
    expect(() => introduction(input)).toThrow()
  );
  it("does not classify a person name, punctuation or multilingual greetings as links", () => {
    for (const text of [
      "Dr. Jones, hello!",
      "Hi, Ana. Are you available?",
      "你好，想了解演出安排。",
      "مرحبا، كيف حالك؟",
    ])
      expect(introduction(text)).toBe(text);
  });
  it("normalizes matching without stripping meaningful language", () => {
    expect(matchingText("  ＡＢＣ\u200b  Straße  ")).toBe("abc strasse");
    expect(matchingText("你好")).toBe("你好");
    expect(fingerprint("Cafe\u0301")).toEqual(fingerprint("Café"));
  });
  it("uses distinct protected exact and trigram hashes", () => {
    const f = fingerprint("abc");
    expect(f.fingerprint).not.toBe(f.trigrams[0]);
    expect(f.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(f.fingerprint).not.toContain("abc");
    expect(similarity(["a", "b"], ["a", "b"])).toBe(1);
    expect(similarity(["a"], ["b"])).toBe(0);
  });
  it("does not stack exact and near duplicate risk", () => {
    const base = {
      accountRecent: false,
      verificationRecent: false,
      exactRepeat: true,
      nearRepeat: true,
      negativeHistory: false,
      enforcement: false,
    };
    expect(score(base)).toBe(25);
    expect(
      score({ ...base, accountRecent: true, verificationRecent: true })
    ).toBe(50);
    expect(
      score({
        ...base,
        exactRepeat: false,
        nearRepeat: false,
        enforcement: true,
      })
    ).toBe(30);
  });
  it("refills durable token buckets precisely and rejects at the boundary", () => {
    expect(bucket(0, 1000, 30999, 3, 30000).allowed).toBe(false);
    expect(bucket(0, 1000, 31000, 3, 30000)).toMatchObject({
      allowed: true,
      tokens: 0,
    });
    expect(bucket(3, 1000, 1000, 3, 30000).tokens).toBe(2);
    expect(bucket(0, 1000, 0, 3, 30000).tokens).toBe(0);
  });
  it("rolling windows use strict lower bound and expose finite retry, not midnight resets", async () => {
    const { s, reads } = mockSql(() =>
      Array.from({ length: 5 }, (_, i) => ({ createdAt: 1000 + i }))
    );
    s.now = DAY;
    await expect(
      rolling(s, "actor:1", "request", DAY, 5)
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "RETRY_AFTER_MS:1000",
    });
    expect(reads[0]!.query).toContain("createdAt>?");
    expect(reads[0]!.values).toEqual(["actor:1", "request", 0]);
  });
  it("idempotent replay returns original while changed payload conflicts", async () => {
    const payload = { a: 1, b: 2 };
    const { s } = mockSql(() => [
      { payloadHash: hash(payload), result: JSON.stringify({ requestId: 9 }) },
    ]);
    expect(
      await replay(s, 1, "request.create", "key-1234", { b: 2, a: 1 })
    ).toEqual({ requestId: 9 });
    await expect(
      replay(s, 1, "request.create", "key-1234", { a: 2, b: 2 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("third exact long outreach hides; distinct-recipient matching ignores short greetings", async () => {
    const body =
      "We are organizing a legitimate booking event and would love to discuss your availability for our winter showcase.";
    const f = fingerprint(body);
    function service(intro: string) {
      const { s } = mockSql((q, v) => {
        if (q.includes("FROM users"))
          return [
            {
              id: 1,
              email: "a@test.com",
              emailVerified: 1,
              createdAt: new Date(0),
            },
          ];
        if (q.includes("FROM messaging_actor_state"))
          return [
            {
              verifiedObservedAt: 1,
              restrictedUntil: null,
              confirmedEnforcementAt: null,
            },
          ];
        if (q.includes("FROM messaging_mailboxes")) return [{ ownerUserId: 1 }];
        if (q.includes("SELECT recipientMailboxId,fingerprint"))
          return [
            {
              recipientMailboxId: 2,
              fingerprint: f.fingerprint,
              trigrams: f.trigrams,
            },
            {
              recipientMailboxId: 3,
              fingerprint: f.fingerprint,
              trigrams: f.trigrams,
            },
          ];
        return [];
      });
      return risk(s, 1, 1, 4, intro);
    }
    expect((await service(body)).score).toBe(25);
    expect((await service("Hello!")).signals.exactRepeat).toBe(false);
  });
});
