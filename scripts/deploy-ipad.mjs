#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync, globSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const help = `Usage: deploy-ipad.mjs [--device NAME_OR_UDID] [--ipa PATH] [--dry-run] [--sync-icons]

Run from a Tauri project root on macOS with Xcode and Node.js 24+.
Build with npm and install on the only paired physical iPad on Wi-Fi.

  --device       Select by exact name, UDID or CoreDevice ID (default IPAD_DEVICE)
  --ipa          Use an existing signed IPA instead of building
  --dry-run      Check the build, signing and device connection without installing
  --sync-icons   Use matching src-tauri/icons/ios PNGs during the build
  -h, --help     Show this help`;

function run(tool, args, options = {}) {
  const result = spawnSync(tool, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`${tool} failed (${result.signal ?? result.status})\n${detail}`);
  }
  return result.stdout;
}

const apple = "src-tauri/gen/apple";

// The generated asset catalog can outlive a change to the project's iOS icons.
function syncIcons(originals) {
  const source = "src-tauri/icons/ios";
  const catalog = join(apple, "Assets.xcassets/AppIcon.appiconset");
  if (!existsSync(source) || !existsSync(catalog)) return;
  for (const file of readdirSync(source)) {
    const target = join(catalog, file);
    if (!file.endsWith(".png") || !existsSync(target)) continue;
    const previous = readFileSync(target);
    const icon = readFileSync(join(source, file));
    if (previous.equals(icon)) continue;
    originals.set(target, previous);
    writeFileSync(target, icon);
  }
}

function build(useProjectIcons) {
  if (!existsSync(apple)) {
    throw new Error("Run from the project root. Initialize iOS first with npm run ios:init.");
  }
  const before = artifacts();
  const originals = new Map();
  try {
    if (useProjectIcons) syncIcons(originals);
    console.log("Building the signed iOS app with npm run build:ios …");
    run("npm", ["run", "build:ios", "--", "--ci"]);
  } finally {
    for (const [target, previous] of originals) writeFileSync(target, previous);
  }

  const fresh = [...artifacts()].filter(([file, stamp]) => before.get(file) !== stamp);
  if (fresh.length !== 1) {
    throw new Error(`Expected one new IPA under ${apple}/build, found ${fresh.length}. Select it with --ipa PATH.`);
  }
  return fresh[0][0];
}

function artifacts() {
  return new Map(globSync(`${apple}/build/**/*.ipa`).map(file => {
    const { ino, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
    return [file, `${ino}:${mtimeNs}:${ctimeNs}`];
  }));
}

function selectIPad(devices, selector) {
  const candidates = [];
  for (const device of devices) {
    // Support both the current and legacy Xcode JSON schemas.
    const hw = device.properties?.hardware ?? device.hardwareProperties;
    const link = device.properties?.connection ?? device.connectionProperties;
    const name = device.properties?.state?.name ?? device.deviceProperties?.name;
    if ((hw?.productFamily ?? hw?.deviceType) !== "iPad" || !hw.udid) continue;
    if ((hw.fidelity ?? hw.reality) !== "physical") continue;
    if (link?.transportType !== "localNetwork" || link.pairingState !== "paired") continue;
    // A reachable Wi-Fi device can have an idle ("disconnected") tunnel.
    if ((link.state ?? link.tunnelState) === "unavailable") continue;
    if (selector && ![name, hw.udid, device.identifier].some(
      value => value?.toLowerCase() === selector.toLowerCase(),
    )) continue;
    candidates.push({ name: name || "iPad", udid: hw.udid });
  }
  if (!candidates.length) {
    throw new Error(`No paired Wi-Fi iPad found${selector ? ` matching "${selector}"` : ""}. Unlock the iPad, check Wi-Fi and pairing in Xcode, then retry.`);
  }
  if (candidates.length > 1) {
    const choices = candidates.map(d => `  ${d.name}  --device ${d.udid}`);
    throw new Error(["Multiple iPads found. Choose one by UDID.", ...choices].join("\n"));
  }
  return candidates[0];
}

function unpack(ipa, dir, udid) {
  console.log(`Checking ${ipa}`);
  run("ditto", ["-x", "-k", resolve(ipa), dir]);
  const payload = join(dir, "Payload");
  const apps = readdirSync(payload, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith(".app"));
  if (apps.length !== 1) throw new Error("Expected one top-level .app in the IPA's Payload folder.");
  const app = join(payload, apps[0].name);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const info = join(app, "Info.plist");
  const read = key => run("plutil", ["-extract", key, "raw", "-o", "-", info]).trim();
  const bundleID = read("CFBundleIdentifier");
  const version = read("CFBundleVersion");
  const profile = run("security", ["cms", "-D", "-i", join(app, "embedded.mobileprovision")]);
  // Development profiles list UDIDs. Enterprise profiles can allow every device.
  function field(key, format) {
    const result = spawnSync("plutil", ["-extract", key, format, "-o", "-", "-"],
      { input: profile, encoding: "utf8" });
    if (result.error) throw result.error;
    return result.status === 0 ? result.stdout.trim() : undefined;
  }
  const devices = JSON.parse(field("ProvisionedDevices", "json") ?? "[]");
  if (!devices.includes(udid) && field("ProvisionsAllDevices", "raw") !== "true") {
    throw new Error("This IPA isn't provisioned for the selected iPad. Check the device and development signing team in Xcode.");
  }
  return { app, bundleID, version };
}

function deployWithIosDeploy(udid, { app, bundleID, version }, dryRun) {
  function events(args, seconds) {
    const output = run("ios-deploy", [
      "--id", udid, "--timeout", String(seconds), "--json", ...args,
    ], { timeout: (seconds + 5) * 1000 });
    // ios-deploy emits a stream of adjacent, pretty-printed JSON objects.
    return JSON.parse(run("jq", ["--slurp", "--compact-output", "."], { input: output }));
  }

  function installedVersion() {
    const list = events(["--list_bundle_id", "--key", "CFBundleVersion"], 20)
      .find(event => event.Event === "ListBundleId");
    if (!list?.Apps) throw new Error("ios-deploy could not read the iPad's installed apps.");
    return list.Apps[bundleID]?.CFBundleVersion;
  }

  installedVersion();
  if (dryRun) return;
  console.log(`Installing ${bundleID} (build ${version}) with ios-deploy …`);
  const complete = events(["--bundle", app], 120)
    .some(event => event.Event === "BundleInstall" && event.Status === "Complete");
  if (!complete || installedVersion() !== version) {
    throw new Error("ios-deploy could not verify the expected build on the iPad.");
  }
}

const connectionReset = /CoreDeviceError error 4000\b|Connection reset by peer/i;

async function probeConnection(installedApp, name) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      installedApp();
      return;
    } catch (error) {
      if (!connectionReset.test(error.message)) throw error;
      if (attempt === 2) return error;
      console.warn(`Xcode lost its Wi-Fi connection to ${name}. Reconnecting in two seconds …`);
      await delay(2000);
    }
  }
}

async function deploy(options, dir) {
  // Use a JSON file so Xcode's progress text cannot corrupt the result.
  function devicectl(args, timeout = 20) {
    const output = join(dir, "result.json");
    rmSync(output, { force: true });
    run("xcrun", ["devicectl", ...args, "--timeout", String(timeout), "--json-output", output]);
    return JSON.parse(readFileSync(output, "utf8")).result;
  }

  const ipa = options.ipa ?? build(options["sync-icons"]);
  const { name, udid } = selectIPad(
    devicectl(["list", "devices"]).devices,
    options.device ?? process.env.IPAD_DEVICE,
  );
  console.log(`Target: ${name} (${udid}) over Wi-Fi`);
  const bundle = unpack(ipa, join(dir, "unpacked"), udid);
  const { app, bundleID, version } = bundle;
  const installedApp = () => devicectl([
    "device", "info", "apps", "--device", udid, "--bundle-id", bundleID,
  ]).apps.find(entry => entry.bundleIdentifier === bundleID);

  const dryRun = options["dry-run"];
  const reset = await probeConnection(installedApp, name);
  if (reset) {
    console.warn("The Wi-Fi connection failed again. Trying ios-deploy …");
    try {
      deployWithIosDeploy(udid, bundle, dryRun);
    } catch (error) {
      throw new Error(`${reset.message}\n\nios-deploy fallback failed: ${error.message}\nUnlock the iPad and check its wireless connection in Xcode's Devices and Simulators window. Retry with --ipa "${ipa}".`);
    }
  } else if (!dryRun) {
    console.log(`Installing ${bundleID} (build ${version}) …`);
    const result = devicectl(["device", "install", "app", "--device", udid, app], 120);
    const receipt = result.installedApplications?.find(entry => entry.bundleID === bundleID);
    const installed = installedApp();
    if (!receipt || !installed || installed.bundleVersion !== version ||
        (receipt.installationURL && installed.url !== receipt.installationURL)) {
      throw new Error("Xcode completed the install but the iPad did not confirm the expected app bundle.");
    }
  }
  console.log(dryRun
    ? `Ready to install ${bundleID} (build ${version}) on ${name}. Dry run only.`
    : `Verified ${bundleID} (build ${version}) on ${name}.`);
}

try {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      device: { type: "string" },
      ipa: { type: "string" },
      "dry-run": { type: "boolean" },
      "sync-icons": { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(help);
  } else {
    if (values.device !== undefined && !values.device.trim()) {
      throw new Error("Supply a name or UDID with --device.");
    }
    if (values.ipa !== undefined && !statSync(values.ipa).isFile()) {
      throw new Error("Supply a signed IPA file with --ipa.");
    }
    const dir = mkdtempSync(join(tmpdir(), "deploy-ipad-"));
    try {
      await deploy(values, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
