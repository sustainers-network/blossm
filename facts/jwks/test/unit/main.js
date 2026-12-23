import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, replace } from "sinon";

chai.use(sinonChai);
const { expect } = chai;

import deps from "../../deps.js";
import main from "../../main.js";

const project = "some-project";
process.env.GCP_PROJECT = project;

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });

  it("returns all enabled access and updates AKP JWKs by default", async () => {
    const accessKey = {
      kty: "AKP",
      alg: "ML-DSA-65",
      use: "sig",
      kid: "access-2",
      pub: "some-access-pub",
    };
    const updatesKey = {
      kty: "AKP",
      alg: "ML-DSA-65",
      use: "sig",
      kid: "updates-1",
      pub: "some-updates-pub",
    };
    const publicKeysFake = fake(async ({ key }) =>
      key === "access" ? [accessKey] : [updatesKey],
    );
    replace(deps, "publicKeys", publicKeysFake);

    const result = await main();

    expect(result).to.deep.equal({
      headers: {
        "Cache-Control": "public, max-age=300",
      },
      response: {
        keys: [accessKey, updatesKey],
      },
    });
    expect(publicKeysFake).to.have.been.calledTwice;
    expect(publicKeysFake).to.have.been.calledWith({
      ring: "jwt",
      key: "access",
      location: "global",
      project,
    });
    expect(publicKeysFake).to.have.been.calledWith({
      ring: "jwt",
      key: "updates",
      location: "global",
      project,
    });
  });

  it("filters to one allowlisted key name and refuses any other", async () => {
    const updatesKey = {
      kty: "AKP",
      alg: "ML-DSA-65",
      use: "sig",
      kid: "updates-3",
      pub: "some-updates-pub",
    };
    const publicKeysFake = fake.resolves([updatesKey]);
    replace(deps, "publicKeys", publicKeysFake);

    const result = await main({ query: { key: "updates" } });

    expect(result).to.deep.equal({
      headers: {
        "Cache-Control": "public, max-age=300",
      },
      response: {
        keys: [updatesKey],
      },
    });
    expect(publicKeysFake).to.have.been.calledOnceWith({
      ring: "jwt",
      key: "updates",
      location: "global",
      project,
    });

    const error = new Error("not found");
    replace(deps, "notFoundError", { message: fake.returns(error) });
    for (const badKey of ["challenge", "refresh", "admin", "__proto__", ""]) {
      let thrown;
      try {
        await main({ query: { key: badKey } });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).to.equal(error);
    }
    expect(publicKeysFake).to.have.been.calledOnce;
  });
});
