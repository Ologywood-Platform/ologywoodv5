import { domainToASCII } from "node:url";
import { createHmac } from "node:crypto";
import {
  actor,
  ensureMailbox,
  established,
  observeVerification,
  ownMailbox,
} from "./auth";
import {
  count,
  DAY,
  fail,
  json,
  one,
  replay,
  seal,
  secret,
  stable,
  type Sql,
  transaction,
} from "./store";
export const POLICY = "requests-v1";
export function introduction(input: string) {
  const text = input.normalize("NFC").trim();
  if (!text || [...text].length > 500 || Buffer.byteLength(text, "utf8") > 4000)
    fail("BAD_REQUEST", "Use 1–500 characters of plain text");
  // Parse candidate domains with the platform URL implementation, plus obfuscation
  // checks. Names and normal punctuation alone are not treated as links.
  const probe = text
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "")
    .replace(/\[\s*dot\s*\]|\(\s*dot\s*\)/gi, ".")
    .replace(
      /\b([a-z0-9-]+)\s+\.\s*(com|org|net|io|co|app|dev|xyz|info|biz)\b/gu,
      "$1.$2"
    );
  if (
    /<\/?[a-z][^>]*>|!\[[^\]]*\]\(|(?:https?|hxxps?|ftp|javascript|data)\s*:/iu.test(
      probe
    )
  )
    fail("BAD_REQUEST", "Introductions cannot contain links, media or markup");
  const candidates =
    probe.match(
      /(?:www\.)?[\p{L}\p{N}](?:[\p{L}\p{N}-]*\.)+[\p{L}]{2,}(?:[\/:?#][^\s]*)?/gu
    ) ?? [];
  for (const candidate of candidates) {
    try {
      const url = new URL(`https://${candidate}`);
      if (domainToASCII(url.hostname))
        fail("BAD_REQUEST", "Introductions cannot contain links");
    } catch (e) {
      if (e && typeof e === "object" && "code" in e) throw e;
    }
  }
  return text;
}
export function plainBody(value: string) {
  const text = value.normalize("NFC").trim();
  if (!text || [...text].length > 5000 || Buffer.byteLength(text) > 20000)
    fail("BAD_REQUEST", "Use 1–5000 characters");
  return text;
}
export function matchingText(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replace(/ß/gu, "ss")
    .replace(/ς/gu, "σ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}
type MatchingKey = { generation: string; secret: string };
function matchingKeys(): MatchingKey[] {
  if (!process.env.MESSAGING_MATCHING_KEYS)
    return [{ generation: "v1", secret: secret() }];
  try {
    const keys = JSON.parse(
      process.env.MESSAGING_MATCHING_KEYS
    ) as MatchingKey[];
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      keys.length > 3 ||
      keys.some(
        k =>
          !/^[a-zA-Z0-9_-]{1,32}$/.test(k.generation) ||
          typeof k.secret !== "string" ||
          k.secret.length < 32
      ) ||
      new Set(keys.map(k => k.generation)).size !== keys.length
    )
      throw new Error();
    return keys;
  } catch {
    fail("FORBIDDEN", "Messaging temporarily unavailable");
  }
}
export function fingerprint(value: string, key = matchingKeys()[0]!) {
  const normalized = matchingText(value),
    chars = [...normalized];
  const hmac = (purpose: string, text: string) =>
    createHmac("sha256", key.secret)
      .update(stable({ purpose, text }))
      .digest("hex");
  const trigrams = new Set<string>();
  for (let i = 0; i < chars.length - 2; i++)
    trigrams.add(hmac("trigram-v1", chars.slice(i, i + 3).join("")));
  return {
    fingerprint: hmac("exact-v1", normalized),
    trigrams: [...trigrams],
    keyGeneration: key.generation,
    length: chars.length,
  };
}
export function similarity(a: string[], b: string[]) {
  const A = new Set(a),
    B = new Set(b);
  const intersect = [...A].filter(x => B.has(x)).length;
  const union = A.size + B.size - intersect;
  return union ? intersect / union : 0;
}
export type Signals = {
  accountRecent: boolean;
  verificationRecent: boolean;
  exactRepeat: boolean;
  nearRepeat: boolean;
  negativeHistory: boolean;
  enforcement: boolean;
};
export function score(signals: Signals) {
  return Math.min(
    100,
    (signals.accountRecent ? 15 : 0) +
      (signals.verificationRecent ? 10 : 0) +
      (signals.exactRepeat ? 25 : signals.nearRepeat ? 20 : 0) +
      (signals.negativeHistory ? 20 : 0) +
      (signals.enforcement ? 30 : 0)
  );
}
export function bucket(
  balance: number,
  last: number,
  now: number,
  capacity: number,
  refillMs: number
) {
  const tokens = Math.min(
    capacity,
    balance + Math.max(0, now - last) / refillMs
  );
  return {
    allowed: tokens >= 1,
    tokens: tokens >= 1 ? tokens - 1 : tokens,
    retryAfterMs: tokens >= 1 ? 0 : Math.ceil((1 - tokens) * refillMs),
  };
}
export async function consume(
  s: Sql,
  principal: string,
  capacity: number,
  refillMs: number
) {
  const old = await one<{ tokens: number; refilledAt: number }>(
    s,
    "SELECT * FROM messaging_limits WHERE principal=?",
    [principal]
  );
  const value = bucket(
    old?.tokens ?? capacity,
    old?.refilledAt ?? s.now,
    s.now,
    capacity,
    refillMs
  );
  await s.run(
    "INSERT INTO messaging_limits (principal,tokens,refilledAt) VALUES (?,?,?) ON DUPLICATE KEY UPDATE tokens=VALUES(tokens),refilledAt=VALUES(refilledAt)",
    [principal, value.tokens, s.now]
  );
  return value;
}
export function throttle(retryAfterMs?: number): never {
  fail(
    "TOO_MANY_REQUESTS",
    retryAfterMs === undefined
      ? "Pending request limit reached"
      : `RETRY_AFTER_MS:${Math.max(1, Math.ceil(retryAfterMs))}`
  );
}
export async function rolling(
  s: Sql,
  principal: string,
  kind: string,
  window: number,
  limit: number
) {
  const events = await s.rows<{ createdAt: number }>(
    "SELECT createdAt FROM messaging_admissions WHERE principal=? AND kind=? AND createdAt>? ORDER BY createdAt ASC",
    [principal, kind, s.now - window]
  );
  if (events.length >= limit)
    throttle(events[events.length - limit]!.createdAt + window - s.now);
}
export async function admitSend(
  s: Sql,
  actorId: number,
  mailboxId: number,
  threadId: number
) {
  for (const [principal, capacity, refill, limit] of [
    [`send:actor:${actorId}`, 5, 3000, 20],
    [`send:mailbox:${mailboxId}`, 5, 3000, 20],
    [`send:thread:${actorId}:${threadId}`, 3, 6000, 10],
  ] as const) {
    const token = await consume(s, principal, capacity, refill);
    if (!token.allowed) throttle(token.retryAfterMs);
    await rolling(s, principal, "send", 60000, limit);
  }
}
export async function sendAdmissions(
  s: Sql,
  actorId: number,
  mailboxId: number,
  threadId: number,
  messageId: number
) {
  for (const p of [
    `send:actor:${actorId}`,
    `send:mailbox:${mailboxId}`,
    `send:thread:${actorId}:${threadId}`,
  ])
    await admission(s, p, "send", messageId);
}
export async function admission(
  s: Sql,
  principal: string,
  kind: string,
  entityId: number
) {
  await s.run(
    "INSERT INTO messaging_admissions (principal,kind,entityId,createdAt) VALUES (?,?,?,?)",
    [principal, kind, entityId, s.now]
  );
}
/** Separately committed attempt buckets: invalid/blocked attempts do not get refunded. */
export async function attempt(
  actorId: number,
  mailboxId: number,
  key: string,
  payload: unknown,
  ip?: string
) {
  const outcome = await transaction(async s => {
    await actor(s, actorId, true);
    await ownMailbox(s, actorId, mailboxId);
    const prior = await replay<{
      requestId: number;
      state: string;
      version: number;
    }>(s, actorId, "request.create", key, payload);
    if (prior) return { prior, retry: 0 };
    let retry = 0;
    for (const p of [
      `request:actor:${actorId}`,
      `request:mailbox:${mailboxId}`,
    ]) {
      const b = await consume(s, p, 3, 30000);
      if (!b.allowed) retry = Math.max(retry, b.retryAfterMs);
    }
    if (ip) {
      const principal = `ip:${seal({ ip })}`;
      const b = await consume(s, principal, 30, 500);
      if (!b.allowed) retry = Math.max(retry, b.retryAfterMs);
      const n = await count(
        s,
        "SELECT COUNT(*) n FROM messaging_admissions WHERE principal=? AND kind='attempt' AND createdAt>?",
        [principal, s.now - 60000]
      );
      if (n >= 120) retry = Math.max(retry, 60000);
      if (!retry)
        await admission(
          s,
          principal,
          "attempt",
          Number(
            (
              await s.run(
                "INSERT INTO messaging_audit (actorUserId,action,createdAt) VALUES (?,'request.attempt',?)",
                [actorId, s.now]
              )
            ).insertId
          )
        );
    }
    return { prior: undefined, retry };
  });
  if (outcome.retry) throttle(outcome.retry);
  return outcome.prior;
}
export async function quotas(s: Sql, actorId: number, mailboxId: number) {
  const owner = await ensureMailbox(s, actorId);
  const mailbox = await one<{ ownerUserId: number }>(
    s,
    "SELECT ownerUserId FROM messaging_mailboxes WHERE id=?",
    [mailboxId]
  );
  const trust =
    (await established(s, actorId)) &&
    (await established(
      s,
      mailbox?.ownerUserId ?? owner.ownerUserId,
      mailboxId
    ));
  for (const [p, column, id] of [
    [`actor:${actorId}`, "actorUserId", actorId],
    [`mailbox:${mailboxId}`, "senderMailboxId", mailboxId],
  ] as const) {
    await rolling(s, p, "request", DAY, trust ? 20 : 5);
    const pending = await count(
      s,
      `SELECT COUNT(*) n FROM messaging_requests WHERE ${column}=? AND state='pending' AND expiresAt>?`,
      [id, s.now]
    );
    if (pending >= (trust ? 50 : 10)) throttle();
  }
}
export async function risk(
  s: Sql,
  actorId: number,
  mailboxId: number,
  recipientId: number,
  body: string
) {
  const u = await actor(s, actorId);
  const st = await observeVerification(s, u);
  const mb = await one<{ ownerUserId: number }>(
    s,
    "SELECT ownerUserId FROM messaging_mailboxes WHERE id=?",
    [mailboxId]
  );
  const owner = await actor(s, mb!.ownerUserId);
  const mst = await observeVerification(s, owner);
  const fp = fingerprint(body);
  const comparisons = new Map(
    matchingKeys().map(k => [k.generation, fingerprint(body, k)])
  );
  let exactRepeat = false,
    nearRepeat = false,
    negativeHistory = false;
  for (const [column, id] of [
    ["actorUserId", actorId],
    ["senderMailboxId", mailboxId],
  ] as const) {
    const prior = await s.rows<{
      recipientMailboxId: number;
      fingerprint: string;
      trigrams: string[] | string;
      keyGeneration: string;
    }>(
      `SELECT recipientMailboxId,fingerprint,trigrams,keyGeneration FROM messaging_requests WHERE ${column}=? AND createdAt>? ORDER BY id DESC LIMIT 200`,
      [id, s.now - DAY]
    );
    const exact = new Set<number>(),
      near = new Set<number>();
    if (fp.length >= 80)
      for (const p of prior) {
        if (p.recipientMailboxId === recipientId) continue;
        const comparison = comparisons.get(p.keyGeneration ?? "v1");
        if (!comparison) continue;
        if (p.fingerprint === comparison.fingerprint)
          exact.add(p.recipientMailboxId);
        if (similarity(json<string[]>(p.trigrams), comparison.trigrams) >= 0.9)
          near.add(p.recipientMailboxId);
      }
    exactRepeat ||= exact.size >= 2;
    nearRepeat ||= near.size >= 2;
    const decisions = await s.rows<{
      recipientMailboxId: number;
      negativeOutcome: boolean;
    }>(
      `SELECT recipientMailboxId,negativeOutcome FROM messaging_requests WHERE ${column}=? AND reputationEligible=1 AND decidedAt>? AND (state<>'pending' OR negativeOutcome=1) ORDER BY decidedAt DESC,id DESC LIMIT 200`,
      [id, s.now - 30 * DAY]
    );
    const latest = new Map<number, boolean>();
    for (const d of decisions)
      if (!latest.has(d.recipientMailboxId))
        latest.set(d.recipientMailboxId, !!d.negativeOutcome);
    negativeHistory ||=
      latest.size >= 10 &&
      [...latest.values()].filter(Boolean).length / latest.size >= 0.6;
  }
  const signals: Signals = {
    accountRecent:
      +new Date(u.createdAt) > s.now - 7 * DAY ||
      +new Date(owner.createdAt) > s.now - 7 * DAY,
    verificationRecent:
      !st.verifiedObservedAt ||
      st.verifiedObservedAt > s.now - DAY ||
      !mst.verifiedObservedAt ||
      mst.verifiedObservedAt > s.now - DAY,
    exactRepeat,
    nearRepeat,
    negativeHistory,
    enforcement: !!(
      (st.confirmedEnforcementAt &&
        st.confirmedEnforcementAt > s.now - 30 * DAY) ||
      (mst.confirmedEnforcementAt &&
        mst.confirmedEnforcementAt > s.now - 30 * DAY)
    ),
  };
  return { fp, signals, score: score(signals) };
}
