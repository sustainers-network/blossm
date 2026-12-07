# Views: known risks

What the views setup leaves open, so nobody has to rediscover it.

- **One login for every view store.** Each view store keeps its rows in its
  own schema of database `blossm_views`, and all of them sign in as
  `blossm_views_runtime` with the same password secret. The schemas separate
  the data by convention, not by permission: a view store's identity could
  read or change another view's rows. Events are apart, in database `blossm`
  under another login. Give a view its own login if it ever holds something
  the others must not see.
- **The views login can connect to the events database.** PostgreSQL lets
  every role connect to a database unless that is revoked from `PUBLIC`,
  which was done for `blossm_views` only. In `blossm` the views login holds
  no grants, so it can read nothing there.
- **Indexes are made when a view store starts.** Making one reads every row
  and holds off writes to that view until the store has started; dropping one
  holds off reads too. Each statement has ten seconds. On a large view, a new
  declared index or sort may need a longer `statement_timeout` for that start,
  or the start fails and the old revision keeps serving.
- **Not every read uses an index.** Equality on a declared field, the groups
  check and a declared sort do. Ranges, negations, checks for null and
  searches for part of a word without `pg_trgm` read every row of the context.
- **A view is rebuilt by replaying events.** Nothing backs a view up on its
  own schedule beyond the instance's backups. Losing a view's schema loses no
  facts, and the projection must replay to fill it again.
