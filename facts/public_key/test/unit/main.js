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
  it("returns the public key of the version asked for", async () => {
    const key = "some-pem";
    const publicKeyFake = fake.resolves(key);
    replace(deps, "publicKey", publicKeyFake);

    const result = await main({ query: { version: "2" } });

    expect(result).to.deep.equal({ response: { key } });
    expect(publicKeyFake).to.have.been.calledOnceWith({
      ring: "jwt",
      key: "access",
      location: "global",
      version: "2",
      project,
    });
  });
  it("returns the public key of jwt/updates when asked, and refuses any other key name", async () => {
    const key = "some-updates-pem";
    const publicKeyFake = fake.resolves(key);
    replace(deps, "publicKey", publicKeyFake);

    const result = await main({ query: { key: "updates", version: "3" } });

    expect(result).to.deep.equal({ response: { key } });
    expect(publicKeyFake).to.have.been.calledOnceWith({
      ring: "jwt",
      key: "updates",
      location: "global",
      version: "3",
      project,
    });

    const error = new Error("not found");
    replace(deps, "notFoundError", { message: fake.returns(error) });
    for (const badKey of ["challenge", "refresh", "admin", "__proto__"]) {
      let thrown;
      try {
        await main({ query: { key: badKey, version: "1" } });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).to.equal(error);
    }
    expect(publicKeyFake).to.have.been.calledOnce;
  });
  it("does not find a version that has no usable key, or no version at all", async () => {
    replace(deps, "publicKey", fake.resolves(undefined));
    const error = new Error("not found");
    const messageFake = fake.returns(error);
    replace(deps, "notFoundError", { message: messageFake });

    for (const input of [{ query: { version: "9" } }, { query: {} }, {}]) {
      let thrown;
      try {
        await main(input);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).to.equal(error);
    }
    expect(messageFake).to.have.been.calledWith(
      "This key version isn't found.",
    );
  });
});
