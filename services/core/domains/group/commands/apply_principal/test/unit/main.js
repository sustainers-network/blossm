import assert from "node:assert/strict";

import main from "../../main.js";

process.env.SERVICE = "core";

const group = { root: "some-group-root", service: "core", network: "some.network" };
const principal = { root: "some-principal-root", service: "core", network: "some.network" };
const subject = { ...group, domain: "group" };
const source = (roles, revision) => ({
  headers: { root: "some-slice-root", number: revision },
  payload: { group, principal, roles, revision },
});

describe("Command handler unit tests", () => {
  it("should answer a call once the named record's work is stored as done", async () => {
    assert.deepEqual(
      await main({ options: { slice: "some-slice-root", revision: 4 } }),
      {
        afterCommit: {
          rule: "set-principal-roles.group.core",
          event: { root: "some-slice-root", number: 4 },
        },
        statusCode: 204,
      }
    );
  });

  it("should refuse a call that names no record", async () => {
    for (const options of [undefined, {}, { slice: "some-slice-root" }, { revision: 0 }, { slice: "", revision: 0 }])
      await assert.rejects(main({ options }), { statusCode: 400 });
  });

  it("should write the record's roles and revision to its principal in one named step, then finish on the record", async () => {
    const steps = [];
    const result = await main({
      operation: { id: "some-event-hash", source: source(["GroupMember", "GroupAdmin"], 4) },
      logEventsFn: async (events, options) => steps.push({ events, options }),
    });
    assert.deepEqual(steps, [
      {
        events: [
          {
            domain: "principal",
            service: "core",
            action: "set-group-roles",
            root: principal.root,
            payload: {
              subject,
              roles: [
                { id: "GroupMember", subject },
                { id: "GroupAdmin", subject },
              ],
              revision: 4,
            },
          },
        ],
        options: { step: "principal-roles" },
      },
    ]);
    assert.deepEqual(result, {
      events: [
        {
          action: "complete-principal-roles",
          root: "some-slice-root",
          payload: { source: "some-event-hash", revision: 4 },
        },
      ],
    });
  });

  it("should write a record that holds nothing as no roles, with its revision", async () => {
    const steps = [];
    await main({
      operation: { id: "some-event-hash", source: source([], 6) },
      logEventsFn: async (events) => steps.push(events),
    });
    assert.deepEqual(steps[0][0].payload, { subject, roles: [], revision: 6 });
  });

  it("should not finish when the principal's store refuses the step", async () => {
    await assert.rejects(
      main({
        operation: { id: "some-event-hash", source: source(["GroupMember"], 0) },
        logEventsFn: async () => {
          throw new Error("away");
        },
      }),
      { message: "away" }
    );
  });
});
