import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const root = "some-key-root";
const context = { origin: { root, service: "system", network: "some-network" } };
// The whole of what leaves the fact, for any key.
const answer = (valid) => ({
  response: { valid },
  headers: { "Cache-Control": "no-store" },
});
const refusal = (statusCode) =>
  Object.assign(new Error("some-message"), { statusCode });

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should answer valid for a key whose state is read, and nothing else", async () => {
    const readFactFake = fake.resolves({
      body: { root, secret: "some-hash", principal: "some-principal" },
    });
    const result = await main({ context, readFactFn: readFactFake });
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "state",
      domain: "key",
      service: "system",
      root,
    });
    expect(result).to.deep.equal(answer(true));
  });
  it("should answer valid for a connection token naming context.key with no origin", async () => {
    const readFactFake = fake.resolves({ body: { root } });
    const result = await main({
      context: { key: { root, service: "system", network: "some-network" } },
      readFactFn: readFactFake,
    });
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "state",
      domain: "key",
      service: "system",
      root,
    });
    expect(result).to.deep.equal(answer(true));
  });
  it("should read the context's origin and never a root or query that was sent", async () => {
    const readFactFake = fake.resolves({ body: {} });
    await main({
      root: "some-other-root",
      query: {
        root: "some-other-root",
        origin: { root: "some-other-root" },
        context: { origin: { root: "some-other-root" } },
      },
      // A connection's own key is not what is asked about.
      context: { ...context, key: { root: "some-other-root" } },
      readFactFn: readFactFake,
    });
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "state",
      domain: "key",
      service: "system",
      root,
    });
  });
  it("should answer not valid for a revoked key", async () => {
    const result = await main({
      context,
      readFactFn: fake.rejects(refusal(401)),
    });
    expect(result).to.deep.equal(answer(false));
  });
  it("should answer not valid for a key that does not exist", async () => {
    const result = await main({
      context,
      readFactFn: fake.rejects(refusal(404)),
    });
    expect(result).to.deep.equal(answer(false));
  });
  it("should answer not valid for a malformed key without reading anything", async () => {
    for (const malformed of [
      undefined,
      {},
      { origin: undefined },
      { origin: null },
      { origin: "" },
      { origin: root },
      { origin: {} },
      { origin: { root: "" } },
      { origin: { root: null } },
      { origin: { root: 1 } },
      { origin: { root: { root } } },
      { origin: { root: [root] } },
      { key: null },
      { key: { root: "" } },
    ]) {
      const readFactFake = fake();
      const result = await main({
        root,
        context: malformed,
        readFactFn: readFactFake,
      });
      expect(result).to.deep.equal(answer(false));
      expect(readFactFake).to.not.have.been.called;
    }
  });
  it("should throw when the state can't be read", async () => {
    for (const statusCode of [undefined, 403, 500]) {
      const error = refusal(statusCode);
      try {
        await main({ context, readFactFn: fake.rejects(error) });

        //shouldn't get called
        expect(1).to.equal(2);
      } catch (err) {
        expect(err).to.equal(error);
      }
    }
  });
});
