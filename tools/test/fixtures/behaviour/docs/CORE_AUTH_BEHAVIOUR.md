# Fixture for tools/test/check_behaviour.test.mjs

## Rows

### C.s.d.ok

- Procedure: `services/s/domains/d/commands/ok`
- Route: `services/s/domains/d2/command_gateway#ok`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: `services/s/domains/d/commands/ok/test/unit/main.js`, `services/s/notes.md`
- Assumed: everything.
- Risks: `services/s/RISKS.md` (One), `views/RISKS.md`

### C.s.d2.ok

- Procedure: `services/s/domains/d2/commands/ok`
- Route: `services/s/domains/d/command_gateway#ok`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: `services/s/domains/d/commands/ok/test/unit/main.js`
- Assumed: everything.
- Risks: `services/s/RISKS.md` (Gone)

### C.s.d.twice

- Procedure: `services/s/domains/d/commands/twice`
- Route: `services/s/domains/d/command_gateway#twice`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: ASSUMED
- Assumed: everything.
- Risks: `services/s/RISKS.md`

### C.s.d.twice

- Procedure: `services/s/domains/d/commands/twice`
- Route: `services/s/domains/d/command_gateway#twice`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: ASSUMED
- Assumed: everything.
- Risks: `services/s/NONE.md`

### C.s.d.thinn

- Procedure: `services/s/domains/d/commands/thin`
- Caller: anyone.
- Input: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: `not-a-test`, `services/s`, `../behaviour/views/RISKS.md`
- Assumed: everything.
- Risks: none recorded

### C.s.d.here

- Procedure: `services/s/domains/d/commands/here`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: `services/s/domains/d/commands/here/blossm.yaml`
- Assumed: everything.
- Risks: none recorded

### C.s.d.ghost

- Procedure: `services/s/domains/d/commands/ghost`
- Route: `services/s/domains/d/command_gateway#ghost`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: none yet
- Assumed: everything.
- Risks: none recorded

### C.s.d.f

- Procedure: `services/s/domains/d/facts/f`
- Caller: anyone.
- Input: none.
- Result: 202,
  on a second line.
- Tests: `services/s/domains/d/facts/f/blossm.yaml`
- Assumed: everything.
- Risks: none recorded

### S.s.d

- Procedure: `services/s/domains/d/event_store`
- Caller: anyone.
- Input: none.
- Result: 202,
  on a second line.
- Failure: none.
- Tests: `services/s/domains/d/event_store/blossm.yaml`
- Assumed: everything.
- Risks: none recorded

