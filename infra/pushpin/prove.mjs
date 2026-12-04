// Proves the pinned Pushpin image does what the updates service relies on:
// it holds a stream when the origin answers as the `channel` fact does, and
// writes what is posted to its publish port, as `updates/push` posts it, to
// that stream. It also reaches an origin over TLS, as it must to reach the
// gateway. Needs Docker and the internet. Run: node infra/pushpin/prove.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const image = readFileSync(new URL("startup.sh", import.meta.url), "utf8").match(
  /^PUSHPIN=(\S+)/m,
)[1];
const name = "pushpin-prove";
const docker = (...args) => execFileSync("docker", args, { stdio: "pipe" });

// Stands in for the updates fact gateway.
const origin = createServer((_, res) =>
  res
    .writeHead(200, {
      "Content-Type": "text/event-stream",
      "Grip-Hold": "stream",
      "Grip-Channel": "some-channel",
      "Grip-Keep-Alive": ":\\n\\n; format=cstring; timeout=20",
    })
    .end(":\n\n"),
).listen(0);
// The first route is the stand-in. The second is any origin behind TLS.
const routes = join(mkdtempSync(join(tmpdir(), "pushpin-")), "routes");
writeFileSync(
  routes,
  `*,path_beg=/tls www.google.com:443,ssl,host=www.google.com\n` +
    `* host.docker.internal:${origin.address().port}\n`,
);

try {
  docker(
    ...["run", "-d", "--name", name, "-p", "127.0.0.1::7999", "-p", "127.0.0.1::5561"],
    ...["--add-host=host.docker.internal:host-gateway"],
    ...["-v", `${routes}:/etc/pushpin/routes:ro`, image],
  );
  const port = (inner) =>
    String(docker("port", name, inner)).trim().split(":").pop();

  // A client subscribes. Pushpin takes a moment to start.
  let stream;
  for (let tries = 0; !stream?.ok; tries++) {
    assert(tries < 30, "Pushpin never held a stream");
    await new Promise((resolve) => setTimeout(resolve, 500));
    // The limit covers the wait for the item below as well.
    stream = await fetch(`http://127.0.0.1:${port("7999")}/channel`, {
      signal: AbortSignal.timeout(20000),
    }).catch(() => undefined);
  }
  const reader = stream.body.getReader();

  const published = await fetch(`http://127.0.0.1:${port("5561")}/publish/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      items: [
        {
          channel: "some-channel",
          formats: { "http-stream": { content: 'data: {"id":"some-id"}\n\n' } },
        },
      ],
    }),
  });
  assert.equal(published.status, 200);

  let received = "";
  while (!received.includes('data: {"id":"some-id"}'))
    received += new TextDecoder().decode((await reader.read()).value);
  console.log("ok: a held stream received the published item");

  // Pushpin answers 502 itself when it can't verify the origin's certificate.
  const tls = await fetch(`http://127.0.0.1:${port("7999")}/tls`);
  assert.notEqual(tls.status, 502, "Pushpin could not reach an origin over TLS");
  console.log("ok: an origin behind TLS was reached");
} finally {
  try {
    docker("rm", "-f", name);
  } catch {
    // Never started.
  }
  origin.close();
  setTimeout(() => process.exit(), 100).unref();
}
