// 后台服务：网页走 127.0.0.1:PORT（经 tailscale serve 给 tailnet 里的设备），登记文件只走本机的 unix socket
import { existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { isAbsolute } from "node:path";
import page from "../web/index.html";
import { HOME, PORT, SOCKET } from "./config";
import type { ClientMsg } from "./protocol";
import { getFile, register, scheduleIdle, type WsData } from "./store";

mkdirSync(HOME, { recursive: true });

/** 只认本机和 Tailscale 的域名，防 DNS 重绑定 */
function allowedHost(host: string | null): boolean {
  if (!host) return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${PORT}` || h === `localhost:${PORT}` || /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(:\d+)?$/.test(h);
}

/** WebSocket 只接受本站页面发起的连接 */
function sameOrigin(req: Request): boolean {
  const host = req.headers.get("host");
  const origin = req.headers.get("origin");
  if (!allowedHost(host) || !origin) return false;
  try {
    return new URL(origin).host === host!.toLowerCase();
  } catch {
    return false;
  }
}

const web = Bun.serve<WsData>({
  hostname: "127.0.0.1",
  port: PORT,
  development: false,
  routes: { "/f/:id": page },
  fetch(req, server) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/ws\/([0-9a-f]{12})$/);
    if (m) {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const clientId = crypto.randomUUID().slice(0, 8);
      if (server.upgrade(req, { data: { fileId: m[1]!, clientId } })) return;
      return new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/") {
      return new Response("csvv：在存文件的电脑上运行 csvv 文件.csv 打开文件。\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    perMessageDeflate: true,
    maxPayloadLength: 64 * 1024 * 1024,
    open(ws) {
      ws.send(JSON.stringify({ type: "hello", clientId: ws.data.clientId }));
      let f;
      try {
        f = getFile(ws.data.fileId);
      } catch (e) {
        ws.send(JSON.stringify({ type: "error", message: `打不开文件：${(e as Error).message}` }));
        return ws.close();
      }
      if (!f) {
        ws.send(JSON.stringify({ type: "error", message: "这个链接对应的文件不在了，请在存文件的电脑上重新运行 csvv。" }));
        return ws.close();
      }
      f.clients.add(ws);
      scheduleIdle(f);
      ws.send(JSON.stringify(f.snapshot()));
    },
    message(ws, raw) {
      const f = getFile(ws.data.fileId);
      if (!f || !f.clients.has(ws)) return;
      let msg: ClientMsg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        if (msg.type === "op") f.apply(ws, msg.gen, msg.op, msg.opId);
        // 旧版页面发的是整份 settings，同样按合并处理
        else if (msg.type === "settings") f.setSettings({ ...f.settings, ...(msg.patch ?? (msg as { settings?: object }).settings) });
      } catch (e) {
        console.error("message failed", e);
        ws.send(JSON.stringify({ type: "error", message: `出错了：${(e as Error).message}` }));
      }
    },
    close(ws) {
      const f = getFile(ws.data.fileId);
      if (!f) return;
      f.clients.delete(ws);
      scheduleIdle(f);
    },
  },
});

// ---- 本机控制：登记文件、关闭 ----

if (existsSync(SOCKET)) unlinkSync(SOCKET);
Bun.serve({
  unix: SOCKET,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/ping") return new Response("csvv");
    if (url.pathname === "/open" && req.method === "POST") {
      const { path } = (await req.json()) as { path: string };
      if (typeof path !== "string" || !isAbsolute(path)) return Response.json({ error: "路径要是绝对路径" }, { status: 400 });
      try {
        if (!statSync(path).isFile()) return Response.json({ error: "不是文件" }, { status: 400 });
        const id = register(path);
        const f = getFile(id)!;
        f.sync();
        return Response.json({ id, readOnly: f.meta().readOnly, rows: f.doc.rows.length });
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 });
      }
    }
    if (url.pathname === "/stop" && req.method === "POST") {
      setTimeout(shutdown, 50);
      return new Response("bye");
    }
    return new Response("not found", { status: 404 });
  },
});

function shutdown() {
  try {
    unlinkSync(SOCKET);
  } catch {}
  web.stop(true);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

console.log(`${new Date().toISOString()} csvv listening on 127.0.0.1:${PORT}`);
