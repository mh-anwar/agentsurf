-- The count of installs (site/worker.mjs): one row per day and kind of message, n is how many came.
CREATE TABLE IF NOT EXISTS pings (
  day TEXT NOT NULL, kind TEXT NOT NULL, version TEXT NOT NULL, os TEXT NOT NULL, node INTEGER NOT NULL,
  via TEXT NOT NULL, week INTEGER NOT NULL, month INTEGER NOT NULL, age INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (day, kind, version, os, node, via, week, month, age)
) WITHOUT ROWID;
