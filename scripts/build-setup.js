"use strict";

const { execFileSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

const kok = join(__dirname, "..");
const exe = join(kok, "dist", "ExpertSiparisFaturalama.exe");

if (!existsSync(exe)) {
  execFileSync(process.execPath, [join(kok, "scripts", "build-sea.js")], {
    cwd: kok,
    stdio: "inherit",
  });
}

const makensis = process.env.MAKENSIS || "makensis";
execFileSync(makensis, [join(kok, "installer.nsi")], {
  cwd: kok,
  stdio: "inherit",
});

const setup = join(kok, "dist", "ExpertSiparisFaturalama-Setup.exe");
if (!existsSync(setup)) {
  console.error("Setup oluşmadı:", setup);
  process.exit(1);
}
console.log("Setup hazır:", setup);
