import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

describe("Fact unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return successfully", async () => {
    const network = "some-network";
    const root = "some-root";
    const role = {
      id: "some-id",
      subject: {
        network,
      },
    };
    const roles = [
      role,
      {
        id: "some-other-id",
        subject: {
          network: "some-other-network",
        },
      },
    ];

    const aggregateFake = fake.returns({
      state: {
        roles,
      },
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({
      context,
      query: {},
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({ response: [role] });
  });
  it("should return successfully with correct includes", async () => {
    const network = "some-network";
    const root = "some-root";
    const role = {
      id: "some-id",
      subject: {
        network,
      },
    };
    const roles = [
      role,
      {
        id: "some-other-id",
        subject: {
          network: "some-other-network",
        },
      },
    ];

    const aggregateFake = fake.returns({
      state: {
        roles,
      },
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({
      context,
      query: {
        includes: [
          {
            ...role,
          },
        ],
      },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({ response: [role] });
  });
  it("should return successfully with bad includes", async () => {
    const network = "some-network";
    const root = "some-root";
    const role = {
      id: "some-id",
      subject: {
        network,
      },
    };
    const roles = [
      role,
      {
        id: "some-other-id",
        subject: {
          network: "some-other-network",
        },
      },
    ];

    const aggregateFake = fake.returns({
      state: {
        roles,
      },
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({
      context,
      query: {
        includes: [
          {
            subject: {
              root: "some-bogus",
            },
          },
        ],
      },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({ response: [] });
  });
  it("should return successfully if state.roles is not set", async () => {
    const network = "some-network";
    const root = "some-root";

    const aggregateFake = fake.returns({
      state: {},
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({ context, aggregateFn: aggregateFake });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({ response: [] });
  });
  it("should return successfully with wildcard includes", async () => {
    const network = "some-network";
    const root = "some-root";
    const role = {
      id: "some-id",
      subject: {
        network,
      },
    };
    const roles = [
      role,
      {
        id: "some-other-id",
        subject: {
          root: "*",
          network,
        },
      },
    ];

    const aggregateFake = fake.returns({
      state: {
        roles,
      },
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({
      context,
      query: {
        includes: [
          {
            subject: {
              root: "some-bogus",
            },
          },
        ],
      },
      aggregateFn: aggregateFake,
    });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({
      response: [
        {
          id: "some-other-id",
          subject: {
            root: "*",
            network,
          },
        },
      ],
    });
  });
  it("should return successfully if state.roles is not set", async () => {
    const network = "some-network";
    const root = "some-root";

    const aggregateFake = fake.returns({
      state: {},
    });
    const context = {
      network,
      principal: {
        root,
      },
    };

    const result = await main({ context, aggregateFn: aggregateFake });

    expect(aggregateFake).to.have.been.calledWith(root);
    expect(result).to.deep.equal({ response: [] });
  });
  describe("a group of this network asked for by another", () => {
    const here = "core.network";
    const there = "other.network";
    const group = { root: "some-group-root", service: "core", network: here };
    const inGroup = (id, subject = group) => ({
      id,
      subject: { ...subject, domain: "group" },
    });
    const held = [
      inGroup("GroupMember"),
      inGroup("GroupAdmin"),
      inGroup("GroupAdmin", { ...group, root: "some-other-group-root" }),
      { id: "AccountAdmin", subject: { ...group, domain: "account" } },
      { id: "Local", subject: { root: "x", network: there } },
    ];
    const ask = (networks, subject = group) => {
      process.env.NETWORK = here;
      return main({
        context: {
          network: there,
          principal: { root: "some-root" },
          ...(subject && { group: subject }),
        },
        query: {},
        aggregateFn: fake(async (_root, { domain } = {}) =>
          domain == "group"
            ? networks && { state: { networks } }
            : { state: { roles: held } }
        ),
      });
    };
    it("should tell a listed network the caller's roles in that group only", async () => {
      expect((await ask([here, there])).response).to.deep.equal([
        inGroup("GroupMember"),
        inGroup("GroupAdmin"),
        held[4],
      ]);
    });
    it("should tell a network the group doesn't list nothing of it", async () => {
      for (const networks of [[here], [], undefined])
        expect((await ask(networks)).response).to.deep.equal([held[4]]);
    });
    it("should answer for no group when the token names none", async () => {
      expect((await ask([here, there], null)).response).to.deep.equal([held[4]]);
    });
    it("should not answer for a subject on another network", async () => {
      expect(
        (await ask([here, there], { ...group, network: "third.network" }))
          .response
      ).to.deep.equal([held[4]]);
    });
  });
});
