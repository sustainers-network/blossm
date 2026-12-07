# Fixture for tools/test/check_behaviour.test.mjs

## Rows

### C.ok

- Procedure: `services/s/domains/d/commands/ok`
- Route: `services/s/domains/d/command_gateway#ok`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Result: 202,
  on a second line.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Failure: none.
- Tests: `services/s/domains/d/commands/ok/test/unit/main.js`
- Assumed: none noted.
- Risks: none recorded

### C.twice

- Procedure: `services/s/domains/d/commands/twice`
- Route: `services/s/domains/d/command_gateway#twice`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Result: 202.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Failure: none.
- Tests: ASSUMED
- Assumed: everything.
- Risks: `services/s/RISKS.md`

### C.twice

- Procedure: `services/s/domains/d/commands/twice`
- Route: `services/s/domains/d/command_gateway#twice`
- Caller: anyone.
- Input: none.
- Preconditions: none.
- Result: 202.
- Events: none.
- Timing: none.
- Idempotency: none.
- Concurrency: none.
- Failure: none.
- Tests: ASSUMED
- Assumed: everything.
- Risks: none recorded

### C.thin

- Procedure: `services/s/domains/d/commands/thin`
- Route: `services/s/domains/d/command_gateway#ok`
- Caller: anyone.
- Input: none.
- Result: 202.
- Failure: none.
- Tests: none yet
- Assumed: everything.
- Risks: none recorded

### C.ghost

- Procedure: `services/s/domains/d/commands/ghost`
- Route: `services/s/domains/d/command_gateway#ghost`
- Caller: anyone.
- Input: none.
- Result: 202.
- Failure: none.
- Tests: `services/s/domains/d/commands/ghost/test/unit/main.js`
- Assumed: none noted.
- Risks: none recorded

### F.f

- Procedure: `services/s/domains/d/facts/f`
- Caller: anyone.
- Input: none.
- Result: 200.
- Tests: ASSUMED
- Assumed: everything.
- Risks: none recorded
