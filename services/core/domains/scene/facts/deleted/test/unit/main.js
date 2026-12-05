import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const sceneRoot = "some-scene-root";
const scene = {
  root: sceneRoot,
};

const domain = "some-domain";

process.env.DOMAIN = domain;

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return successfully", async () => {
    const deleted = "some-deleted";

    const aggregateFake = fake.returns({
      state: { deleted },
    });

    const result = await main({
      context: { scene },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(sceneRoot);
    expect(result).to.deep.equal({ response: true });
  });
  const principal = { root: "some-principal", service: "core", network: "n" };
  const group = { root: "some-group-root" };
  const aggregatesWith = (principals) =>
    fake((root) =>
      root == sceneRoot ? { state: { group } } : { state: { principals } }
    );
  it("should return false for a member of the scene's group", async () => {
    const aggregateFake = aggregatesWith([principal]);

    const result = await main({
      context: { scene, principal },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(group.root, {
      domain: "group",
    });
    expect(result).to.deep.equal({ response: false });
  });
  it("should refuse a principal that is not in the scene's group", async () => {
    for (const context of [
      { scene, principal: { ...principal, root: "some-other-principal" } },
      { scene },
    ]) {
      try {
        await main({ context, aggregateFn: aggregatesWith([principal]) });
        expect.fail("a non-member must be refused");
      } catch (error) {
        expect(error.statusCode).to.equal(401);
      }
    }
  });
});
