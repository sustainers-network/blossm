import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const root = "some-root";
const secret = "some-secret";
const scene = { root: "some-scene-root", service: "core", network: "some-network" };
const principal = { root: "some-principal-root", service: "core", network: "some-network" };
const network = "some-network";
const domain = "some-domain";
const key = (state = {}) =>
  fake.resolves({ state: { secret, scene, principal, network, domain, ...state } });
const refusal = (statusCode) =>
  Object.assign(new Error("some-message"), { statusCode });
// What the fact throws, as the caller is answered it.
const thrown = async (args) => {
  try {
    await main({ root, ...args });
  } catch (e) {
    return e;
  }
};
const refused = {
  statusCode: 401,
  code: "InvalidCredentials",
  message: "This key isn't valid.",
  info: {},
};

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return the state of a key whose scene is there", async () => {
    const aggregateFake = key();
    const readFactFake = fake.resolves({ body: false });
    const result = await main({
      root,
      aggregateFn: aggregateFake,
      readFactFn: readFactFake,
    });
    expect(aggregateFake).to.have.been.calledWith(root, {
      domain: "key",
      service: "system",
    });
    // The scene and principal asked about are the key's own, as stored.
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "deleted",
      domain: "scene",
      service: "core",
      context: { scene, principal },
    });
    expect(result).to.deep.equal({
      response: { root, secret, scene, principal, network, domain },
    });
  });
  it("should throw when the key isn't found", async () => {
    const error = new Error("some-message");
    const readFactFake = fake();
    expect(
      await thrown({ aggregateFn: fake.rejects(error), readFactFn: readFactFake })
    ).to.equal(error);
    expect(readFactFake).to.not.have.been.called;
  });
  it("should refuse a revoked key without asking about its scene", async () => {
    const readFactFake = fake();
    const error = await thrown({
      aggregateFn: key({ revoked: "2020-01-01T00:00:00.000Z" }),
      readFactFn: readFactFake,
    });
    expect(error.toJSON()).to.deep.equal(refused);
    expect(readFactFake).to.not.have.been.called;
  });
  it("should refuse a key whose scene is deleted, gone, or no longer holds its principal, all alike", async () => {
    for (const readFactFn of [
      // Deleted.
      fake.resolves({ body: true }),
      // The principal is out of the scene's group.
      fake.rejects(refusal(401)),
      // No such scene.
      fake.rejects(refusal(404)),
      // Not an answer.
      fake.resolves(),
      fake.resolves({}),
      fake.resolves({ body: "false" }),
      fake.resolves({ body: 0 }),
      fake.resolves({ body: null }),
    ])
      expect(
        (await thrown({ aggregateFn: key(), readFactFn })).toJSON()
      ).to.deep.equal(refused);
  });
  it("should throw when the scene can't be asked about, and answer nothing", async () => {
    for (const statusCode of [undefined, 403, 500, 503]) {
      const error = refusal(statusCode);
      expect(
        await thrown({ aggregateFn: key(), readFactFn: fake.rejects(error) })
      ).to.equal(error);
    }
  });
});
