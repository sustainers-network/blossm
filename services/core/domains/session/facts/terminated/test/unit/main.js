import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const sessionRoot = "some-session-root";
const session = {
  root: sessionRoot,
};

const domain = "some-domain";

process.env.DOMAIN = domain;

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return successfully", async () => {
    const terminated = "some-terminated";

    const aggregateFake = fake.returns({
      state: { terminated },
    });

    const result = await main({
      context: { session },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(sessionRoot);
    expect(result).to.deep.equal({ response: true });
  });
  it("should return false successfully", async () => {
    const aggregateFake = fake.returns({
      state: {},
    });

    const result = await main({
      context: { session },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(sessionRoot);
    expect(result).to.deep.equal({ response: false });
  });
  it("should return true for a sibling session superseded by account.credentialVersion", async () => {
    const aggregateFake = fake((root, opts) => {
      if (opts?.domain === "account") {
        return {
          state: {
            credentialVersion: 2,
            credentialVersionSession: "other-session-root",
          },
        };
      }
      return {
        state: {
          account: { root: "acc-1", service: "core", network: "some.network" },
          credentialVersion: 1,
        },
      };
    });

    const result = await main({
      context: { session },
      aggregateFn: aggregateFake,
    });

    expect(result).to.deep.equal({ response: true });
  });
  it("should return false for the acting session that bumped account.credentialVersion", async () => {
    const aggregateFake = fake((root, opts) => {
      if (opts?.domain === "account") {
        return {
          state: {
            credentialVersion: 2,
            credentialVersionSession: sessionRoot,
          },
        };
      }
      return {
        state: {
          account: { root: "acc-1", service: "core", network: "some.network" },
          credentialVersion: 1,
        },
      };
    });

    const result = await main({
      context: { session },
      aggregateFn: aggregateFake,
    });

    expect(result).to.deep.equal({ response: false });
  });
});
