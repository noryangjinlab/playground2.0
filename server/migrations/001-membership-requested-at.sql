-- Existing records retain NULL because their application time is unknown.
ALTER TABLE standby ADD COLUMN requested_at DATETIME NULL DEFAULT NULL;
