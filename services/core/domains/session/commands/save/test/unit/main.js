import assert from "node:assert/strict";
import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, fake, stub, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();

const email = "some-email";
const emailEncrypted = "some-encrypted-email";
const hmacEmail = "some-hmac-email";
const hmacSecret = "some-hmac-secret";
const payload = { email };
const challenge = "some-challenge";
const _tokens = "some-tokens";
const contextPrincipalRoot = "some-context-principal-root";
const contextPrincipalService = "some-context-principal-service";
const contextPrincipalNetwork = "some-context-principal-network";
const context = {
  principal: {
    root: contextPrincipalRoot,
    service: contextPrincipalService,
    network: contextPrincipalNetwork,
  },
};
const statusCode = "status-code";
const service = "some-service";
const domain = "some-domain";
const network = "some-network";
const region = "some-region";
const project = "some-project";

const principalRoot = "some-principal-root";
const principalService = "some-principal-service";
const principalNetwork = "some-principal-network";
const accountRoot = "some-root";
// The root worked out from `some-hmac-email`: SHA-256 of `account.identity`,
// `email` and the HMAC, shaped as a uuid.
const emailRoot = "17773176-b16d-4dfa-b70d-52fa1fdee530";

const principalGroupRoot = "some-principal-group-root";

const principalGroupAggregate = {
  root: principalGroupRoot,
  service,
  network,
};

const sessionPrincipalGroupRoot = "some-session-principal-group-root";

const sessionPrincipalGroupAggregate = {
  root: sessionPrincipalGroupRoot,
  service,
  network,
};

// An account registered with an email: it names itself.
const account = {
  root: accountRoot,
  state: {
    account: { root: accountRoot, service, network },
    principal: {
      root: principalRoot,
      service: principalService,
      network: principalNetwork,
    },
  },
};

const principalAggregate = {
  root: principalRoot,
  lastEventNumber: 4,
  service: principalService,
  network: principalNetwork,
  state: {
    roles: [
      {
        id: "some-role-id",
        subject: { root: principalGroupRoot, domain: "group", service, network },
      },
      {
        id: "some-silly-role-id",
        subject: { root: "some-silly-root", domain: "non-group", service, network },
      },
    ]
  }
};

const roleId = "some-group-role-id";

const sessionPrincipalAggregate = {
  root: contextPrincipalRoot,
  lastEventNumber: 4,
  service: contextPrincipalService,
  network: contextPrincipalNetwork,
  state: {
    roles: [
      {
        id: roleId,
        subject: {
          root: sessionPrincipalGroupRoot,
          domain: "group",
          service,
          network,
        },
      },
      {
        id: "some-other-role-id",
        subject: {
          root: "some-other-role-root",
          domain,
          service,
          network,
        },
      },
      {
        id: "some-silly-role-id",
        subject: { root: "some-silly-root", domain: "non-group", service, network },
      },
      {
        id: "some-other-silly-role-id",
        subject: { root: "some-other-silly-root", domain: "non-group", service, network },
      },
    ]
  }
};

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_REGION = region;
process.env.GCP_PROJECT = project;

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should return successfully if account is found", async () => {

    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    const queryAggregatesFnFake = stub()
      .onCall(0)
      .returns([account])
      .onCall(1)
      .returns([sessionPrincipalGroupAggregate]);

    const aggregateFake = stub()
      .onFirstCall()
      .returns(sessionPrincipalAggregate)
      .onSecondCall()
      .returns(principalAggregate);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });


    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(result).to.deep.equal({
      response: {
        receipt: {
          challenge,
        },
      },
      statusCode,
      tokens: _tokens,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(queryAggregatesFnFake.getCall(0)).to.have.been.calledWith({
      domain: "account",
      queryPairs: [{
        key: "emailHmac",
        value: hmacEmail,
      }],
    });
    // Who is in a group is read from the principals alone.
    expect(queryAggregatesFnFake).to.have.been.calledOnce;
    expect(aggregateFake.getCall(0)).to.have.been.calledWith(
      contextPrincipalRoot,
      {
        domain: "principal",
        service: contextPrincipalService,
        network: contextPrincipalNetwork,
      }
    );
    expect(aggregateFake.getCall(1)).to.have.been.calledWith(principalRoot, {
      domain: "principal",
    });
    expect(aggregateFake).to.have.been.calledTwice;
    // Nothing is done to the groups before the challenge is answered.
    expect(commandFnFake).to.have.been.calledOnce;
    expect(commandFnFake.getCall(0)).to.have.been.calledWith({
      name: "issue",
      domain: "challenge",
      payload: { email },
      options: {
        // The account whose second proof the answered code is to ask for.
        account: { root: accountRoot, service, network },
        upgrade: {
          account: {
            root: accountRoot,
            service,
            network,
          },
          // The session's own principal gives way to the account's.
          principal: account.state.principal,
        },
        events: [
          // Every role, group roles among them: holding one is being in the group.
          {
            action: "add-roles",
            domain: "principal",
            service,
            root: principalRoot,
            payload: { roles: sessionPrincipalAggregate.state.roles },
          },
          {
            action: "remove-roles",
            domain: "principal",
            service,
            root: contextPrincipalRoot,
            // Numbered from the principal as it was when saved.
            correctNumber: 5,
            payload: { roles: sessionPrincipalAggregate.state.roles },
          },
        ],
      },
    });
  });
  it("should return successfully if account is found with no principal in the context", async () => {

    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    const queryAggregatesFnFake = fake.returns([account]);

    const aggregateFake = stub()
      .onFirstCall()
      .returns({
        state: principalAggregate,
      })
      .onSecondCall()
      .returns({
        state: sessionPrincipalAggregate,
      });

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });


    const context = {};
    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(result).to.deep.equal({
      response: {
        receipt: {
          challenge,
        },
      },
      tokens: _tokens,
      statusCode,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(queryAggregatesFnFake.getCall(0)).to.have.been.calledWith({
      domain: "account",
      queryPairs: [{
        key: "emailHmac",
        value: hmacEmail,
      }],
    });
    expect(queryAggregatesFnFake).to.have.been.calledOnce;
    expect(aggregateFake).to.have.been.calledWith(principalRoot, {
      domain: "principal",
    });
    expect(aggregateFake).to.have.been.calledOnce;
    expect(commandFnFake).to.have.been.calledWith({
      name: "issue",
      domain: "challenge",
      payload: { email },
      options: {
        // The account whose second proof the answered code is to ask for.
        account: { root: accountRoot, service, network },
        upgrade: {
          account: {
            root: accountRoot,
            service,
            network,
          },
          principal: {
            root: principalRoot,
            service: principalService,
            network: principalNetwork,
          },
        },
        events: [],
      },
    });
  });
  it("signs in to an account stored before accounts named themselves, taking what holds the address as the account", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));
    // No `account` in its state, and a root not worked out from the address.
    const { account: _, ...state } = account.state;
    const old = { root: "some-old-account-root", state };
    const aggregateFake = fake.returns({ state: principalAggregate });
    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });

    const result = await main({
      payload,
      context: {},
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: fake.returns([old]),
    });

    expect(result.statusCode).to.equal(statusCode);
    // Only the account's principal is read: the account is what was found.
    expect(aggregateFake).to.have.been.calledOnceWith(principalRoot, {
      domain: "principal",
    });
    const { options } = commandFnFake.firstCall.args[0];
    expect(options.events).to.deep.equal([]);
    expect(options.upgrade.account.root).to.equal("some-old-account-root");
    expect(options.upgrade.principal.root).to.equal(principalRoot);
  });
  it("should return successfully if account is found and there are no new roles to add", async () => {
    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    const queryAggregatesFnFake = stub()
      .onFirstCall()
      .returns([account])
      .onSecondCall()
      .returns([principalGroupAggregate]);

    const aggregateFake = stub()
      .onFirstCall()
      .returns(principalAggregate)
      .onSecondCall()
      .returns(principalAggregate);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });


    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(result).to.deep.equal({
      response: {
        receipt: {
          challenge,
        },
      },
      tokens: _tokens,
      statusCode,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(queryAggregatesFnFake.getCall(0)).to.have.been.calledWith({
      domain: "account",
      queryPairs: [{
        key: "emailHmac",
        value: hmacEmail,
      }],
    });
    expect(queryAggregatesFnFake).to.have.been.calledOnce;
    expect(aggregateFake.getCall(0)).to.have.been.calledWith(contextPrincipalRoot, {
      domain: "principal",
      service: contextPrincipalService,
      network: contextPrincipalNetwork,
    });
    expect(aggregateFake.getCall(1)).to.have.been.calledWith(principalRoot, {
      domain: "principal",
    });
    expect(aggregateFake).to.have.been.calledTwice;
    expect(commandFnFake).to.have.been.calledWith({
      name: "issue",
      domain: "challenge",
      payload: { email },

      options: {
        // The account whose second proof the answered code is to ask for.
        account: { root: accountRoot, service, network },
        upgrade: {
          account: {
            root: accountRoot,
            service,
            network,
          },
          // The session's own principal gives way to the account's.
          principal: account.state.principal,
        },
        events: [
          {
            action: "remove-roles",
            domain: "principal",
            service,
            root: principalRoot,
            correctNumber: 5,
            payload: { roles: principalAggregate.state.roles },
          },
        ],
      },
    });
  });
  it("should add a session role that shares an id with an account role but has a different subject", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));

    const sameIdRole = {
      id: "some-silly-role-id",
      subject: { root: "some-different-root", domain: "non-group", service, network },
    };

    const queryAggregatesFnFake = stub()
      .onFirstCall()
      .returns([account])
      .returns([principalGroupAggregate]);

    const aggregateFake = stub()
      .onFirstCall()
      .returns({
        ...sessionPrincipalAggregate,
        state: {
          roles: [sameIdRole],
        },
      })
      .onSecondCall()
      .returns(principalAggregate);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });

    await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(commandFnFake.lastCall.args[0].options.events[0]).to.deep.equal({
      action: "add-roles",
      domain: "principal",
      service,
      root: principalRoot,
      payload: { roles: [sameIdRole] },
    });
    // The session principal gives the role up, numbered, also when it is in
    // no group: that is what refuses the merge if the principal has changed
    // by the time the challenge is answered.
    expect(commandFnFake.lastCall.args[0].options.events[1]).to.deep.equal({
      action: "remove-roles",
      domain: "principal",
      service,
      root: contextPrincipalRoot,
      correctNumber: 5,
      payload: { roles: [sameIdRole] },
    });
  });
  it("should carry a group role over to the account's principal with principal events alone", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));

    const queryAggregatesFnFake = stub()
      .onFirstCall()
      .returns([account])
      .returns([principalGroupAggregate]);

    const aggregateFake = stub()
      .onFirstCall()
      .returns({
        ...sessionPrincipalAggregate,
        state: {
          roles: [
            { id: "some-new-group-role-id", subject: { root: principalGroupRoot, domain: "group", service, network } },
          ],
        },
      })
      .onSecondCall()
      .returns(principalAggregate);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });

    await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    const { events } = commandFnFake.lastCall.args[0].options;
    expect(events.map((e) => `${e.domain}:${e.action}:${e.root}`)).to.deep.equal([
      `principal:add-roles:${principalRoot}`,
      `principal:remove-roles:${contextPrincipalRoot}`,
    ]);
    expect(events[0].payload.roles.map((role) => role.id)).to.deep.equal([
      "some-new-group-role-id",
    ]);
  });
  it("should put the account's principal in the session principal's place on the admin list of a group it runs", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));

    const subject = { root: principalGroupRoot, domain: "group", service, network };
    const aggregateFake = stub()
      .onFirstCall()
      .returns({
        ...sessionPrincipalAggregate,
        state: {
          roles: [
            { id: "GroupMember", subject },
            { id: "GroupAdmin", subject },
          ],
        },
      })
      .onSecondCall()
      .returns(principalAggregate);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });

    await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFake,
      queryAggregatesFn: stub().returns([account]),
    });

    expect(commandFnFake.lastCall.args[0].options.events.slice(2)).to.deep.equal(
      [
        {
          domain: "group",
          service,
          network,
          action: "replace-admins",
          root: principalGroupRoot,
          payload: { admins: [contextPrincipalRoot, principalRoot] },
        },
      ]
    );
  });
  it("should return successfully if account not found with no principal in the context", async () => {
    const queryAggregatesFnFake = fake.returns([]);

    const accountRoot = emailRoot;
    const principalRoot = "some-new-principal-root";

    // Only the new principal's root is made up: the account's is worked out.
    const generateRootFake = fake.returns(principalRoot);

    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    const encryptFake = fake.returns(emailEncrypted);
    replace(deps, "encrypt", encryptFake);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });


    const context = {};
    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      queryAggregatesFn: queryAggregatesFnFake,
      generateRootFn: generateRootFake,
    });

    expect(result).to.deep.equal({
      response: {
        receipt: {
          challenge,
        },
      },
      tokens: _tokens,
      statusCode,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(queryAggregatesFnFake).to.have.been.calledWith({
      domain: "account",
      queryPairs: [{
        key: "emailHmac",
        value: hmacEmail,
      }],
    });
    expect(encryptFake).to.have.been.calledWith({
      message: email,
      key: "address",
      ring: "email",
      location: "global",
      project: project,
      format: "base64"
    });
    expect(commandFnFake).to.have.been.calledWith({
      name: "issue",
      domain: "challenge",
      payload: { email },
      options: {
        upgrade: {
          account: {
            root: accountRoot,
            service,
            network,
          },
          principal: {
            root: principalRoot,
            service,
            network,
          },
        },
        events: [
          {
            action: "register",
            domain: "account",
            service,
            root: accountRoot,
            // Numbered, so a second sign-up for the address is refused.
            correctNumber: 0,
            payload: {
              emailHmac: hmacEmail,
              emailEncrypted,
              account: { root: accountRoot, service, network },
              principal: { root: principalRoot, service, network },
            },
          },
          {
            action: "add-roles",
            domain: "principal",
            service,
            root: principalRoot,
            payload: {
              roles: [
                {
                  id: `AccountAdmin`,
                  subject: {
                    root: accountRoot,
                    domain: "account",
                    service,
                    network,
                  },
                },
              ],
            },
          },
          {
            action: "set-subject",
            domain: "principal",
            service,
            root: principalRoot,
            payload: {
              subject: {
                root: accountRoot,
                domain: "account",
                service,
                network,
              }
            }
          },
        ],
      },
    });
    expect(generateRootFake).to.have.been.calledOnce;
  });
  it("should return successfully if account not found with principal in context", async () => {
    const queryAggregatesFnFake = fake.returns([]);

    const accountRoot = emailRoot;

    const generateRootFake = fake();

    const aggregateFnFake = stub()
      .onFirstCall()
      .returns(sessionPrincipalAggregate);

    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    const encryptFake = fake.returns(emailEncrypted);
    replace(deps, "encrypt", encryptFake);

    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });


    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFnFake,
      queryAggregatesFn: queryAggregatesFnFake,
      generateRootFn: generateRootFake,
    });

    expect(result).to.deep.equal({
      response: {
        receipt: {
          challenge,
        },
      },
      tokens: _tokens,
      statusCode,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(queryAggregatesFnFake).to.have.been.calledWith({
      domain: "account",
      queryPairs: [{
        key: "emailHmac",
        value: hmacEmail,
      }],
    });
    expect(aggregateFnFake).to.have.been.calledWith(contextPrincipalRoot, {
      domain: "principal",
      service: contextPrincipalService,
      network: contextPrincipalNetwork,
    });
    expect(secretFake).to.have.been.calledWith("email-hmac-key");
    expect(hmacCreateFake).to.have.been.calledWith({
      secret: hmacSecret,
      message: email
    });
    expect(encryptFake).to.have.been.calledWith({
      message: email,
      key: "address",
      ring: "email",
      location: "global",
      project: project,
      format: "base64"
    });
    expect(commandFnFake).to.have.been.calledWith({
      name: "issue",
      domain: "challenge",
      payload: { email },
      options: {
        upgrade: {
          account: {
            root: accountRoot,
            service,
            network,
          },
        },
        events: [
          {
            action: "register",
            domain: "account",
            service,
            root: accountRoot,
            correctNumber: 0,
            payload: {
              emailHmac: hmacEmail,
              emailEncrypted,
              account: { root: accountRoot, service, network },
              principal: {
                root: contextPrincipalRoot,
                service: contextPrincipalService,
                network: contextPrincipalNetwork,
              },
            },
          },
          {
            action: "add-roles",
            domain: "principal",
            service,
            root: contextPrincipalRoot,
            payload: {
              roles: [
                {
                  id: "AccountAdmin",
                  subject: {
                    root: accountRoot,
                    domain: "account",
                    service,
                    network,
                  },
                },
              ],
            },
          },
          {
            action: "set-subject",
            domain: "principal",
            service: contextPrincipalService,
            root: contextPrincipalRoot,
            payload: {
              subject: {
                root: accountRoot,
                domain: "account",
                service,
                network,
              }
            }
          }
        ],
      },
    });
  });
  it("answers a session that has an account alike for every address, with a challenge that carries nothing and gives the session the account it has, and looks no address up", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));
    const queryAggregatesFnFake = fake();
    // The session's principal is an account's.
    const aggregateFnFake = fake.returns({
      ...sessionPrincipalAggregate,
      state: {
        ...sessionPrincipalAggregate.state,
        subject: { root: accountRoot, domain: "account", service, network },
      },
    });

    const sent = [];
    for (const address of [email, "some-other-email"]) {
      const commandFnFake = fake.returns({
        body: { _tokens, receipt: { challenge } },
        statusCode,
      });
      const result = await main({
        payload: { email: address },
        context,
        commandFn: commandFnFake,
        aggregateFn: aggregateFnFake,
        queryAggregatesFn: queryAggregatesFnFake,
      });

      // What a new address is answered.
      expect(result).to.deep.equal({
        response: { receipt: { challenge } },
        statusCode,
        tokens: _tokens,
      });
      expect(commandFnFake).to.have.been.calledOnceWith({
        name: "issue",
        domain: "challenge",
        payload: { email: address },
        options: {
          // No roles are handed over, and no account is registered.
          events: [],
          upgrade: { account: { root: accountRoot, service, network } },
        },
      });
      sent.push(commandFnFake.firstCall.args[0].options);
    }

    assert.deepEqual(sent[0], sent[1]);
    expect(queryAggregatesFnFake).to.not.have.been.called;
  });
  it("signs in to the username account an email was added to, found by the email's claim", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));
    const usernameAccount = {
      root: "some-username-account-root",
      state: {
        username: "some-username",
        account: { root: "some-username-account-root", service, network },
        principal: account.state.principal,
        emailEncrypted,
        emailClaim: { root: emailRoot, service, network },
      },
    };
    // The claim holds the HMAC and the account, and no principal.
    const queryAggregatesFnFake = fake.returns([
      {
        root: emailRoot,
        state: { emailHmac: hmacEmail, account: usernameAccount.state.account },
      },
    ]);
    const aggregateFnFake = fake(async (root, { domain }) =>
      domain == "account"
        ? usernameAccount
        : root == contextPrincipalRoot
        ? sessionPrincipalAggregate
        : principalAggregate
    );
    const commandFnFake = fake.returns({
      body: { _tokens, receipt: { challenge } },
      statusCode,
    });

    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn: aggregateFnFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    // What any other address is answered.
    expect(result).to.deep.equal({
      response: { receipt: { challenge } },
      statusCode,
      tokens: _tokens,
    });
    expect(aggregateFnFake).to.have.been.calledWith(usernameAccount.root, {
      domain: "account",
    });
    const { upgrade, events } = commandFnFake.firstCall.args[0].options;
    assert.deepEqual(upgrade, {
      account: { root: usernameAccount.root, service, network },
      principal: account.state.principal,
    });
    // The merge a sign-in to an account registered with the email carries.
    assert.deepEqual(
      events.map(({ action, root }) => [action, root]),
      [
        ["add-roles", principalRoot],
        ["remove-roles", contextPrincipalRoot],
      ]
    );
  });
  it("names the account the code signs in to, and asks for the same whatever second proof the account has", async () => {
    replace(deps, "secret", fake.returns(hmacSecret));
    replace(deps, "hmacCreate", fake.returns(hmacEmail));
    const issued = async (twoFactor) => {
      const usernameAccount = {
        root: "some-username-account-root",
        state: {
          username: "some-username",
          account: { root: "some-username-account-root", service, network },
          principal: account.state.principal,
          emailEncrypted,
          emailClaim: { root: emailRoot, service, network },
          ...(twoFactor && { twoFactor }),
        },
      };
      const commandFn = fake.returns({
        body: { _tokens, receipt: { challenge } },
        statusCode,
      });
      const result = await main({
        payload,
        context,
        commandFn,
        aggregateFn: fake(async (root, { domain }) =>
          domain == "account"
            ? usernameAccount
            : root == contextPrincipalRoot
            ? sessionPrincipalAggregate
            : principalAggregate
        ),
        queryAggregatesFn: fake.returns([
          {
            root: emailRoot,
            state: { emailHmac: hmacEmail, account: usernameAccount.state.account },
          },
        ]),
      });
      return { result, options: commandFn.firstCall.args[0].options };
    };

    // Whether the account asks for a second proof is not read here: the
    // account is named, and `challenge.answer` reads it when the code is
    // accepted. So the same is asked for whatever the account has.
    const never = await issued();
    for (const twoFactor of [
      { method: "email", enabled: true },
      { method: "app", enabled: true },
      { enabled: false },
    ]) {
      const { options, result } = await issued(twoFactor);
      assert.deepEqual(options, never.options);
      expect(result).to.deep.equal(never.result);
    }
    assert.equal("required" in never.options, false);
    assert.deepEqual(never.options.account, {
      root: "some-username-account-root",
      service,
      network,
    });
    assert.equal(never.options.events.length, 2);
    assert.equal(never.options.upgrade.account.root, "some-username-account-root");
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";

    const queryAggregatesFnFake = fake.rejects(errorMessage);


    const secretFake = fake.returns(hmacSecret);
    replace(deps, "secret", secretFake);

    const hmacCreateFake = fake.returns(hmacEmail);
    replace(deps, "hmacCreate", hmacCreateFake);

    try {
      await main({
        payload,
        context: {},
        queryAggregatesFn: queryAggregatesFnFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
  describe("the two ways to save a session", () => {
    const username = "some-username";
    const refused = async (sent) => {
      const commandFn = fake();
      const queryAggregatesFn = fake();
      let error;
      try {
        await main({ payload: sent, context, commandFn, queryAggregatesFn });
      } catch (e) {
        error = e;
      }
      expect(commandFn).to.not.have.been.called;
      expect(queryAggregatesFn).to.not.have.been.called;
      return error;
    };
    for (const [name, sent] of Object.entries({
      "an email with a password": { email, password: "some-password" },
      "an email with a username": { email, username },
      "an email with both": { email, username, password: "some-password" },
      "an email with an empty username": { email, username: "" },
      "an email with an empty password": { email, password: "" },
      "an email with both empty": { email, username: "", password: "" },
      "an email with a username that is null": { email, username: null },
      "an email that is null": { email: null },
      "a username with a password that is null": { username, password: null },
      "a username alone": { username },
      "a password alone": { password: "some-password" },
      nothing: {},
    }))
      it(`refuses ${name} with 400, before anything is read or called`, async () => {
        const error = await refused(sent);
        expect(error.statusCode).to.equal(400);
        expect(error.info()).to.deep.equal({ reason: "sign-in-form" });
        expect(JSON.stringify(error)).to.not.include("some-password");
      });

    it("hands a username and password to the password command and passes its answer on", async () => {
      const signedIn = { some: "context" };
      const receipt = { account: { root: accountRoot } };
      const commandFn = fake.resolves({
        body: { _tokens, receipt, context: signedIn, _revoke: undefined },
        statusCode: 202,
      });
      const queryAggregatesFn = fake();

      const result = await main({
        payload: { username, password: "some-password" },
        // A session with no principal of its own: nothing is read.
        context: {},
        commandFn,
        queryAggregatesFn,
      });

      expect(commandFn).to.have.been.calledOnceWith({
        name: "password",
        domain: "challenge",
        payload: { username, password: "some-password" },
      });
      expect(result).to.deep.equal({
        response: { receipt, context: signedIn },
        statusCode: 202,
        tokens: _tokens,
      });
      // No email is looked for and no code is issued.
      expect(queryAggregatesFn).to.not.have.been.called;
    });

    describe("from a session with a principal of its own", () => {
      // The root `account.register` gives the account of `some-username`.
      const usernameRoot = "898cb85a-2ec5-4b46-9ed2-969b1d4a58c1";
      const registered = {
        ...account,
        root: usernameRoot,
        state: {
          ...account.state,
          account: { root: usernameRoot, service, network },
          outcome: "registered",
        },
      };
      const answer = { body: { _tokens, receipt: {}, context: {} }, statusCode: 202 };
      // What the password command is sent when the stores hold these.
      const sent = async (stores = {}) => {
        const { found, own } = {
          found: registered,
          own: sessionPrincipalAggregate,
          ...stores,
        };
        const aggregateFn = fake(async (root, { domain }) =>
          domain == "account"
            ? found
            : root == contextPrincipalRoot
            ? own
            : principalAggregate
        );
        const commandFn = fake.resolves(answer);
        await main({
          payload: { username, password: "some-password" },
          context,
          commandFn,
          aggregateFn,
        });
        return { command: commandFn.firstCall.args[0], aggregateFn };
      };

      it("passes on the merge an email sign-in to the same account would carry", async () => {
        const { command, aggregateFn } = await sent();

        // The email form, with the same account and principals.
        replace(deps, "secret", fake.returns(hmacSecret));
        replace(deps, "hmacCreate", fake.returns(hmacEmail));
        const byEmail = fake.returns({
          body: { _tokens, receipt: { challenge } },
          statusCode,
        });
        await main({
          payload,
          context,
          commandFn: byEmail,
          aggregateFn: stub()
            .onFirstCall()
            .returns(sessionPrincipalAggregate)
            .onSecondCall()
            .returns(principalAggregate),
          queryAggregatesFn: fake.returns([registered]),
        });
        const { events } = byEmail.firstCall.args[0].options;

        assert.equal(events.length, 2);
        assert.deepEqual(command, {
          name: "password",
          domain: "challenge",
          payload: { username, password: "some-password" },
          options: { events },
        });
        // The account is read on the root worked out from the username.
        assert.deepEqual(aggregateFn.firstCall.args, [
          usernameRoot,
          { domain: "account", notFoundThrows: false },
        ]);
      });

      for (const [name, stores] of Object.entries({
        "a username nobody has": { found: undefined },
        "an account whose setup has not finished": {
          found: { ...registered, state: account.state },
        },
        "the account whose principal the session already has": {
          found: {
            ...registered,
            state: { ...registered.state, principal: context.principal },
          },
        },
        "a session whose principal is already some account's": {
          own: {
            ...sessionPrincipalAggregate,
            state: { ...sessionPrincipalAggregate.state, subject: {} },
          },
        },
        "a session whose principal is not found": { own: undefined },
      }))
        it(`passes on no events for ${name}, and refuses nothing itself`, async () => {
          const { command } = await sent(stores);

          assert.deepEqual(command, {
            name: "password",
            domain: "challenge",
            payload: { username, password: "some-password" },
          });
        });
    });

    it("passes on a second proof the password command asks for, with its challenge and token and no context", async () => {
      const receipt = { challenge: { root: "some-factor-challenge-root" } };
      const required = { method: "email" };
      const tokens = [{ type: "challenge", value: "some-challenge-token" }];

      const result = await main({
        payload: { username, password: "some-password" },
        context: {},
        commandFn: fake.resolves({
          body: { _tokens: tokens, receipt, required },
          statusCode: 202,
        }),
      });

      expect(result).to.deep.equal({
        response: { receipt, required },
        statusCode: 202,
        tokens,
      });
    });

    it("passes the password command's refusal on as it is", async () => {
      const wrong = new Error("This username or password is wrong.");
      let error;
      try {
        await main({
          payload: { username, password: "some-wrong-password" },
          context: {},
          commandFn: fake.rejects(wrong),
        });
      } catch (e) {
        error = e;
      }
      expect(error).to.equal(wrong);
    });
  });
});
