import express from "express";
import request from "supertest";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  storagePut: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getSubscriptionByUserId: vi.fn(),
  reserveSecurityBudget: vi.fn(),
  acquireSecurityLease: vi.fn(),
  releaseLease: vi.fn(),
}));

vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: mocks.authenticateRequest } }));
vi.mock("./storage", () => ({ storagePut: mocks.storagePut }));
vi.mock("./db", () => ({
  getArtistProfileByUserId: mocks.getArtistProfileByUserId,
  getSubscriptionByUserId: mocks.getSubscriptionByUserId,
}));
vi.mock("./services/securityOperationBudget", () => ({
  reserveSecurityBudget: mocks.reserveSecurityBudget,
  reserveSecurityBudgets: async (policies: any[]) => { for (const policy of policies) await mocks.reserveSecurityBudget(policy); },
  acquireSecurityLease: mocks.acquireSecurityLease,
}));

import releaseUploadRouter, { decodeReleaseBase64 } from "./routes/releaseUpload";

function buildApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/release/upload", releaseUploadRouter);
  return app;
}

const audio = Buffer.from("legacy audio bytes");
const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe("legacy Music Release base64 upload routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authenticateRequest.mockResolvedValue({ id: 42, role: "artist" });
    mocks.getArtistProfileByUserId.mockResolvedValue({ id: 7, userId: 42, artistName: "Release Creator" });
    mocks.getSubscriptionByUserId.mockResolvedValue({ tier: "starter", status: "active" });
    mocks.reserveSecurityBudget.mockResolvedValue(undefined);
    mocks.releaseLease.mockResolvedValue(undefined);
    mocks.acquireSecurityLease.mockResolvedValue(mocks.releaseLease);
    mocks.storagePut.mockImplementation(async (key: string) => ({ key, url: `/manus-storage/${key}` }));
  });

  it("accepts canonical, correctly typed base64 and returns the legacy completion shape", async () => {
    const result = await request(buildApp())
      .post("/api/release/upload/audio")
      .send({
        fileData: `data:audio/mpeg;base64,${audio.toString("base64")}`,
        fileName: "single.mp3",
        mimeType: "audio/mpeg",
      });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      success: true,
      fileKey: expect.stringMatching(/^releases\/audio\/42\//),
      url: expect.stringMatching(/^\/manus-storage\//),
      fileSizeBytes: audio.length,
      fileFormat: "MP3",
    });
    expect(mocks.getArtistProfileByUserId).toHaveBeenCalledWith(42);
    expect(mocks.getSubscriptionByUserId).toHaveBeenCalledWith(42);
    expect(mocks.acquireSecurityLease).toHaveBeenNthCalledWith(1, {
      operation: "uploads:owner:active", subjectId: "42", limit: 1, ttlSeconds: 90,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenNthCalledWith(2, {
      operation: "uploads:global:active", subjectId: "global", limit: 8, ttlSeconds: 90,
    });
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledTimes(6);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: "uploads:owner:bytes:day", subjectId: "42", units: audio.length,
      limit: 250 * 1024 * 1024, windowSeconds: 86_400,
    });
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: "uploads:owner:bytes:cumulative", subjectId: "42", units: audio.length,
      limit: 2 * 1024 * 1024 * 1024, windowSeconds: 315_360_000,
    });
    expect(mocks.reserveSecurityBudget.mock.invocationCallOrder.at(-1))
      .toBeLessThan(mocks.storagePut.mock.invocationCallOrder[0]);
    expect(mocks.storagePut).toHaveBeenCalledWith(
      expect.stringMatching(/^releases\/audio\/42\//), audio, "audio/mpeg", { signal: expect.any(AbortSignal) },
    );
    expect(mocks.storagePut.mock.calls[0][3].signal.aborted).toBe(false);
    expect(mocks.releaseLease).toHaveBeenCalledTimes(2);
  });

  it("uses the actual decoded cover byte size and normalized completion fields", async () => {
    const result = await request(buildApp())
      .post("/api/release/upload/cover")
      .send({
        fileData: image.toString("base64"),
        fileName: "cover.png",
        mimeType: "image/png",
      });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      success: true,
      fileSizeBytes: image.length,
      fileFormat: "PNG",
      fileKey: expect.stringMatching(/^releases\/covers\/42\//),
    });
    expect(mocks.storagePut).toHaveBeenCalledWith(
      expect.stringMatching(/^releases\/covers\/42\//), image, "image/png", { signal: expect.any(AbortSignal) },
    );
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith(expect.objectContaining({
      operation: "uploads:owner:bytes:day", subjectId: "42", units: image.length,
    }));
    expect(mocks.releaseLease).toHaveBeenCalledTimes(2);
  });

  it("strictly rejects malformed, noncanonical, cross-MIME, and unsafe legacy input before storage", async () => {
    const app = buildApp();
    const invalidBodies = [
      { fileData: "not base64!", fileName: "single.mp3", mimeType: "audio/mpeg" },
      { fileData: "YQ=", fileName: "single.mp3", mimeType: "audio/mpeg" },
      { fileData: "YR==", fileName: "single.mp3", mimeType: "audio/mpeg" },
      { fileData: `data:image/png;base64,${audio.toString("base64")}`, fileName: "single.mp3", mimeType: "audio/mpeg" },
      { fileData: audio.toString("base64"), fileName: "../single.mp3", mimeType: "audio/mpeg" },
      { fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/ogg" },
      { fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg", forgedUserId: 7 },
    ];

    for (const body of invalidBodies) {
      const result = await request(app).post("/api/release/upload/audio").send(body);
      expect(result.status).toBe(400);
      expect(result.headers["content-type"]).toContain("application/json");
      expect(result.body).toEqual({ error: expect.any(String) });
    }
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
  });

  it("returns JSON authentication and storage errors without implementation details", async () => {
    mocks.authenticateRequest.mockRejectedValueOnce(new Error("session parse detail"));
    const unauthorized = await request(buildApp()).post("/api/release/upload/audio").send({
      fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg",
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body).toEqual({ error: "Authentication required" });
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(mocks.getSubscriptionByUserId).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();

    mocks.storagePut.mockRejectedValueOnce(new Error("S3 credential detail"));
    const failed = await request(buildApp()).post("/api/release/upload/cover").send({
      fileData: image.toString("base64"), fileName: "cover.png", mimeType: "image/png",
    });
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: "Failed to upload cover art" });
    expect(mocks.storagePut).toHaveBeenCalledTimes(1);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledTimes(6);
    expect(mocks.releaseLease).toHaveBeenCalledTimes(2);
  });

  it.each(["user", "venue"])("rejects a noncreator %s before ownership or admission", async role => {
    mocks.authenticateRequest.mockResolvedValueOnce({ id: 42, role });
    const result = await request(buildApp()).post("/api/release/upload/audio").send({
      fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg",
    });
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "Creator access is required." });
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(mocks.getSubscriptionByUserId).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { id: 7, userId: 99, artistName: "Other Creator" },
    { id: 7, userId: 42, artistName: "Legacy Team Member" },
  ])("rejects missing, foreign, or team-owned profiles (%j) before admission", async profile => {
    mocks.getArtistProfileByUserId.mockResolvedValueOnce(profile);
    const result = await request(buildApp()).post("/api/release/upload/audio").send({
      fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg",
    });
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "A creator-owned profile is required." });
    expect(mocks.getSubscriptionByUserId).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { tier: "free", status: "active" },
    { tier: "starter", status: "cancelled" },
    { tier: "professional", status: "past_due" },
    { tier: "professional", status: "paused" },
    { tier: "starter", status: "trialing", trialEndsAt: "2000-01-01" },
  ])("rejects absent or ineffective paid entitlement (%j) before admission", async subscription => {
    mocks.getSubscriptionByUserId.mockResolvedValueOnce(subscription);
    const result = await request(buildApp()).post("/api/release/upload/cover").send({
      fileData: image.toString("base64"), fileName: "cover.png", mimeType: "image/png",
    });
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "Upgrade to Starter or higher to upload releases." });
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });

  it.each(["TOO_MANY_REQUESTS", "SERVICE_UNAVAILABLE"] as const)(
    "fails closed on durable budget %s before storage and releases admitted leases",
    async code => {
      mocks.reserveSecurityBudget.mockRejectedValueOnce(new TRPCError({ code, message: "Upload budget unavailable." }));
      const result = await request(buildApp()).post("/api/release/upload/audio").send({
        fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg",
      });
      expect(result.status).toBe(code === "TOO_MANY_REQUESTS" ? 429 : 503);
      expect(result.body).toEqual({ error: "Upload budget unavailable." });
      if (code === "TOO_MANY_REQUESTS") expect(result.headers["retry-after"]).toBe("60");
      expect(mocks.storagePut).not.toHaveBeenCalled();
      expect(mocks.releaseLease).toHaveBeenCalledTimes(2);
    },
  );

  it("releases an acquired owner lease if global admission fails before budgets or storage", async () => {
    mocks.acquireSecurityLease
      .mockResolvedValueOnce(mocks.releaseLease)
      .mockRejectedValueOnce(new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Upload capacity unavailable." }));
    const result = await request(buildApp()).post("/api/release/upload/audio").send({
      fileData: audio.toString("base64"), fileName: "single.mp3", mimeType: "audio/mpeg",
    });
    expect(result.status).toBe(429);
    expect(result.body).toEqual({ error: "Upload capacity unavailable." });
    expect(result.headers["retry-after"]).toBe("60");
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it("bounds decoding before allocation and rejects payloads above the declared byte limit", () => {
    expect(decodeReleaseBase64("YWJj", "audio/mpeg", 3)).toEqual(Buffer.from("abc"));
    expect(decodeReleaseBase64("YWJjZA==", "audio/mpeg", 3)).toBeNull();
    expect(decodeReleaseBase64("YWJj", "audio/mpeg", 2)).toBeNull();
  });
});
