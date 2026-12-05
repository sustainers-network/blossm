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
  const group = { root: "some-group-root", service: "core", network: "n" };
  const role = (root, domain = "group") => ({
    id: "GroupMember",
    subject: { ...group, root, domain },
  });
  const aggregatesWith = (roles) =>
    fake((root) =>
      root == sceneRoot ? { state: { group } } : roles && { state: { roles } }
    );
  it("should return false for a principal with a role in the scene's group", async () => {
    const aggregateFake = aggregatesWith([role(group.root)]);

    const result = await main({
      context: { scene, principal },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(principal.root, {
      domain: "principal",
      notFoundThrows: false,
    });
    expect(result).to.deep.equal({ response: false });
  });
  it("should refuse a principal with no role in the scene's group", async () => {
    for (const [context, roles] of [
      [{ scene, principal }, [role("some-other-group-root")]],
      [{ scene, principal }, [role(group.root, "account")]],
      [{ scene, principal }, undefined],
      [{ scene }, [role(group.root)]],
    ]) {
      try {
        await main({ context, aggregateFn: aggregatesWith(roles) });
        expect.fail("a non-member must be refused");
      } catch (error) {
        expect(error.statusCode).to.equal(401);
      }
    }
  });
});
