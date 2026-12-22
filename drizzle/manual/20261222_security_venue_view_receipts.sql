-- Manual additive installation only. No runtime DDL, backfill, or legacy-row rewrite.
-- Stores one new view per viewer/venue/UTC day; raw IPs are never stored.
-- Runtime retains receipt-linked rows for 90 days, pruning up to 500 per admitted call.
CREATE TABLE IF NOT EXISTS security_venue_view_receipts (
  venueId INT NOT NULL,
  viewerHash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  viewDay DATE NOT NULL,
  viewId INT NULL,
  createdAt DATETIME NOT NULL,
  PRIMARY KEY (venueId, viewerHash, viewDay),
  UNIQUE KEY security_venue_view_receipt_view (viewId),
  KEY security_venue_view_receipt_retention (createdAt)
) ENGINE=InnoDB;
