// In-memory loopback identity, like deliver-server/tests/support/hook_tls.rs.
// Use only Node's standard library; no certificate files or global trust.
const { generateKeyPairSync, sign, createHmac } = require("node:crypto");
const { createServer } = require("node:https");
const assert = require("node:assert/strict");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
function der(tag, ...parts) {
  const bytes = Buffer.concat(parts.map(part => Buffer.from(part)));
  const n = bytes.length;
  assert(n < 65536);
  const length = n < 128 ? [n] : n < 256 ? [129, n] : [130, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), bytes]);
}
const seq = (...parts) => der(48, ...parts);
const algorithm = seq(der(6, [43, 101, 112]));
const name = seq(der(49, seq(der(6, [85, 4, 3]), der(12, "localhost"))));
const san = seq(der(6, [85, 29, 17]), der(4, seq(der(135, [127, 0, 0, 1]))));
const tbs = seq(der(160, der(2, [2])), der(2, [1]), algorithm, name,
  seq(der(23, "200101000000Z"), der(23, "490101000000Z")), name,
  publicKey.export({ type: "spki", format: "der" }), der(163, seq(san)));
const cert = seq(tbs, algorithm, der(3, [0], sign(null, tbs, privateKey)));
const server = createServer({
  key: privateKey.export({ type: "pkcs8", format: "pem" }),
  cert: "-----BEGIN CERTIFICATE-----\n" + cert.toString("base64") + "\n-----END CERTIFICATE-----",
}, async (req, res) => {
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/hook");
  let body = "";
  for await (const chunk of req) body += chunk;
  const expected = createHmac("sha256", "fixture")
    .update(req.headers["x-deliver-timestamp"] + "." + body).digest("hex");
  assert.equal(req.headers["x-deliver-signature"], "sha256=" + expected);
  const event = JSON.parse(body);
  assert.equal(event.type, "task.delivered");
  assert.equal(event.grant.grant_key, "GRT-001");
  assert.equal(event.grant.mode, "AUTO");
  console.log("verified");
  res.setHeader("Connection", "close");
  res.end();
  server.close();
});
server.listen(Number(process.argv[1]), "127.0.0.1", () => console.log(JSON.stringify([...cert])));
