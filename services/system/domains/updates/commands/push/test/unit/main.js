import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, replace } from "sinon";

import deps from "../../deps.js";
import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const publishUrl = "http://some-pushpin/publish/";
process.env.PUSHPIN_PUBLISH_URL = publishUrl;

const view = { a: 1 };
const channel = "some-channel";
const type = "some-type";
const id = "some-id";
const trace = "some-trace";
const network = "some.node-network";
const context = {
  network,
  node: "some-node",
  connection: "some-connection",
  key: "some-key",
};
const name = "some-name";
const payload = { view, name, type, id, trace };
const ownNetwork = "some.own-network";
process.env.NETWORK = ownNetwork;
// Stands in for the published package, which builds the same string.
const channelNameFake = () => {
  const channelName = fake.returns(channel);
  replace(deps, "channelName", channelName);
  return channelName;
};
const postFake = (statusCode = 200) => {
  const post = fake.resolves({ statusCode });
  replace(deps, "post", post);
  return post;
};
// What Pushpin is asked to write to every stream held on the channel.
const published = (data) => ({
  body: {
    items: [
      {
        channel,
        formats: {
          "http-stream": { content: `data: ${JSON.stringify(data)}\n\n` },
        },
      },
    ],
  },
  timeout: 5000,
});

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should publish to the caller's network", async () => {
    const post = postFake();
    const channelName = channelNameFake();
    const result = await main({ payload, context });
    // The channel is in the caller's network, whatever the payload says.
    expect(channelName).to.have.been.calledWithMatch({ name, network });
    expect(post).to.have.been.calledOnceWith(
      publishUrl,
      published({ view, id, trace, type })
    );
    expect(result).to.deep.equal();
  });
  it("should publish with no context and no view", async () => {
    const post = postFake();
    const channelName = channelNameFake();
    await main({ payload: { name, type, id, trace } });
    // An internal request belongs to this network.
    expect(channelName).to.have.been.calledWithMatch({
      name,
      network: ownNetwork,
    });
    expect(post).to.have.been.calledOnceWith(
      publishUrl,
      published({ id, trace, type })
    );
  });
  it("should fail when Pushpin refuses the publish", async () => {
    postFake(500);
    channelNameFake();
    try {
      await main({ payload, context });
      expect.fail("should have thrown");
    } catch (e) {
      expect(e.message).to.include("500");
    }
  });
  it("should build the channel from every part and the caller's network", async () => {
    postFake();
    const channelName = channelNameFake();
    const viewContext = {
      root: "some-context-root",
      domain: "some-domain",
      service: "some-service",
      network: "some.context-network",
    };
    const principal = {
      root: "some-principal-root",
      service: "some-service",
      network: "some.principal-network",
    };
    await main({
      payload: { ...payload, context: viewContext, principal, key: "some-key", network: "some.other-network", channel: "some-other-channel" },
      context,
    });
    expect(channelName).to.have.been.calledOnceWithExactly({
      name,
      network,
      context: viewContext,
      key: "some-key",
      principal,
    });
  });
  it("should answer 400 when the name's owner refuses the parts", async () => {
    replace(
      deps,
      "channelName",
      fake.throws(new TypeError("A channel can't be named with this network."))
    );
    const post = postFake();
    try {
      await main({ payload, context: { ...context, network: "some..network" } });
      expect.fail("should have thrown");
    } catch (e) {
      expect(e.statusCode).to.equal(400);
    }
    expect(post).to.not.have.been.called;
  });
});
