const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// AWS SDK v3 is provided by the Lambda runtime; stub it so pure logic tests
// run locally with zero external dependencies.
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@aws-sdk/client-dynamodb") {
    return { DynamoDBClient: class {} };
  }
  if (request === "@aws-sdk/lib-dynamodb") {
    return {
      DynamoDBDocumentClient: { from: () => ({ send: async () => ({}) }) },
      PutCommand: class {},
      QueryCommand: class {},
      GetCommand: class {},
      DeleteCommand: class {},
      BatchGetCommand: class {},
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const { evaluateHome } = require("./homenet");

const HOME = {
  router: "home-router",
  ups: "home-ups",
  aps: "home-aps",
  alwaysOn: "mac-mini",
  computers: ["mac-mini", "laptop"],
};

const NOW = Date.parse("2026-11-30T17:00:00Z");
const ago = mins => new Date(NOW - mins * 6e4).toISOString();

function healthyBeats() {
  return {
    "mac-mini": { device_id: "mac-mini", last_seen_at: ago(2), disk_used_pct: 52, mem_used_pct: 40, load_1m: 1.5, cpu_count: 8, overloaded: false },
    laptop: { device_id: "laptop", last_seen_at: ago(4), disk_used_pct: 60, mem_used_pct: 50 },
    "home-ups": {
      device_id: "home-ups", last_seen_at: ago(3), status: "AC power · battery 100%", read_ok: true,
      health: JSON.stringify({ runtime_min: 48, load_w: 32, replace: false, test: "Done and passed" }),
      health_at: ago(3), last_good_status: "AC power · battery 100%", last_good_at: ago(3),
    },
    "home-router": { device_id: "home-router", last_seen_at: ago(3), last_line_at: ago(5), recent_errors: [] },
    "home-aps": {
      device_id: "home-aps", last_seen_at: ago(3), wifi_at: ago(3), nodes: ["Kitchen 8"],
      clients: { "AA:BB:CC:DD:EE:FF": "Kitchen|Main|-55|Phone|Apple|400|0" },
      wifi: JSON.stringify({ aps: [{ ap: "Kitchen", clients: 8, failing_1h: 0, loss: 0, radios: { "2.4": { busy: 15, obss: 5 } } }], problems: [] }),
      net: JSON.stringify({ at: ago(3), level: "ok", verdict: "Internet OK: websites answer in 90 ms", overloaded: false }),
    },
  };
}

test("backward compatibility with legacy DynamoDB rows lacking new fields", () => {
  const legacy = {
    "mac-mini": { device_id: "mac-mini", last_seen_at: ago(3), disk_used_pct: 55, mem_used_pct: 48 },
    "home-ups": { device_id: "home-ups", last_seen_at: ago(3), status: "AC power · battery 100%" },
    "home-router": { device_id: "home-router", last_seen_at: ago(3) },
    "home-aps": {
      device_id: "home-aps", last_seen_at: ago(3), nodes: ["Kitchen 5"],
      wifi: JSON.stringify({ aps: [{ ap: "Kitchen", clients: 5, failing_1h: 0 }] }),
    },
  };
  const res = evaluateHome({ home: HOME, beats: legacy, events: [], now: NOW });
  assert.equal(res.compute.level, "ok");
  assert.equal(res.compute.state, "ok");
  assert.equal(res.power.level, "ok");
  assert.equal(res.network.level, "ok");
  assert.equal(res.wifi.level, "ok");
});

test("collector overload classifies compute and Mac-dependent telemetry as overloaded", () => {
  const beats = healthyBeats();
  beats["mac-mini"].load_1m = 24;
  beats["mac-mini"].overloaded = true;
  beats["home-ups"].status = "UPS not detected";
  beats["home-ups"].overloaded = true;
  beats["home-aps"].net = JSON.stringify({
    at: ago(3), level: "amber", overloaded: true,
    verdict: "This Mac is overloaded (load 24 on 8 cores) -- the network readings are unreliable until it settles",
  });
  const res = evaluateHome({ home: HOME, beats, events: [], now: NOW });
  assert.equal(res.compute.state, "overloaded");
  assert.equal(res.power.state, "overloaded");
  assert.equal(res.network.state, "overloaded");
  // Last known good UPS data is preserved
  assert.equal(res.power.lastGoodStatus, "AC power · battery 100%");
  assert.equal(res.power.health.runtime_min, 48);
});

test("collector overload NEVER suppresses genuine independent device failures", () => {
  const beats = healthyBeats();
  beats["mac-mini"].load_1m = 28;
  beats["mac-mini"].overloaded = true;
  beats["mac-mini"].disk_used_pct = 93;
  beats["home-ups"].status = "on battery 82% since 16:50";
  beats["home-aps"].nodes = ["192.0.2.12 unreachable: timed out -- its devices don't answer either"];

  const events = [{ t: ago(5), source: "home-router", kind: "wan_down", level: "red", title: "Internet down (router WAN)" }];
  const res = evaluateHome({ home: HOME, beats, events, now: NOW });

  assert.equal(res.compute.state, "failure");
  assert.equal(res.power.level, "red");
  assert.equal(res.power.state, "failure");
  assert.equal(res.network.level, "red");
  assert.equal(res.network.state, "failure");
  assert.equal(res.wifi.level, "amber");
  assert.equal(res.wifi.state, "failure");
});

test("stale telemetry is classified as stale, not confirmed device failure", () => {
  const beats = healthyBeats();
  beats["mac-mini"].last_seen_at = ago(45);
  beats["home-ups"].last_seen_at = ago(45);
  beats["home-router"].last_seen_at = ago(45);
  beats["home-aps"].last_seen_at = ago(45);
  const res = evaluateHome({ home: HOME, beats, events: [], now: NOW });

  assert.equal(res.compute.state, "stale");
  assert.equal(res.power.state, "stale");
  assert.match(res.power.status, /stale/i);
  assert.equal(res.network.state, "stale");
  assert.match(res.network.status, /stale/i);
  assert.equal(res.wifi.state, "stale");
});

test("unknown device status is never reported as healthy or confirmed offline", () => {
  const beats = {
    "mac-mini": { device_id: "mac-mini" },
    "home-ups": { device_id: "home-ups", last_seen_at: ago(2), status: "" },
    "home-router": { device_id: "home-router" },
    "home-aps": { device_id: "home-aps", last_seen_at: ago(2), wifi: JSON.stringify({ aps: [] }) },
  };
  const res = evaluateHome({ home: HOME, beats, events: [], now: NOW });
  assert.equal(res.compute.state, "unknown");
  assert.notEqual(res.compute.level, "ok");
  assert.equal(res.power.state, "unknown");
  assert.notEqual(res.power.level, "ok");
  assert.equal(res.network.state, "unknown");
  assert.notEqual(res.network.level, "ok");
  assert.equal(res.wifi.state, "unknown");
  assert.notEqual(res.wifi.level, "ok");
});

test("recovery clears active WAN outage and diagnostic errors retain last known good timestamps", () => {
  const beats = healthyBeats();
  beats["mac-mini"].disk_measured_at = ago(20);
  beats["mac-mini"].mem_measured_at = ago(20);
  beats["mac-mini"].mem_error = "timeout";
  const events = [
    { t: ago(2), source: "home-router", kind: "wan_up", level: "ok", title: "Internet back after 3m" },
    { t: ago(5), source: "home-router", kind: "wan_down", level: "red", title: "Internet down (router WAN)" },
  ];
  const res = evaluateHome({ home: HOME, beats, events, now: NOW });
  assert.equal(res.network.level, "ok");
  assert.equal(res.network.state, "ok");
  const mac = res.compute.machines.find(m => m.id === "mac-mini");
  assert.equal(mac.mem, 40);
  assert.equal(mac.memError, "timeout");
  assert.equal(mac.memAt, ago(20));
});

test("compute machines carry current CPU % and keep last good CPU on a diagnostic error", () => {
  const beats = healthyBeats();
  beats["mac-mini"] = { ...beats["mac-mini"], cpu_used_pct: 72, cpu_measured_at: ago(3) };
  beats["laptop"] = { ...beats["laptop"], cpu_used_pct: 18, cpu_measured_at: ago(40), cpu_error: "timeout" };
  const { compute } = evaluateHome({ home: HOME, beats, now: NOW });
  const mini = compute.machines.find(m => m.id === "mac-mini");
  const laptop = compute.machines.find(m => m.id === "laptop");
  assert.equal(mini.cpu, 72);
  assert.equal(mini.cpuError, null);
  assert.equal(laptop.cpu, 18);
  assert.equal(laptop.cpuError, "timeout");
  assert.equal(compute.level, "ok");
});
