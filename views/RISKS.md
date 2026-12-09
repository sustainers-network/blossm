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
- **A grouped view asks core on every read.** The `scenes` view is shown by
  group, so each read first asks `core.principal` which groups the caller is
  in. If that fact is down or slow, the read fails; nothing is shown without
  the answer.
- **Who sees a grouped row follows the events.** A row's groups come from the
  groups its events add and remove. An event that removes a group hides
  the row from that group, and one that adds a group by mistake shows it to
  that group. Nothing else checks it.
- **Pushed updates are not guaranteed.** After a view is written, its update
  is pushed to the principals of its groups. If a group's principals can't be
  listed, the view stays written and that push is lost, so a client must
  still read again to be sure it is current.

- **A row is whatever was written last, not what was read last.** A play
  reads its root and then writes the row, and the view store keeps no mark
  of how far the root had got when a row was worked out. So when two plays
  of one scene overlap, the one that read first can write last. A scene's
  registration is played and stalls after its read, the scene is deleted and
  the deletion played, then the stalled write lands: the deleted scene has
  its row again, shown to its group, until that scene is next played, which
  nothing does by itself. A replay makes the gap wide: it leaves every write
  on a queue, so a scene deleted while a replay runs can get its row back
  when the queue delivers. The row is shown only to the group that could see
  the scene before, and nothing can be done through it: every command reads
  the scene from its events. It is a removed thing that stays on show, not a
  way in. No row goes missing or holds the wrong thing this way, because a
  scene is never restored and its subject never changes. The sessions view
  is not touched: a session's row never changes after its start.
  Reproduced by the tests marked todo in
  `tools/test/projection_stress.test.mjs` (`STRESS_SEED=71`). Until the view
  store refuses a write worked out from an older state than the row's, run a
  replay when no scene is being deleted, and run it again if one was.
- **A row's trace stops at the last event that was played.** The sessions
  projection is told of a session's start and of nothing after, so a row
  names the requests up to its start. A replay reads the session as it
  stands and names the later ones too. A client that waits to see its own
  request in a session row's trace, for anything but the start, waits for
  nothing. Only the trace differs, never what a row holds or who sees it.
- **Nothing ends a notice that can never be played.** No retry or
  dead-letter policy is set for a projection's subscription in this
  repository, and nothing here tests what Pub/Sub does with a play that
  fails every time, or what Cloud Tasks does with a queued write that does.
