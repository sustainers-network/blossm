import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const root = "some-root";
const context = { network, principal: { root, service, network } };
const role = (id, subjectRoot, domain = "group") => ({
  id,
  subject: { root: subjectRoot, domain, service, network },
});

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return each group the principal holds a role in, once", async () => {
    const aggregateFake = fake.returns({
      state: {
        roles: [
          role("GroupMember", "some-group-root"),
          role("GroupAdmin", "some-group-root"),
          role("GroupMember", "some-other-group-root"),
          role("AccountAdmin", "some-account-root", "account"),
        ],
      },
    });

    const result = await main({ context, aggregateFn: aggregateFake });

    expect(aggregateFake).to.have.been.calledWith(root, {
      notFoundThrows: false,
    });
    expect(result).to.deep.equal({
      response: [
        { root: "some-group-root", service, network },
        { root: "some-other-group-root", service, network },
      ],
    });
  });
  it("should return nothing for a principal with no roles or no record", async () => {
    for (const aggregate of [undefined, { state: {} }])
      expect(
        await main({ context, aggregateFn: fake.returns(aggregate) })
      ).to.deep.equal({ response: [] });
  });
});
