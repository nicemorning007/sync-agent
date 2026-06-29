import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const command = process.env.npm_execpath ? process.execPath : "npm";
const args = process.env.npm_execpath ? [process.env.npm_execpath, "pack"] : ["pack"];
const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`npm pack 失败，退出码: ${result.status}`);
  process.exit(result.status ?? 1);
}

const packageFile = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
if (!packageFile) {
  console.error("没有找到 npm pack 生成的文件名。");
  process.exit(1);
}

const source = path.resolve(packageFile);
const target = path.resolve("sync-agent-latest.tgz");
fs.copyFileSync(source, target);
console.log(target);
