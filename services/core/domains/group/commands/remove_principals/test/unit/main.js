import assert from "node:assert/strict";

import main from "../../main.js";

const principals = [
  { root: "some-root", service: "some-service", network: "some.network" },
  {
    root: "other-root",
    service: "some-service",
    network: "some.network",
    roles: ["GroupAdmin"],
  },
];

describe("Command handler unit tests", () => {
  it("should ask the owner to remove what was sent and pass its status on", async () => {
    for (const statusCode of [202, 204]) {
      const calls = [];
      const result = await main({
        payload: { principals },
        root: "some-group-root",
        commandFn: async (call) => {
          calls.push(call);
          return { statusCode };
        },
      });
      assert.deepEqual(calls, [
        {
          domain: "group",
          name: "change-principals",
          root: "some-group-root",
          options: { operation: "remove", principals },
        },
      ]);
      assert.deepEqual(result, { statusCode });
    }
  });

  it("should pass on the owner's refusal", async () => {
    const refusal = Object.assign(new Error("This group isn't accessible."), {
      statusCode: 403,
    });
    await assert.rejects(
      main({
        payload: { principals },
        root: "some-group-root",
        commandFn: async () => {
          throw refusal;
        },
      }),
      refusal
    );
  });
});
