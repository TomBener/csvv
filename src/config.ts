import { homedir } from "node:os";
import { join } from "node:path";

/** 状态目录：登记的文件、视图设置、备份、日志、控制用的 socket */
export const HOME = process.env.CSVV_HOME ?? join(homedir(), ".csvv");
/** 只监听 127.0.0.1；经 tailscale serve 给自己的设备 */
export const PORT = Number(process.env.CSVV_PORT ?? 8771);
export const HTTPS_PORT = Number(process.env.CSVV_HTTPS_PORT ?? 8444);
export const SOCKET = join(HOME, "control.sock");
export const LOG = join(HOME, "server.log");
export const BACKUPS = join(HOME, "backups");
export const SETTINGS = join(HOME, "settings");
export const REGISTRY = join(HOME, "files.json");
/** 每个文件最多留几份备份 */
export const KEEP_BACKUPS = 20;
