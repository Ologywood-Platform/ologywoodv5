import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  user: { id: 401 } as { id: number } | null,
  locked: false,
}));
vi.mock("@/components/SiteHeader", () => ({ SiteHeader: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: fixture.user, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock("@/lib/messaging/privacy", () => ({
  usePrivacySession: () => ({ epoch: 1, locked: fixture.locked }),
}));
vi.mock("@/components/QuickSignupModal", () => ({ QuickSignupModal: () => null }));

import { MessagingShell } from "../client/src/components/messaging/MessagingShell";
import { messagingHelpArticles } from "../shared/messagingHelp";

function renderShell() {
  return renderToStaticMarkup(
    <Router ssrPath="/messages">
      <MessagingShell><p>Private inbox fixture</p></MessagingShell>
    </Router>
  );
}

beforeEach(() => {
  fixture.user = { id: 401 };
  fixture.locked = false;
  vi.stubGlobal("window", { location: { pathname: "/messages" } });
});

describe("rendered messaging entry navigation", () => {
  it("renders New message as one touch-sized semantic link to the existing composer", () => {
    const html = renderShell();
    const nav = html.match(/<nav\b[^>]*aria-label="Messaging navigation"[^>]*>(.*?)<\/nav>/s)![1];
    const link = nav.match(/<a\b[^>]*href="\/messages\/new"[^>]*>New message<\/a>/)![0];
    expect(link).toContain("min-h-11");
    expect(link).toContain("bg-primary");
    expect(nav.match(/href="\/messages\/new"/g)).toHaveLength(1);
    expect(nav).not.toContain("New request");
    expect(link).not.toContain("<button");
    expect(html).toContain("Private inbox fixture");
  });
  it("keeps the visible compose link without exposing private content to signed-out visitors", () => {
    fixture.user = null;
    const html = renderShell();
    expect(html).toContain(">New message</a>");
    expect(html).toContain("Sign in to open your private inbox.");
    expect(html).not.toContain("Private inbox fixture");
  });
  it("keeps private content masked while the privacy session is locked", () => {
    fixture.locked = true;
    const html = renderShell();
    expect(html).toContain("Sign in to open your private inbox.");
    expect(html).not.toContain("Private inbox fixture");
  });
  it("documents the current entry label without changing request consent or protection rules", () => {
    const help = messagingHelpArticles.find(a => a.id === "messaging-inbox")!.answer;
    expect(help).toContain("New message");
    expect(help).toContain("filmmaker");
    expect(help).toContain("500 characters");
    expect(help).toContain("without links or attachments");
    expect(help).toContain("does not accept or confirm a booking");
    expect(help).toContain("Protected mode pauses new general requests");
  });
});
