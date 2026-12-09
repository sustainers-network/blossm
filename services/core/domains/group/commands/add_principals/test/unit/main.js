import assert from "node:assert/strict";

import main from "../../main.js";

const principal = (name, roles = ["GroupMember"]) => ({
  root: `${name}-root`,
  service: "some-service",
  network: "some.network",
  roles,
});

// The command that owns a group's principals, answering what it is told to.
const owner = (reply = { statusCode: 202 }) => {
  const calls = [];
  return {
    calls,
    commandFn: async (call) => {
      calls.push(call);
      return reply;
    },
  };
};

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  it("should ask the owner to add what was sent and pass its answer on", async () => {
    const { calls, commandFn } = owner();
    const principals = [principal("some"), principal("other", ["GroupAdmin"])];
    const result = await main({
      payload: { principals },
      root: "some-group-root",
      commandFn,
    });
    assert.deepEqual(calls, [
      {
        domain: "group",
        name: "change-principals",
        root: "some-group-root",
        options: { operation: "add", principals },
      },
    ]);
    assert.deepEqual(result, { statusCode: 202 });
  });

  it("should pass on that nothing changed", async () => {
    const { commandFn } = owner({ statusCode: 204 });
    assert.deepEqual(
      await main({
        payload: { principals: [principal("some")] },
        root: "some-group-root",
        commandFn,
      }),
      { statusCode: 204 }
    );
  });

  it("should name no root for a new group and answer the group that was made", async () => {
    const group = { root: "new-root", service: "some-service", network: "some.network" };
    const { calls, commandFn } = owner({
      statusCode: 202,
      body: { receipt: { group } },
    });
    const result = await main({
      payload: { principals: [principal("some")] },
      commandFn,
    });
    assert.equal("root" in calls[0], false);
    assert.deepEqual(result, {
      statusCode: 202,
      response: { receipt: { group } },
    });
  });

  it("should pass on the owner's refusal", async () => {
    const refusal = Object.assign(new Error("Event number incorrect."), {
      statusCode: 412,
    });
    const error = await thrownBy(() =>
      main({
        payload: { principals: [principal("some")] },
        root: "some-group-root",
        commandFn: async () => {
          throw refusal;
        },
      })
    );
    assert.equal(error, refusal);
  });

  it("should take a hundred principals at a time and no more", async () => {
    const { calls, commandFn } = owner();
    const many = (count) =>
      Array.from({ length: count }, (_, i) => principal(`some-${i}`));
    await main({ payload: { principals: many(100) }, root: "some-root", commandFn });
    assert.equal(calls.length, 1);
    const error = await thrownBy(() =>
      main({ payload: { principals: many(101) }, root: "some-root", commandFn })
    );
    assert.equal(error.statusCode, 400);
    assert.equal(calls.length, 1);
  });

  it("should refuse a principal with no role or an empty part before asking the owner", async () => {
    const { calls, commandFn } = owner();
    for (const bad of [
      { ...principal("some"), roles: [] },
      { ...principal("some"), root: "" },
      { ...principal("some"), service: "" },
    ]) {
      const error = await thrownBy(() =>
        main({ payload: { principals: [bad] }, root: "some-root", commandFn })
      );
      assert.equal(error.statusCode, 400);
    }
    assert.deepEqual(calls, []);
  });
});
