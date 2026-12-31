import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, replace } from "sinon";

import deps from "../../deps.js";
import main, { CHANNEL_BUS } from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const view = { a: 1 };
const channel = "some-channel";
const type = "update";
const id = "some-id";
const trace = ["some-trace"];
const network = "some.node-network";
const context = {
  network,
  node: "some-node",
  connection: "some-connection",
  key: "some-key",
};
const name = "some-name";
const payload = { view, name, type, id, trace };
const ownNetwork = "some.own-network";
process.env.NETWORK = ownNetwork;

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });

  it("publishes via PG NOTIFY by default to the caller's network", async () => {
    const channelName = fake.returns(channel);
    const pgNotify = fake.resolves();
    replace(deps, "channelName", channelName);
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg", database: "views" }));
    replace(deps, "pgNotify", pgNotify);

    const result = await main({ payload, context });

    expect(result).to.be.undefined;
    expect(channelName).to.have.been.calledOnce;
    expect(channelName).to.have.been.calledWithMatch({ name, network });
    expect(pgNotify).to.have.been.calledOnceWith({
      host: "pg",
      database: "views",
      channel: CHANNEL_BUS,
      payload: JSON.stringify({
        k: "u",
        cs: [channel],
        d: { view, id, trace, type },
      }),
    });
  });

  it("publishes via Redis when REDIS_CONNECTION is configured", async () => {
    const redisPublish = fake.resolves();
    replace(deps, "channelName", fake.returns(channel));
    replace(deps, "isRedisConfigured", fake.returns(true));
    replace(deps, "redisPublish", redisPublish);

    await main({ payload: { name, type, id } });

    expect(redisPublish).to.have.been.calledOnceWith({
      channel: CHANNEL_BUS,
      payload: JSON.stringify({
        k: "u",
        cs: [channel],
        d: { id, type },
      }),
    });
  });

  it("expands batched principals and keys and chunks envelopes under 7500 bytes", async () => {
    const pgNotify = fake.resolves();
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg" }));
    replace(deps, "pgNotify", pgNotify);
    replace(
      deps,
      "channelName",
      fake(({ principal, key }) => `c-${principal?.root ?? "none"}-${key ?? "none"}`),
    );

    const principals = Array.from({ length: 200 }, (_, i) => ({
      root: `principal-${String(i).padStart(4, "0")}-${"x".repeat(30)}`,
      service: "core",
      network: ownNetwork,
    }));

    await main({
      payload: { name, type: "delete", id, principals, keys: ["k1"] },
    });

    expect(pgNotify.callCount).to.be.greaterThan(1);
    const seen = [];
    for (const call of pgNotify.getCalls()) {
      const raw = call.args[0].payload;
      expect(Buffer.byteLength(raw, "utf8")).to.be.at.most(7500);
      const parsed = JSON.parse(raw);
      expect(parsed.k).to.equal("u");
      expect(parsed.d).to.deep.equal({ id, type: "delete" });
      seen.push(...parsed.cs);
    }
    expect(seen).to.have.length(200);
  });

  it("drops oversized view payload so invalidation hint still fits in NOTIFY budget", async () => {
    const pgNotify = fake.resolves();
    replace(deps, "channelName", fake.returns(channel));
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg" }));
    replace(deps, "pgNotify", pgNotify);

    await main({
      payload: {
        name,
        type,
        id,
        view: { huge: "a".repeat(8000) },
      },
    });

    const parsed = JSON.parse(pgNotify.firstCall.args[0].payload);
    expect(parsed.d).to.deep.equal({ id, type });
  });

  it("publishes close control frames for session termination/compromise and key revocation events", async () => {
    const pgNotify = fake.resolves();
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg" }));
    replace(deps, "pgNotify", pgNotify);

    await main({
      operation: {
        source: {
          headers: {
            service: "core",
            domain: "session",
            action: "terminate",
            root: "sess-1",
          },
        },
      },
    });
    await main({
      operation: {
        source: {
          headers: {
            service: "core",
            domain: "session",
            action: "compromise",
            root: "sess-2",
          },
        },
      },
    });
    await main({
      operation: {
        source: {
          headers: {
            service: "core",
            domain: "account",
            action: "set-password",
            root: "acc-1",
          },
          payload: {
            credentialVersionSession: "sess-acting",
          },
        },
      },
    });
    await main({
      operation: {
        source: {
          headers: {
            service: "system",
            domain: "key",
            action: "revoke",
            root: "key-1",
          },
        },
      },
    });
    await main({
      operation: {
        source: {
          headers: {
            service: "system",
            domain: "node",
            action: "suspend",
            root: "node-1",
          },
        },
      },
      queryAggregatesFn: fake.resolves([
        { headers: { root: "key-from-node-1" } },
        { headers: { root: "key-from-node-2" } },
      ]),
    });

    expect(pgNotify.getCalls().map((c) => JSON.parse(c.args[0].payload))).to.deep.equal([
      { k: "c", session: "sess-1" },
      { k: "c", session: "sess-2" },
      { k: "c", account: "acc-1", exceptSession: "sess-acting" },
      { k: "c", key: "key-1" },
      { k: "c", key: "key-from-node-1" },
      { k: "c", key: "key-from-node-2" },
    ]);
  });

  it("answers 400 when channelName rejects invalid parts", async () => {
    replace(
      deps,
      "channelName",
      fake.throws(new TypeError("A channel can't be named with this network.")),
    );
    const pgNotify = fake.resolves();
    replace(deps, "pgNotify", pgNotify);

    let err;
    try {
      await main({ payload, context: { ...context, network: "some..network" } });
    } catch (e) {
      err = e;
    }
    expect(err.statusCode).to.equal(400);
    expect(pgNotify).to.not.have.been.called;
  });
});
