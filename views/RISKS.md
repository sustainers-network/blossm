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

- **A row takes only a later mark, from each root by itself.** A play reads
  its root and then writes or removes the row, and sends with it a mark: the
  number of the root's last event, and a generation, 0 for a play a notice
  started and the replay's own for a play a replay queued. A replay gets its
  generation from the view store before it reads any root, one higher each
  time. The view store keeps, for each row, the greatest mark taken from
  each root, the number compared before the generation, and keeps it after
  the row is removed. It takes a write or a removal only when its mark is
  greater, and refuses one that has no mark. So:
  - A write worked out before a deletion and landing after it, from a slow
    play or from a replay's queue, changes nothing: the deleted scene gets
    no row back.
  - A notice that comes twice writes once.
  - A replay writes over what the same events wrote, and of two replays the
    later one stays, whichever's work is delivered last. A later event
    outdoes any replay of an earlier one.

  What this leaves:
  - **A lost row comes back by a replay, not by a notice.** A row that is
    deleted from the table by hand, or lost, keeps its mark, so the notice
    of the same event sent again writes nothing. Start a replay.
  - **Roll out, drain, then replay.** After a handler changes, let the new
    projection take every notice and the old one's queued work drain, and
    only then replay, on the active revision. An old revision still running
    that sees a later event writes over the new one's replay of the event
    before, and an old revision that starts a replay after the new one gets
    the later generation.
  - **A handler works a row out from the root's state alone.** It is not
    given the action that was played. Each operation names its row by id,
    and a play has one operation for each row: a query with no id, and two
    operations for one id, are refused before anything is written. What a
    handler reads of a fact or of another root is not put in order. The
    handlers here go by state, and each row is fed by one root.
  - **What is kept of a row is never taken away.** Each view store's
    `view_marks` table grows by one small row for each id ever written or
    removed, and a deleted scene leaves its own for good.
  - **Resetting.** Dropping a view's schema drops rows, marks and the count
    of replays together, and a replay fills it again. If event streams are
    ever reset to lower numbers, stop and drain the projections and drop
    the view schemas too: with the marks left, the reset history is refused.
    Dropping the marks while old work is still queued lets that work write.
  - A row written before the view stores and projections that do this were
    deployed has no mark until its root is next played or replayed.

  Gated by `tools/test/projection_stress.test.mjs` against a model of the
  table that uses the stores' own rule (`accepts` in
  `@blossm/view-store-mutations`) and the real play and replay handlers.
  The stores themselves are tested on PostgreSQL and MongoDB in Toolbox,
  not here, and not as deployed.
- **A row's trace stops at the last event that was played.** The sessions
  projection is told of a session's start and of nothing after, so a row
  names the requests up to its start. A replay reads the session as it
  stands and names the later ones too. A client that waits to see its own
  request in a session row's trace, for anything but the start, waits for
  nothing. Only the trace differs, never what a row holds or who sees it.
- **A notice that can never be played ends in the dead letters, once its
  projection is deployed with `@blossm/cli` `0.0.1998`.** From that deploy
  its subscription sends a failing notice again after 10 to 600 seconds and
  moves it to `event-dead-letters` after about 20 attempts, where nothing
  alerts anyone. It is closed by replaying the projection and then
  `npm run dead-letters replayed` (`docs/DEVELOPMENT_SETUP.md`, "Dead
  letters"). The row it was for stays as it was until that replay. A
  subscription made by an earlier CLI has no such policy until the deploy.
  Nothing here tests what Pub/Sub does with a play that fails every time:
  Toolbox tests the subscription it asks for, not the cloud's delivery.
- **A queued write or replay task that fails every time is deleted.** Its
  queue tries it 200 times over about 8 days. Cloud Tasks keeps no dead
  letters, so the write is then gone and its row is as it was. The service
  writes one `cloud_task_terminal_failure` line to its log, which nothing
  reads or alerts on, and which shows the loss without bringing the task
  back. A replay of the projection does.
