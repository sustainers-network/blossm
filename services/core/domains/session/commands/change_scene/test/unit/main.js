import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

let clock;

const project = "some-project";
const service = "some-service";
const network = "some.network";
process.env.GCP_PROJECT = project;
process.env.SERVICE = service;
process.env.NETWORK = network;

const token = "some-token";
const payload = { scene: "some-new-scene-root" };
const session = { root: "some-session-root" };
const principal = {
  root: "some-principal-root",
  service: "some-principal-service",
  network: "some.principal-network",
};
const account = {
  root: "some-account-root",
  service: "some-account-service",
  network: "some.account-network",
};
const oldDomain = "some-old-domain";
const context = {
  account,
  session,
  principal,
  domain: oldDomain,
  [oldDomain]: "some-old-domain",
  // The group of the scene being left.
  group: { root: "some-old-group-root", service, network },
};
const subject = {
  root: "some-subject-root",
  domain: "some-subject-domain",
  service: "some-subject-service",
  network: "some.subject-network",
};
const group = { root: "some-group-root", service, network };
const role = (id, root = group.root, domain = "group") => ({
  id,
  subject: { root, domain, service, network },
});
const now = new Date("2026-12-23T00:00:00.000Z");
const nowSec = Math.floor(now.getTime() / 1000);
const claims = {
  iss: `https://f.${network}`,
  aud: [network],
  sub: "some-sub",
  exp: nowSec + 600,
};

// The session, the scene and the caller's principal.
const stores = ({
  roles = [role("GroupMember")],
  scene = {},
  sessionState = { principal, account },
} = {}) =>
  fake(async (root, { domain } = {}) =>
    domain == "scene"
      ? { state: { subject, group, ...scene } }
      : domain == "principal"
        ? roles && { state: { roles } }
        : { state: sessionState, lastEventNumber: 4 },
  );
const signing = () => {
  const signFake = fake();
  const signerFake = fake.resolves({ keyId: "access-2", signFn: signFake });
  replace(deps, "signer", signerFake);
  const createJwtFake = fake.returns(token);
  replace(deps, "createJwt", createJwtFake);
  return { signFake, signerFake, createJwtFake };
};
const refused = async (options, ctx = context) => {
  const { createJwtFake } = signing();
  try {
    await main({
      payload,
      context: { ...ctx },
      claims,
      aggregateFn: stores(options),
    });
  } catch (e) {
    expect(createJwtFake).to.not.have.been.called;
    return e;
  } finally {
    restore();
  }
};

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should issue a short-lived Bearer token for the scene, its subject and its group", async () => {
    const { signFake, signerFake, createJwtFake } = signing();
    const aggregateFn = stores();

    const result = await main({
      payload,
      context: { ...context },
      claims,
      aggregateFn,
    });

    const expectedContext = {
      account: context.account,
      session,
      principal,
      scene: { root: payload.scene, service, network },
      group,
      domain: subject.domain,
      [subject.domain]: {
        root: subject.root,
        service: subject.service,
        network: subject.network,
      },
    };

    expect(result).to.deep.equal({
      events: [
        {
          action: "change-scene",
          correctNumber: 5,
          payload: { scene: { root: payload.scene, service, network } },
          root: session.root,
        },
      ],
      response: {
        context: expectedContext,
        accessToken: token,
        expiresIn: 600,
        tokenType: "Bearer",
      },
    });
    expect(result).to.not.have.property("tokens");
    expect(aggregateFn).to.have.been.calledWith(session.root);
    expect(aggregateFn).to.have.been.calledWith(payload.scene, {
      domain: "scene",
    });
    expect(aggregateFn).to.have.been.calledWith(principal.root, {
      domain: "principal",
      notFoundThrows: false,
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `https://f.${network}`,
        subject: claims.sub,
        audience: claims.aud,
        expiresAt: claims.exp,
      },
      payload: {
        context: expectedContext,
      },
      keyId: "access-2",
      signFn: match(
        (fn) =>
          fn == signFake &&
          signerFake.calledWith({
            ring: "jwt",
            key: "access",
            location: "global",
            project,
          }),
      ),
    });
  });
  it("should refuse a principal with no role in the scene's group", async () => {
    for (const roles of [
      null,
      [],
      [role("GroupAdmin", "some-other-group-root")],
      [role("GroupAdmin", context.group.root)],
      [role("AccountAdmin", group.root, "account")],
    ])
      expect((await refused({ roles })).statusCode).to.equal(403);
  });
  it("should refuse a deleted scene and a terminated session", async () => {
    expect(
      (await refused({ scene: { deleted: "some-date" } })).message,
    ).to.equal("This scene has been deleted.");
    expect(
      (await refused({ sessionState: { terminated: "some-date" } })).message,
    ).to.equal("This session is terminated.");
  });
  it("should refuse a context whose principal or account does not match the stored session", async () => {
    for (const sessionState of [
      {},
      { principal: { ...principal, root: "some-other-principal" }, account },
      { principal, account: { ...account, root: "some-other-account" } },
      { principal },
    ]) {
      const error = await refused({ sessionState });
      expect(error.statusCode).to.equal(403);
      expect(error.message).to.equal("This context isn't the session's.");
    }
  });
  it("should fix expiresAt before signing however long signing takes", async () => {
    const slowly = (value) => async () => {
      clock.tick(10000);
      return value;
    };
    replace(
      deps,
      "signer",
      slowly({
        keyId: "access-2",
        signFn: slowly(Buffer.from("some-signature").toString("base64")),
      }),
    );
    const createJwtFake = fake.resolves(token);
    replace(deps, "createJwt", createJwtFake);
    const exp = nowSec + 5;

    await main({
      payload,
      context: { ...context },
      claims: { ...claims, exp },
      aggregateFn: stores(),
    });

    expect(createJwtFake.firstCall.args[0].options.expiresAt).to.equal(exp);
  });
  it("should throw what signing throws", async () => {
    replace(deps, "signer", fake.resolves({}));
    replace(deps, "createJwt", fake.rejects("some-error"));
    try {
      await main({
        payload,
        context: { ...context },
        claims,
        aggregateFn: stores(),
      });
      expect.fail("should have thrown");
    } catch (e) {
      expect(e.message).to.equal("some-error");
    }
  });
  it("should refuse a scene whose subject's name the token already uses", async () => {
    const held = { root: "some-held-root" };
    for (const domain of [
      "principal",
      "session",
      "account",
      "held",
      "network",
      "scene",
      "group",
      "domain",
      "key",
      "connection",
    ]) {
      const e = await refused(
        {
          scene: { subject: { domain, root: "some-chosen-root" } },
          sessionState: { principal },
        },
        { session, principal, held, network },
      );
      expect(e.statusCode, domain).to.equal(400);
    }
  });
  it("should let a session move from one scene to another of the same kind without mutating context", async () => {
    const { createJwtFake } = signing();
    const inputContext = {
      session,
      principal,
      domain: subject.domain,
      [subject.domain]: { root: "some-old-root" },
    };
    await main({
      payload,
      context: inputContext,
      claims,
      aggregateFn: stores({ sessionState: { principal } }),
    });
    expect(
      createJwtFake.firstCall.args[0].payload.context[subject.domain].root,
    ).to.equal(subject.root);
    expect(inputContext[subject.domain]).to.deep.equal({
      root: "some-old-root",
    });
  });
});
