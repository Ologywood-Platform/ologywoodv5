import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { discoveryPath, readPage } from '../shared/discoveryParams';

const source = readFileSync(resolve(process.cwd(), "client/src/pages/Browse.tsx"), "utf8");

describe("Browse artist pagination", () => {
  it("uses a bounded page slice while preserving the total result count", () => {
    expect(source).toContain("const artistPageSize = 12");
    expect(source).toContain("Math.ceil((filteredArtists?.length || 0) / artistPageSize)");
    expect(source).toContain("filteredArtists?.slice(");
    expect(source).toContain("Showing <strong>{filteredArtists.length}</strong>");
  });

  it("resets to page one when the query or filters change", () => {
    for (const updates of [{ q: 'soul', page: 1 }, { talentType: 'musician', page: 1 }, { state: 'NY', page: 1 }]) {
      const next = discoveryPath('/browse', 'page=4&genre=jazz', updates);
      const params = new URL(next, 'https://www.ologywood.com').searchParams;
      expect(readPage(params.get('page'))).toBe(1);
      expect(params.get('genre')).toBe('jazz');
    }
    expect(source).toContain("const requestedPage = readPage(params.get('page'))");
    expect(source).toContain('{ ...updates, page: 1 }');
    expect(source).toContain('{ [key]: value, page: 1 }');
  });

  it("has accessible disabled boundary controls", () => {
    expect(source).toContain('aria-label="Artist results pagination"');
    expect(source).toContain('artistPage > 1 ?');
    expect(source).toContain('artistPage < artistTotalPages ?');
    expect(source).toContain('<span aria-disabled="true" className="text-sm text-muted-foreground">Previous</span>');
    expect(source).toContain('<span aria-disabled="true" className="text-sm text-muted-foreground">Next</span>');
    expect(source).toContain('rel="prev" href={artistPageHref(artistPage - 1)}');
    expect(source).toContain('rel="next" href={artistPageHref(artistPage + 1)}');
    expect(source).toContain("Page {artistPage} of {artistTotalPages}");
  });
});
