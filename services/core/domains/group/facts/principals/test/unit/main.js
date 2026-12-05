import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
process.env.SERVICE = service;
process.env.NETWORK = network;

const root = "some-root";
const role = (id, domain = "group") => ({
  id,
  subject: { root, domain, service, network },
});
// A principal as the principal store returns it.
const stored = (name, roles) => ({
  root: name,
  service,
  network,
  state: { roles },
});
const member = (name, ids = ["GroupMember"]) => ({
  root: name,
  service,
  network,
  roles: ids,
});
const caller = { root: "some-caller", service, network };
const context = { principal: caller };
const holders = (others = []) =>
  fake.returns([
    stored(caller.root, [role("GroupMember"), role("GroupAdmin")]),
    ...others,
  ]);

// The group, and the caller's own principal.
const aggregates = (roles = [role("GroupMember"), role("GroupAdmin")]) =>
  fake(async (_root, { domain } = {}) =>
    domain == "principal"
      ? roles && { state: { roles } }
      : { state: { networks: ["some.listed-network"] } }
  );

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return the principals that hold a role in the group, a hundred at most", async () => {
    const others = [...Array(101)].map((_, i) =>
      stored(`some-principal${i}`, [role("GroupMember")])
    );
    const aggregateFake = aggregates();
    const queryAggregatesFake = holders(others);

    const result = await main({
      root,
      context,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFake,
    });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(queryAggregatesFake).to.have.been.calledWith({
      domain: "principal",
      queryPairs: [{ key: "roles.subject.root", value: root }],
    });
    expect(result.response).to.have.length(100);
    expect(result.response[0]).to.deep.equal(
      member(caller.root, ["GroupMember", "GroupAdmin"])
    );
    expect(result.response[1]).to.deep.equal(member("some-principal0"));
  });
  it("should leave out a principal whose role is over something else with that root", async () => {
    const result = await main({
      root,
      context,
      aggregateFn: aggregates(),
      queryAggregatesFn: holders([
        stored("some-other", [role("AccountAdmin", "account")]),
      ]),
    });

    expect(result.response).to.deep.equal([
      member(caller.root, ["GroupMember", "GroupAdmin"]),
    ]);
  });
  it("should refuse a caller that isn't a member, before searching the group", async () => {
    for (const [roles, ctx] of [
      [null, context],
      [[], context],
      [[role("AccountAdmin", "account")], context],
      [[role("GroupMember")], {}],
    ]) {
      const streamFake = fake();
      const queryAggregatesFake = fake.returns([]);
      let error;
      try {
        await main({
          root,
          context: ctx,
          aggregateFn: aggregates(roles),
          queryAggregatesFn: queryAggregatesFake,
          streamFn: streamFake,
        });
      } catch (e) {
        error = e;
      }
      expect(error && error.statusCode).to.equal(403);
      expect(queryAggregatesFake).to.not.have.been.called;
      expect(streamFake).to.not.have.been.called;
    }
  });
  it("should stream every member", async () => {
    const others = [...Array(101)].map((_, i) =>
      stored(`some-principal${i}`, [role("GroupMember")])
    );
    const streamFake = fake();

    await main({
      root,
      context,
      aggregateFn: aggregates(),
      queryAggregatesFn: holders(others),
      streamFn: streamFake,
    });

    expect(streamFake).to.have.callCount(102);
    expect(streamFake).to.have.been.calledWith(member("some-principal100"));
  });
  it("should refuse a node's key of a network the group doesn't list, before searching", async () => {
    const queryAggregatesFn = fake();
    for (const keyNetwork of ["some.other-network", undefined])
      try {
        await main({
          root,
          context: { key: { root: "some-key" }, network: keyNetwork },
          aggregateFn: aggregates(null),
          queryAggregatesFn,
        });
        expect(2).to.equal(3);
      } catch (e) {
        expect(e.statusCode).to.equal(403);
      }
    expect(queryAggregatesFn).to.not.have.been.called;
  });
  it("should answer a projection: no context, or a node's key of a network the group lists", async () => {
    for (const ctx of [
      undefined,
      {
        key: { root: "some-key" },
        principal: caller,
        network: "some.listed-network",
      },
    ]) {
      const result = await main({
        root,
        context: ctx,
        aggregateFn: aggregates(null),
        queryAggregatesFn: fake.returns([
          stored("some-member", [role("GroupMember")]),
        ]),
      });
      expect(result).to.deep.equal({ response: [member("some-member")] });
    }
  });
});
