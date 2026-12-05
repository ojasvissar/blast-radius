import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const demoDir = fileURLToPath(new URL("../", import.meta.url));
export const packageName = "@br-demo/date-utils";
export const versions = ["1.4.0", "1.4.1", "1.4.2"];
export const targets = [
  { name: "payments-api", manager: "npm", version: "1.4.1" },
  { name: "legacy-billing", manager: "npm", version: "1.4.1" },
  { name: "invoice-worker", manager: "pnpm", version: "1.4.1" },
  { name: "customer-portal", manager: "pnpm", version: "1.4.0" },
  { name: "reporting-api", manager: "npm", version: "1.4.2" },
];

export function tarballPath(version) {
  return `/${packageName}/-/date-utils-${version}.tgz`;
}

export async function run(manager, args, cwd) {
  try {
    return await exec(manager, args, { cwd });
  } catch (error) {
    error.message = [error.message, error.stdout].filter(Boolean).join("\n");
    throw error;
  }
}

export function install(manager, registry, temp, flags) {
  return ["install", ...flags, `--registry=${registry}`, "--ignore-scripts",
    ...(manager === "npm"
      ? ["--no-audit", "--no-fund", `--cache=${join(temp, "npm-cache")}`]
      : [`--store-dir=${join(temp, "pnpm-store")}`])];
}

export async function withRegistry(useRegistry) {
  const temp = await mkdtemp(join(tmpdir(), "br-demo-"));
  const tarballs = new Map();
  const packument = {
    name: packageName,
    "dist-tags": { latest: versions.at(-1) },
    versions: {},
    time: {},
  };
  let server;
  try {
    for (const [index, version] of versions.entries()) {
      const dir = join(demoDir, "packages", "date-utils", version);
      const { stdout } = await run("npm", ["pack", "--ignore-scripts", "--json",
        "--pack-destination", temp], dir);
      const [{ filename }] = JSON.parse(stdout);
      tarballs.set(tarballPath(version), await readFile(join(temp, filename)));
      packument.versions[version] = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
      packument.time[version] = `2025-01-0${index + 1}T00:00:00.000Z`;
    }

    server = createServer((req, res) => {
      const path = decodeURIComponent(req.url.split("?")[0]);
      if (req.method === "GET" && path === `/${packageName}`) {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(packument));
      } else if (req.method === "GET" && tarballs.has(path)) {
        res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(tarballs.get(path));
      } else {
        res.writeHead(404).end();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const registry = `http://127.0.0.1:${server.address().port}`;
    for (const version of versions) {
      const path = tarballPath(version);
      const data = tarballs.get(path);
      packument.versions[version].dist = {
        tarball: registry + path,
        integrity: `sha512-${createHash("sha512").update(data).digest("base64")}`,
        shasum: createHash("sha1").update(data).digest("hex"),
      };
    }
    await useRegistry(registry, temp, packument);
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}
