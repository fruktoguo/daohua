#!/usr/bin/env node
/**
 * ==============================================================================
 * 脚本名称: dev-hot.mjs
 * 主要职责: 服务端本地开发环境增量监听与平滑热重启守护进程
 *
 * 核心机制与特性:
 *   1. 源码轮询监控: 只扫描服务端工程的真实编译闭包——`src/Domain`、`src/Ecs`、`src/Protocol`、
 *      `src/Server`（含 `Clean/`，实际由 Server.Clean 工程编译）、`config/game-data/` 与 `vendor/YuoCore`；
 *      `src/Bench`、`src/ComputeNode`、`src/DataTool`、`src/LoadTests` 不参与 `src/Server/Server.csproj`
 *      构建，改动它们不触发重启（避免无关改动打断调试会话）；
 *   2. 防抖冷却机制: 每次文件变动刷新防抖计时器（默认静默 3s，可通过 SERVER_DEV_RESTART_DEBOUNCE_MS 调整，0 为立即触发）；
 *   3. 构建保护: 非 Windows 编译期间保留旧服务，Windows 先停本次服务解锁文件，编译失败拉回上次成功产物；
 *   4. 优雅停止与生命周期: 编译成功后向旧服务发送 SIGTERM 触发存档持久化与市场写者租约释放，确认退出后再启动新实例；
 *   5. 崩溃自动拉起: 监听子进程生命周期，进程异常崩溃退出时采用退避策略（1s~5s）自动重启拉起；
 *   6. 级联信号清理: 捕获 SIGINT / SIGTERM 信号，确保守护进程与服务端子进程树全部安全优雅退出。
 *
 * 环境变量支持:
 *   - SERVER_PROJECT: 服务端工程文件路径（默认 src/Server/Server.csproj）
 *   - SERVER_DEV_RESTART_DEBOUNCE_MS: 变更防抖毫秒数（默认 3000）
 *   - SERVER_DEV_STOP_TIMEOUT_MS: 优雅停止超时毫秒数（默认 30000；生产 stop_grace_period 为 90s，dev 取 1/3 折中——存档与释放市场写者租约通常远快于此，又避免卡死拖慢迭代）
 * ==============================================================================
 */


import { spawn } from "node:child_process";

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = process.env.SERVER_PROJECT
  ?? "src/Server/Server.csproj";

const debounceMs = parseNonNegativeInteger(
  process.env.SERVER_DEV_RESTART_DEBOUNCE_MS,
  3_000,
);
const gracefulStopTimeoutMs = parseNonNegativeInteger(
  process.env.SERVER_DEV_STOP_TIMEOUT_MS,
  30_000,
);

let shuttingDown = false;
let building = false;
let restartPending = false;
let debounceTimer = null;
let restartTimer = null;
let buildProcess = null;
let builtOnce = false;
let serverProcess = null;
let expectedExitPid = null;
const recentUnexpectedExits = [];

function log(message) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  process.stdout.write(`[${hh}:${mm}:${ss}] [server dev] ${message}\n`);
}

function parseNonNegativeInteger(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function isWatchableFile(relativePath) {
  return /\.(cs|csproj|json)$/.test(relativePath);
}

const IGNORED_DIR_NAMES = new Set([
  "bin",
  "obj",
  "node_modules",
  ".git",
  ".vs",
  ".idea",
]);

/** 递归收集目录下全部文件相对路径。 */
function listFilesRecursive(dir, baseDir = dir, out = []) {
  for (const entry of readdirSafe(dir)) {
    if (entry.isDirectory()) {
      if (IGNORED_DIR_NAMES.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      const full = path.join(dir, entry.name);
      listFilesRecursive(full, baseDir, out);
    } else {
      out.push(path.relative(baseDir, path.join(dir, entry.name)));
    }
  }
  return out;
}

function readdirSafe(dir) {
  try {
    return readdirWithTypes(dir);
  } catch {
    // 目录可能刚被删除（如 bin/obj 清理），忽略即可。
    return [];
  }
}

function readdirWithTypes(dir) {
  return readdirSync(dir, { withFileTypes: true });
}

/**
 * 监听根：只覆盖 `src/Server/Server.csproj` 的真实编译闭包（Domain/Ecs/Protocol/Server.Clean/Server）
 * 加配表与内核。`src/Bench`、`src/ComputeNode`、`src/DataTool`、`src/LoadTests` 不在该闭包内，
 * 改动它们不会改变服务端产物，因此不触发重建重启。
 * 私有扩展模块（反多开等）位于兄弟仓库 `../DaoHua-Private/server`：存在时经 MSBuild
 * 源码注入 Server.Clean 程序集，属于完整版闭包的一部分，一并纳入监听；缺失时自动跳过。
 */
const WATCH_ROOTS = [
  "src/Domain",
  "src/Ecs",
  "src/Protocol",
  "src/Server",
  "src/Server.Clean",
  "config/game-data",
  "vendor/YuoCore",
  "../DaoHua-Private/server",
];

/** 轮询快照对比：跨平台、无 inotify 句柄限制，天然合并短时间内的多次写入。 */
function snapshotSourceFiles() {
  const map = new Map();
  for (const dir of WATCH_ROOTS) {
    const base = path.join(rootDir, dir);
    if (!existsSync(base)) continue;
    for (const relative of listFilesRecursive(base)) {
      if (!isWatchableFile(relative)) continue;
      const full = path.join(base, relative);
      try {
        const stat = statSync(full);
        map.set(`${dir}/${relative}`, `${stat.mtimeMs}:${stat.size}`);
      } catch {
        // 文件在扫描间隙被删除：跳过，下次扫描按删除处理。
      }
    }
  }
  return map;
}

function computeBackoffDelayMs() {
  const now = Date.now();
  while (
    recentUnexpectedExits.length > 0
    && now - recentUnexpectedExits[0] > 30_000
  ) {
    recentUnexpectedExits.shift();
  }
  recentUnexpectedExits.push(now);
  return recentUnexpectedExits.length >= 3 ? 5_000 : 1_000;
}

function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    // 只结束本次启动的进程树。taskkill 结束不能替代服务进程本身的退出事件。
    const taskkill = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    taskkill.once("error", error => log(`无法停止子进程 ${child.pid}，${error.message}`));
    taskkill.once("exit", code => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) log(`停止子进程 ${child.pid} 失败，仍在等待其退出`);
    });
    return;
  }
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    log(`子进程 ${child.pid} 未在 ${gracefulStopTimeoutMs}ms 内优雅退出，改为强制结束`);
    child.kill("SIGKILL");
  }, gracefulStopTimeoutMs);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

function stopServer(onStopped) {
  const child = serverProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    serverProcess = null;
    onStopped?.();
    return;
  }
  if (onStopped) child.once("exit", onStopped);
  if (expectedExitPid === child.pid) return;
  expectedExitPid = child.pid;
  stopChild(child);
}

function spawnDotnet(args, env = process.env) {
  const child = spawn("dotnet", args, {
    cwd: rootDir, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true,
  });
  child.once("error", error => {
    log(`执行 dotnet ${args[0]} 失败，${error.message}`);
    process.exitCode = 1;
    shutdown();
  });
  return child;
}

/** 可选加载本地被 .gitignore 忽略的 .env.beeimg.local（不覆盖已显式设置的环境变量），供本地联调月卡会员传音图床。 */
function loadOptionalLocalBeeImgEnv() {
  const envFile = path.join(rootDir, ".env.beeimg.local");
  if (!existsSync(envFile)) return {};
  const loaded = {};
  try {
    for (const rawLine of readFileSync(envFile, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!key || process.env[key]) continue;
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      loaded[key] = value;
    }
  } catch {
    return {};
  }
  return loaded;
}

function startServer() {
  if (shuttingDown || serverProcess || building) return;
  clearTimeout(restartTimer);
  log("启动服务端进程...");
  const child = spawnDotnet(["run", "--no-build", "--project", project], {
    ...loadOptionalLocalBeeImgEnv(), ...process.env, ASPNETCORE_ENVIRONMENT: "Development",
  });
  serverProcess = child;

  child.on("exit", (code, signal) => {
    const wasExpected = expectedExitPid !== null && expectedExitPid === (child.pid ?? null);
    if (expectedExitPid === (child.pid ?? null)) expectedExitPid = null;
    if (serverProcess === child) serverProcess = null;
    if (shuttingDown || wasExpected || building) return;
    const delayMs = computeBackoffDelayMs();
    log(`服务端异常退出 (code=${code ?? "null"}, signal=${signal ?? "none"})，${delayMs}ms 后自动拉起`);
    restartTimer = setTimeout(startServer, delayMs);
  });
}

function buildAndRestart(reason) {
  if (shuttingDown) return;
  building = true;
  log(reason);

  const finish = () => {
    building = false;
    if (shuttingDown) return;
    // 初次失败继续监听。Windows 构建前必须先解锁旧产物，失败时拉回上次成功实例。
    if (builtOnce && !serverProcess) startServer();
    drainQueuedRestart();
  };
  const runBuild = () => {
    if (shuttingDown) return;
    buildProcess = spawnDotnet(["build", project]);
    buildProcess.once("exit", code => {
      buildProcess = null;
      if (shuttingDown) return;
      if (code !== 0) {
        log(`构建失败 (code=${code})，${builtOnce ? "沿用上次成功产物" : "等待源码变更修复后重试"}`);
        finish();
        return;
      }
      builtOnce = true;
      // 等到旧进程真正退出后再解除构建标记，停机期间的修改也合并进下一轮。
      stopServer(finish);
    });
  };
  if (process.platform === "win32" && serverProcess) stopServer(runBuild);
  else runBuild();
}

/** 构建期间收到过变更时补跑一轮，避免“变更落在构建窗口里就永远不生效”。 */
function drainQueuedRestart() {
  if (!restartPending || shuttingDown) return;
  restartPending = false;
  if (building) return;
  buildAndRestart("补跑构建期间的变更");
}

function scheduleDebouncedRestart(reason) {
  if (shuttingDown) return;
  if (debounceMs <= 0) {
    if (!building) buildAndRestart(reason);
    else restartPending = true;
    return;
  }

  if (debounceTimer !== null) clearTimeout(debounceTimer);
  const seconds = Math.round(debounceMs / 1_000);
  log(`${reason}，静默 ${seconds}s 后重建重启（期间有新变更将刷新等待）`);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (building) {
      restartPending = true;
      return;
    }
    buildAndRestart("静默期结束");
  }, debounceMs);
  debounceTimer.unref();
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(debounceTimer);
  clearTimeout(restartTimer);
  clearInterval(watcher);
  log("正在停止热重启守护进程...");
  stopChild(buildProcess);
  stopServer();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// 主循环：每秒轮询一次源码快照；发现差异即进入防抖等待。
let previous = snapshotSourceFiles();
const watcher = setInterval(() => {
  if (shuttingDown) return;
  const current = snapshotSourceFiles();
  const changed = [];
  for (const [key, value] of current) {
    if (previous.get(key) !== value) changed.push(key);
  }
  for (const key of previous.keys()) {
    if (!current.has(key)) changed.push(key);
  }
  previous = current;
  if (changed.length > 0) {
    const names = changed.slice(0, 3).join(", ");
    const suffix = changed.length > 3 ? ` 等 ${changed.length} 个文件` : "";
    scheduleDebouncedRestart(`检测到变更 ${names}${suffix}`);
  }
}, 1_000);

buildAndRestart("正在执行初次构建...");
