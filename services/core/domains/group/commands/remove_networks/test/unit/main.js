import * as chai from "chai";

import main from "../../main.js";

const { expect } = chai;

const root = "some-group-root";
const home = "some.home-network";
const context = { network: home, principal: { root: "some-admin-root" } };
const aggregateFn = async () => ({
  lastEventNumber: 4,
  state: { networks: [home, "some.other-network"], admins: ["some-admin-root"] },
});
const run = (networks, ctx = context) =>
  main({ context: ctx, payload: { networks }, root, aggregateFn });
const statusCode = async (...args) => {
  try {
    await run(...args);
  } catch (e) {
    return e.statusCode;
  }
};
const refusals = (networks) => async () => {
  // Not an admin, or acting through a network the group doesn't let in.
  expect(
    await statusCode(networks, { ...context, principal: { root: "some-member-root" } })
  ).to.equal(403);
  expect(
    await statusCode(networks, { ...context, network: "some.outside-network" })
  ).to.equal(403);
  expect(await statusCode(Array(21).fill("some.network"))).to.equal(400);
};

describe("Command handler unit tests", () => {
  it("should shut out the networks that are in, with a numbered event", async () => {
    expect(
      await run(["some.other-network", "some.other-network", "some.never-network"])
    ).to.deep.equal({
      events: [
        {
          action: "remove-networks",
          root,
          correctNumber: 5,
          payload: { networks: ["some.other-network"] },
        },
      ],
    });
    expect(await run(["some.never-network"])).to.be.undefined;
  });
  it("should refuse anyone but an admin acting through a network that is in", refusals(["some.other-network"]));
  it("should keep the network the admin is acting through", async () => {
    expect(await statusCode([home, "some.other-network"])).to.equal(400);
  });
});
