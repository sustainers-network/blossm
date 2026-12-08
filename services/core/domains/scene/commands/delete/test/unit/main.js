import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, useFakeTimers } from "sinon";
import commandPost from "@blossm/command-post";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

process.env.DOMAIN = "scene";
process.env.SERVICE = "core";
process.env.NETWORK = "some.network";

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
      : { state: { group, ...(deleted && { deleted }) }, lastEventNumber: 4 }
  );
const statusCode = async (admins) => {
  try {
    await main({
      context,
      payload: { scene },
      aggregateFn: stores({ admins }),
      logEventsFn: async () => {},
    });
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

    const logEventsFn = fake.resolves();

    const result = await main({
      context,
      payload: { scene },
      aggregateFn,
      logEventsFn,
    });

    expect(logEventsFn).to.have.been.calledOnceWith([
      {
        root: scene.root,
        action: "delete",
        // The number after the scene's last event: the store writes a
        // numbered event before the command answers, so the 202 is only
        // given for a delete that is committed.
        correctNumber: 5,
        payload: { deleted: deps.stringDate() },
      },
    ]);
    expect(result).to.deep.equal({ statusCode: 202 });
    expect(aggregateFn).to.have.been.calledWith(scene.root);
    expect(aggregateFn).to.have.been.calledWith(group.root, {
      domain: "group",
      notFoundThrows: false,
    });
  });
  // The command as the runtime runs it for a request.
  const post = async ({ aggregateFn, addFn = fake() }) => {
    const order = [];
    const none = () => fake();
    const reply = (code) => {
      order.push(code);
      return res;
    };
    const res = { set: () => res, send: () => res, status: reply, sendStatus: reply };
    await commandPost({
      mainFn: main,
      aggregateFn: () => aggregateFn,
      addFn: async (write) => {
        addFn(write);
        order.push("written");
      },
      commandFn: none,
      queryAggregatesFn: none,
      readFactFn: none,
      streamFactFn: none,
      countFn: none,
    })({ body: { payload: { scene }, context, headers: {} } }, res);
    return order;
  };
  it("answers 202 only once the store has written the delete", async () => {
    const addFn = fake();

    const order = await post({
      aggregateFn: stores({ admins: [principal.root] }),
      addFn,
    });

    expect(order).to.deep.equal(["written", 202]);
    // Sent to the store itself, with its number, and not to the queue.
    const { domain, async, eventData } = addFn.firstCall.args[0];
    expect({ domain, async }).to.deep.equal({ domain: "scene", async: false });
    expect(eventData[0].number).to.equal(5);
    expect(eventData[0].event.headers.action).to.equal("delete");
  });
  it("answers 204 and writes nothing for a scene whose delete is written", async () => {
    const addFn = fake();

    const order = await post({
      aggregateFn: stores({ deleted: deps.stringDate() }),
      addFn,
    });

    expect(order).to.deep.equal([204]);
    expect(addFn).to.not.have.been.called;
  });
  it("refuses a scene whose registration isn't finished, writes nothing, and deletes it once it is", async () => {
    // The scene store, as scene.register leaves it paused after the group's
    // first entries: `register` at 0, and no `complete` yet.
    const written = [{ group, principal: { root: "some-founder-root" } }];
    const aggregateFn = fake(async (_root, { domain } = {}) =>
      domain == "group"
        ? { state: { admins: [principal.root] } }
        : {
            state: Object.assign({}, ...written),
            lastEventNumber: written.length - 1,
          }
    );
    const addFn = fake(({ eventData }) => {
      for (const { event, number } of eventData) {
        expect(number).to.equal(written.length);
        written.push(event.payload);
      }
    });

    let error;
    try {
      await post({ aggregateFn, addFn });
    } catch (e) {
      error = e;
    }
    expect(error.statusCode).to.equal(409);
    expect(error.info().reason).to.equal("registering");
    // Refused before the group was read, and nothing was written.
    expect(aggregateFn).to.have.been.calledOnce;
    expect(addFn).to.not.have.been.called;

    // The registration stores its completion at the number after `register`.
    written.push({ source: "some-register-event-hash" });

    expect(await post({ aggregateFn, addFn })).to.deep.equal(["written", 202]);
    expect(written).to.have.lengthOf(3);
    expect(written[2].deleted).to.be.a("string");
  });
  it("deletes a scene stored before registrations were finished in steps", async () => {
    const logEventsFn = fake.resolves();
    await main({
      context,
      payload: { scene },
      aggregateFn: fake(async (_root, { domain } = {}) =>
        domain == "group"
          ? { state: { admins: [principal.root] } }
          : { state: { group, founder: principal.root }, lastEventNumber: 0 }
      ),
      logEventsFn,
    });
    const [[written]] = logEventsFn.firstCall.args;
    expect(written.action).to.equal("delete");
    expect(written.correctNumber).to.equal(1);
  });
  describe("when the scene's number is taken", () => {
    const stale = () =>
      Object.assign(new Error("Event number incorrect."), { statusCode: 412 });
    // The scene and its group as each attempt finds them. The last is found
    // from then on.
    const readings = (...found) => {
      let attempt = -1;
      return fake(async (_root, { domain } = {}) => {
        if (domain != "group") attempt = Math.min(attempt + 1, found.length - 1);
        const { admins = [principal.root], deleted, lastEventNumber } = found[attempt];
        return domain == "group"
          ? { state: { admins } }
          : { state: { group, ...(deleted && { deleted }) }, lastEventNumber };
      });
    };
    const lost = (found, logEventsFn = fake.rejects(stale())) =>
      main({
        context,
        payload: { scene },
        aggregateFn: readings({ lastEventNumber: 4 }, found),
        logEventsFn,
      }).then(
        (result) => ({ result, logEventsFn }),
        (error) => ({ error, logEventsFn })
      );

    it("should answer as for a deleted scene when another delete took it", async () => {
      const { result, logEventsFn } = await lost({
        deleted: "some-date",
        lastEventNumber: 5,
      });
      expect(result).to.be.undefined;
      expect(logEventsFn).to.have.been.calledOnce;
    });
    it("should write at the next number when the scene is still there and the caller still administers its group", async () => {
      const { result, logEventsFn } = await lost(
        { lastEventNumber: 5 },
        fake(async ([{ correctNumber }]) => {
          if (correctNumber == 5) throw stale();
        })
      );
      expect(result).to.deep.equal({ statusCode: 202 });
      expect(logEventsFn.secondCall.args[0][0].correctNumber).to.equal(6);
    });
    it("should refuse a caller who no longer administers the group", async () => {
      const { error, logEventsFn } = await lost({ admins: [], lastEventNumber: 5 });
      expect(error.statusCode).to.equal(403);
      expect(logEventsFn).to.have.been.calledOnce;
    });
    it("should pass on a third refused number, and any other failure at once", async () => {
      const refused = await lost({ lastEventNumber: 5 });
      expect(refused.error.statusCode).to.equal(412);
      expect(refused.logEventsFn).to.have.been.calledThrice;

      const failure = new Error("the store was not reached");
      const failed = await lost({ lastEventNumber: 5 }, fake.rejects(failure));
      expect(failed.error).to.equal(failure);
      expect(failed.logEventsFn).to.have.been.calledOnce;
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
