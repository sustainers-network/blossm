import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

let clock;
const service = "some-service";
const network = "some.network";
const principal = { root: "some-principal-root", service, network };
const context = { principal };
const scene = { root: "some-root", service, network };
const group = { root: "some-group-root", service, network };
const role = (id, root = group.root, domain = "group") => ({
  id,
  subject: { root, domain, service, network },
});

// The scene and the caller's principal.
const stores = ({ roles, deleted } = {}) =>
  fake(async (_root, { domain } = {}) =>
    domain == "principal"
      ? roles && { state: { roles } }
      : { state: { group, ...(deleted && { deleted }) } }
  );
const statusCode = async (roles) => {
  try {
    await main({ context, payload: { scene }, aggregateFn: stores({ roles }) });
  } catch (e) {
    return e.statusCode;
  }
};

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(Date.now());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should let an admin of the scene's group delete it", async () => {
    const aggregateFn = stores({
      roles: [role("GroupMember"), role("GroupAdmin")],
    });

    const result = await main({ context, payload: { scene }, aggregateFn });

    expect(result).to.deep.equal({
      events: [
        {
          root: scene.root,
          action: "delete",
          payload: { deleted: deps.stringDate() },
        },
      ],
    });
    expect(aggregateFn).to.have.been.calledWith(scene.root);
    expect(aggregateFn).to.have.been.calledWith(principal.root, {
      domain: "principal",
      notFoundThrows: false,
    });
  });
  it("should return nothing if the scene has already been deleted", async () => {
    expect(
      await main({
        context,
        payload: { scene },
        aggregateFn: stores({ deleted: deps.stringDate() }),
      })
    ).to.be.undefined;
  });
  it("should refuse anyone who isn't an admin of the scene's group", async () => {
    for (const roles of [
      undefined,
      [],
      [role("GroupMember")],
      [role("GroupAdmin", "some-other-group-root")],
      [role("GroupAdmin", group.root, "account")],
    ])
      expect(await statusCode(roles)).to.equal(403);
  });
});
