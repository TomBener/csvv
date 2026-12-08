// csvv <文件.csv>：按需启动后台、登记文件、打印 Tailscale 链接
// csvv stop：关掉后台和 Tailscale 端口
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { HOME, HTTPS_PORT, LOG, PORT, SOCKET } from "./config";

const SERVER = resolve(import.meta.dir, "server.ts");

async function control(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`http://localhost${path}`, { ...init, unix: SOCKET } as RequestInit);
}

async function alive(): Promise<boolean> {
  try {
    return (await (await control("/ping")).text()) === "csvv";
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await alive()) return;
  mkdirSync(HOME, { recursive: true });
  if (existsSync(SOCKET)) unlinkSync(SOCKET);
  const log = openSync(LOG, "a");
  const child = spawn(process.execPath, [SERVER], { detached: true, stdio: ["ignore", log, log], env: process.env });
  child.unref();
  for (let i = 0; i < 100; i++) {
    await Bun.sleep(100);
    if (await alive()) return;
  }
  fail(`后台没有启动起来，看日志：${LOG}`);
}

function tailscaleHost(): string | null {
  const r = spawnSync("tailscale", ["status", "--json"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  try {
    return (JSON.parse(r.stdout).Self.DNSName as string).replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

function fail(msg: string): never {
  console.error(`csvv: ${msg}`);
  process.exit(1);
}

async function open(arg: string) {
  const path = resolve(arg);
  if (!existsSync(path)) fail(`没有这个文件：${path}`);
  await ensureServer();
  const res = await control("/open", { method: "POST", body: JSON.stringify({ path }) });
  const body = (await res.json()) as { id?: string; error?: string; readOnly?: string | null };
  if (!body.id) fail(body.error ?? "打不开");
  if (body.readOnly) console.error(`csvv: 只能看，不能改：${body.readOnly}`);

  const host = tailscaleHost();
  const serve = host
    ? spawnSync("tailscale", ["serve", "--bg", `--https=${HTTPS_PORT}`, `http://127.0.0.1:${PORT}`], { encoding: "utf8" })
    : null;
  if (host && serve?.status === 0) {
    console.log(`https://${host}:${HTTPS_PORT}/f/${body.id}`);
  } else {
    console.error("csvv: 没能经 Tailscale 共享，只能在这台电脑上打开");
    console.log(`http://127.0.0.1:${PORT}/f/${body.id}`);
  }
}

async function stop() {
  if (await alive()) {
    try {
      await control("/stop", { method: "POST" });
    } catch {}
    // 后台回复后过一会儿才退出；等它真退出，免得紧接着的 csvv 文件.csv 连到正在退出的旧后台
    for (let i = 0; i < 50 && (await alive()); i++) await Bun.sleep(100);
  }
  spawnSync("tailscale", ["serve", `--https=${HTTPS_PORT}`, "off"], { stdio: "ignore" });
  console.log("stopped");
}

const arg = process.argv[2];
if (!arg || arg === "-h" || arg === "--help") {
  console.log("用法：csvv <文件.csv>   打开文件，打印链接\n      csvv stop          关掉后台");
  process.exit(arg ? 0 : 2);
} else if (arg === "stop") {
  await stop();
} else {
  await open(arg);
}
