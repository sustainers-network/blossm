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

// The scene and its group.
const stores = ({ admins, deleted } = {}) =>
  fake(async (_root, { domain } = {}) =>
    domain == "group"
      ? admins && { state: { admins } }
      : { state: { group, ...(deleted && { deleted }) } }
  );
const statusCode = async (admins) => {
  try {
    await main({ context, payload: { scene }, aggregateFn: stores({ admins }) });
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
    const aggregateFn = stores({ admins: ["some-other-root", principal.root] });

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
    expect(aggregateFn).to.have.been.calledWith(group.root, {
      domain: "group",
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
    // Whatever roles they hold: the group's own list decides.
    for (const admins of [undefined, [], ["some-other-root"]])
      expect(await statusCode(admins)).to.equal(403);
  });
});
