import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main, { GRACE_PERIOD_MS } from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const now = "2026-12-23T00:00:00.000Z";
const nowMs = Date.parse(now);

describe("Command handler unit tests", () => {
  beforeEach(() => {
    delete process.env.NODE_ENV;
    replace(deps, "stringDate", fake.returns(now));
  });
  afterEach(() => {
    delete process.env.NODE_ENV;
    restore();
  });

  it("handles healthy, first-failure, within-grace, past-grace suspension, and recovered nodes", async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const nodes = new Map([
      [
        "node-unverified",
        {
          headers: { root: "node-unverified" },
          lastEventNumber: 1,
          state: { network: "unverified.example" },
        },
      ],
      [
        "node-healthy",
        {
          headers: { root: "node-healthy" },
          lastEventNumber: 2,
          state: {
            network: "healthy.example",
            verified: "2026-12-01T00:00:00.000Z",
          },
        },
      ],
      [
        "node-first-fail",
        {
          headers: { root: "node-first-fail" },
          lastEventNumber: 2,
          state: {
            network: "failing1.example",
            verified: "2026-12-01T00:00:00.000Z",
          },
        },
      ],
      [
        "node-in-grace",
        {
          headers: { root: "node-in-grace" },
          lastEventNumber: 3,
          state: {
            network: "grace.example",
            verified: "2026-12-01T00:00:00.000Z",
            verificationFailingSince: new Date(nowMs - 3 * dayMs).toISOString(),
          },
        },
      ],
      [
        "node-past-grace",
        {
          headers: { root: "node-past-grace" },
          lastEventNumber: 3,
          state: {
            network: "expired.example",
            verified: "2026-12-01T00:00:00.000Z",
            verificationFailingSince: new Date(
              nowMs - GRACE_PERIOD_MS - 1000,
            ).toISOString(),
          },
        },
      ],
      [
        "node-already-suspended",
        {
          headers: { root: "node-already-suspended" },
          lastEventNumber: 4,
          state: {
            network: "stilldown.example",
            verified: "2026-12-01T00:00:00.000Z",
            verificationFailingSince: "2026-12-01T00:00:00.000Z",
            suspended: "2026-12-09T00:00:00.000Z",
          },
        },
      ],
      [
        "node-recovered",
        {
          headers: { root: "node-recovered" },
          lastEventNumber: 4,
          state: {
            network: "restored.example",
            verified: "2026-12-01T00:00:00.000Z",
            verificationFailingSince: "2026-12-01T00:00:00.000Z",
            suspended: "2026-12-09T00:00:00.000Z",
          },
        },
      ],
    ]);

    replace(
      deps,
      "resolveTxt",
      fake(async (record) => {
        if (record === "_blossm.healthy.example")
          return [["blossm-node=node-healthy"]];
        if (record === "_blossm.restored.example")
          return [["blossm-node=node-recovered"]];
        throw new Error("ENOTFOUND");
      }),
    );

    const logEventsFn = fake.resolves();
    const result = await main({
      queryAggregatesFn: fake.resolves([...nodes.values()]),
      aggregateFn: fake(async (root) => nodes.get(root)),
      logEventsFn,
    });

    expect(result).to.deep.equal({
      statusCode: 200,
      response: {
        checked: 6,
        recovered: 1,
        failing: 2,
        suspended: 1,
        errors: 0,
      },
    });
    expect(logEventsFn.getCalls().map((c) => c.args[0][0])).to.deep.equal([
      {
        action: "record-verification-failure",
        root: "node-first-fail",
        correctNumber: 3,
        payload: { verificationFailingSince: now },
      },
      {
        action: "suspend",
        root: "node-past-grace",
        correctNumber: 4,
        payload: { suspended: now },
      },
      {
        action: "verify",
        root: "node-recovered",
        correctNumber: 5,
        payload: { verified: now },
      },
    ]);
  });

  it("retries 412 conflicts and continues processing remaining nodes on storage error", async () => {
    const nodeA = {
      headers: { root: "node-a" },
      lastEventNumber: 2,
      state: { network: "a.example", verified: "2026-12-01T00:00:00.000Z" },
    };
    const nodeB = {
      headers: { root: "node-b" },
      lastEventNumber: 2,
      state: { network: "b.example", verified: "2026-12-01T00:00:00.000Z" },
    };
    replace(deps, "resolveTxt", fake.rejects(new Error("ENOTFOUND")));

    let aAttempts = 0;
    const logEventsFn = fake(async (events) => {
      if (events[0].root === "node-a") {
        aAttempts++;
        if (aAttempts === 1) {
          throw Object.assign(new Error("conflict"), { statusCode: 412 });
        }
        return;
      }
      throw new Error("storage down");
    });

    const result = await main({
      queryAggregatesFn: fake.resolves([nodeA, nodeB]),
      aggregateFn: fake(async (root) => (root === "node-a" ? nodeA : nodeB)),
      logEventsFn,
    });

    expect(aAttempts).to.equal(2);
    expect(result).to.deep.equal({
      statusCode: 500,
      response: {
        checked: 2,
        recovered: 0,
        failing: 1,
        suspended: 0,
        errors: 1,
      },
    });
  });
});
