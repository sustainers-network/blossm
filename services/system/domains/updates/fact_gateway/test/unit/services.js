import * as chai from "chai";
import sinonChai from "sinon-chai";
import { EventEmitter } from "node:events";
import { restore, fake, replace, useFakeTimers } from "sinon";

import deps from "../../deps.js";
import { createHub, CHANNEL_BUS } from "../../services.js";

chai.use(sinonChai);
const { expect } = chai;

process.env.NETWORK = "some.network";
process.env.CORE_NETWORK = "core.network";

const mockRes = () => {
  const res = new EventEmitter();
  res.chunks = [];
  res.statusCode = null;
  res.headers = null;
  res.writableEnded = false;
  res.writeHead = (status, headers) => {
    res.statusCode = status;
    res.headers = headers;
  };
  res.flushHeaders = fake();
  res.write = (chunk) => {
    res.chunks.push(chunk);
    return true;
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit("close");
  };
  return res;
};

describe("Updates fact gateway native SSE service", () => {
  let clock;
  beforeEach(() => {
    clock = useFakeTimers(Date.now());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("rejects unauthorized networks, missing contexts, and non-plain names", async () => {
    const hub = createHub();
    const handler = hub.handler();
    const getFake = fake();
    replace(deps, "get", getFake);

    for (const [query, context] of [
      [{ network: "evil.network", name: "scenes" }, {}],
      [{ network: "some.network", name: "a,b" }, {}],
      [{ network: "some.network", name: "scenes", key: "bad:key" }, {}],
      [{ network: "some.network", name: "sessions", context: "session" }, {}],
    ]) {
      let err;
      try {
        await handler({ query, context, token: "t" }, mockRes());
      } catch (e) {
        err = e;
      }
      expect(err.statusCode).to.equal(403);
    }
    expect(getFake).to.not.have.been.called;
  });

  it("opens an SSE stream via PG LISTEN by default, fans out updates, and closes on session/key revocation", async () => {
    const closeBusFake = fake.resolves();
    let capturedOnMessage;
    let capturedOnReconnect;
    let capturedDrain;

    replace(deps, "get", fake.resolves({ body: "chan-scenes" }));
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg", database: "views" }));
    replace(
      deps,
      "pgListen",
      fake(async ({ channel, onMessage, onReconnect }) => {
        expect(channel).to.equal(CHANNEL_BUS);
        capturedOnMessage = onMessage;
        capturedOnReconnect = onReconnect;
        return { close: closeBusFake };
      }),
    );
    replace(
      deps,
      "onDrain",
      fake(async (fn) => {
        capturedDrain = fn;
        return () => {};
      }),
    );

    const hub = createHub({ heartbeatMs: 1000, streamTtlMs: 5000, idleDisconnectMs: 2000 });
    const handler = hub.handler();

    const req1 = new EventEmitter();
    req1.query = { network: "some.network", name: "scenes" };
    req1.context = { session: { root: "sess-1" }, origin: { root: "key-1" } };
    req1.token = "updates-jwt";
    const res1 = mockRes();

    await handler(req1, res1);

    expect(res1.statusCode).to.equal(200);
    expect(res1.headers["Content-Type"]).to.equal("text/event-stream; charset=utf-8");
    expect(res1.chunks[0]).to.equal(": connected\n\n");
    expect(hub.stats()).to.deep.equal({
      clients: 1,
      channels: 1,
      sessions: 1,
      accounts: 0,
      keys: 1,
    });

    // Fan-out update frame.
    capturedOnMessage(
      JSON.stringify({ k: "u", cs: ["chan-scenes", "other"], d: { id: "row-1", type: "update" } }),
    );
    expect(res1.chunks[1]).to.equal('data: {"id":"row-1","type":"update"}\n\n');

    // Heartbeat after 1s.
    clock.tick(1000);
    expect(res1.chunks[2]).to.equal(": keep-alive\n\n");

    // Revocation via origin key closes the stream immediately.
    capturedOnMessage(JSON.stringify({ k: "c", key: "key-1" }));
    expect(res1.writableEnded).to.equal(true);
    expect(res1.chunks.at(-1)).to.equal(
      'event: closed\ndata: {"reason":"key_revoked"}\n\n',
    );
    expect(hub.stats().clients).to.equal(0);

    // Idle bus disconnects after 2s with 0 subscribers.
    clock.tick(2000);
    expect(closeBusFake).to.have.been.calledOnce;
    expect(capturedOnReconnect).to.be.a("function");
    expect(capturedDrain).to.be.a("function");
  });

  it("uses Redis subscribe when REDIS_CONNECTION is configured and closes streams on TTL & drain", async () => {
    const closeBusFake = fake.resolves();
    let capturedDrain;
    const redisSubFake = fake.resolves({ close: closeBusFake });

    replace(deps, "get", fake.resolves({ body: "chan-1" }));
    replace(deps, "isRedisConfigured", fake.returns(true));
    replace(deps, "redisSubscribe", redisSubFake);
    replace(
      deps,
      "onDrain",
      fake(async (fn) => {
        capturedDrain = fn;
        return () => {};
      }),
    );

    const hub = createHub({ heartbeatMs: 1000, streamTtlMs: 3000, idleDisconnectMs: 2000 });
    const handler = hub.handler();

    const reqA = new EventEmitter();
    reqA.query = { network: "some.network", name: "scenes" };
    reqA.context = { session: { root: "sess-a" } };
    reqA.token = "tok";
    const resA = mockRes();
    await handler(reqA, resA);

    expect(redisSubFake).to.have.been.calledOnce;

    // 5-min TTL (3s here) emits reconnect and closes.
    clock.tick(3000);
    expect(resA.writableEnded).to.equal(true);
    expect(resA.chunks.at(-1)).to.equal("event: reconnect\ndata: {}\n\n");

    // Drain closes active stream + bus.
    const reqB = new EventEmitter();
    reqB.query = { network: "some.network", name: "scenes" };
    reqB.context = { session: { root: "sess-b" } };
    reqB.token = "tok";
    const resB = mockRes();
    await handler(reqB, resB);

    await capturedDrain();
    expect(resB.writableEnded).to.equal(true);
    expect(resB.chunks.at(-1)).to.equal("event: reconnect\ndata: {}\n\n");
    expect(closeBusFake).to.have.been.calledOnce;
  });

  it("closes sibling account SSE streams on account credential change while keeping the acting session open", async () => {
    let capturedOnMessage;
    replace(deps, "get", fake.resolves({ body: "chan-acc" }));
    replace(deps, "isRedisConfigured", fake.returns(false));
    replace(deps, "pgEnvConnection", fake.resolves({ host: "pg" }));
    replace(
      deps,
      "pgListen",
      fake(async ({ onMessage }) => {
        capturedOnMessage = onMessage;
        return { close: fake.resolves() };
      }),
    );
    replace(deps, "onDrain", fake.resolves(() => {}));

    const hub = createHub({ heartbeatMs: 1000, streamTtlMs: 5000, idleDisconnectMs: 2000 });
    const handler = hub.handler();

    const reqActing = new EventEmitter();
    reqActing.query = { network: "some.network", name: "scenes" };
    reqActing.context = { session: { root: "sess-acting" }, account: { root: "acc-1" } };
    reqActing.token = "tok";
    const resActing = mockRes();
    await handler(reqActing, resActing);

    const reqSibling = new EventEmitter();
    reqSibling.query = { network: "some.network", name: "scenes" };
    reqSibling.context = { session: { root: "sess-sibling" }, account: { root: "acc-1" } };
    reqSibling.token = "tok";
    const resSibling = mockRes();
    await handler(reqSibling, resSibling);

    capturedOnMessage(
      JSON.stringify({ k: "c", account: "acc-1", exceptSession: "sess-acting" }),
    );
    expect(resSibling.writableEnded).to.equal(true);
    expect(resSibling.chunks.at(-1)).to.equal(
      'event: closed\ndata: {"reason":"credentials_changed"}\n\n',
    );
    expect(resActing.writableEnded).to.equal(false);

    // Without exceptSession (e.g. password recovery), all sessions for the account close.
    capturedOnMessage(JSON.stringify({ k: "c", account: "acc-1" }));
    expect(resActing.writableEnded).to.equal(true);
  });
});
