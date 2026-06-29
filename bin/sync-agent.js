#!/usr/bin/env node

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { stdin as input, stdout as output } from "node:process";

const APP_NAME = "sync-agent";
const PACKAGE_VERSION = "1.1.4";
const ROOT_DIR = "sync-agent";
const DEFAULT_DATA_SOURCE = "mimocode";
const DATA_SOURCES = {
  mimocode: {
    id: "mimocode",
    label: "MiMo Code",
    dbName: "mimocode.db",
    dataDirName: "mimocode",
    dbEnv: "MIMOCODE_DB",
    homeEnv: "MIMOCODE_HOME",
    homeArg: "mimo-home",
    gitProjectIdFile: "mimocode-project-id",
    projectIdFile: ".mimocode-project-id",
    restoreHint: "现在可以在项目目录运行 mimo session list 查看会话。",
  },
  opencode: {
    id: "opencode",
    label: "opencode",
    dbName: "opencode.db",
    dataDirName: "opencode",
    dbEnv: "OPENCODE_DB",
    homeEnv: "OPENCODE_HOME",
    homeArg: "opencode-home",
    dbPathCommand: ["opencode", "db", "path"],
    projectIdStrategy: "opencode",
    gitProjectIdFile: "opencode-project-id",
    projectIdFile: ".opencode-project-id",
    restoreHint: "现在可以在项目目录运行 opencode 查看会话。",
  },
};
const PROJECT_TABLES = ["project", "permission"];
const SESSION_TABLES = [
  "session",
  "message",
  "part",
  "todo",
  "actor_registry",
  "task",
  "task_event",
  "workflow_run",
  "session_share",
  "event_sequence",
  "event",
];
const DatabaseSync = await loadDatabaseSync();

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function loadDatabaseSync() {
  const original = process.emitWarning;
  process.emitWarning = (warning, ...args) => {
    const type = typeof args[0] === "string" ? args[0] : args[0]?.type;
    if (type === "ExperimentalWarning" && String(warning).includes("SQLite")) return;
    return original.call(process, warning, ...args);
  };
  try {
    return (await import("node:sqlite")).DatabaseSync;
  } finally {
    process.emitWarning = original;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || "app";

  if (args.help || command === "help") {
    printHelp();
    return;
  }

  if (command === "app") return app(args);
  if (command === "login") return login(args);
  if (command === "status") return status(args);
  if (command === "local") return local(args);
  if (command === "remote") return remote(args);
  if (command === "backup") return backup(args);
  if (command === "restore") return restore(args);
  if (command === "delete") return deleteRemote(args);

  throw new Error(`未知命令: ${command}\n运行 sync-agent help 查看用法。`);
}

function printHelp() {
  console.log(`sync-agent ${PACKAGE_VERSION}

用法:
  sync-agent
  sync-agent app
  sync-agent login
  sync-agent status [--source mimocode|opencode]
  sync-agent local [--source mimocode|opencode] [--project <目录>] [--json]
  sync-agent remote [--source mimocode|opencode] [--name <项目名>] [--json]
  sync-agent backup [--source mimocode|opencode] [--project <目录>] [--session <ID> | --all] [--name <项目名>]
  sync-agent restore [--source mimocode|opencode] [--project <目录>] [--session <ID>] [--name <项目名>]
  sync-agent delete [--source mimocode|opencode] [--project <目录>] [--session <ID> | --all] [--name <项目名>]

说明:
  - 直接运行 sync-agent 会进入终端交互菜单。
  - WebDAV 数据会放在 /${ROOT_DIR}/<用户名>/<项目名>/ 下。
  - 默认项目目录是当前目录。
  - 默认数据源是 MiMo Code；可用 --source opencode 切换。
  - MiMo 默认读取 MIMOCODE_HOME；未设置时读取 ~/.local/share/mimocode/mimocode.db。
  - opencode 会优先读取 opencode db path；失败时读取 OPENCODE_HOME 或 ~/.local/share/opencode/opencode.db。
  - 可以用 --mimo-home <目录>、--opencode-home <目录> 或 --db <数据库路径> 指定数据位置。`);
}

function parseArgs(argv) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith("--")) {
      result._.push(item);
      continue;
    }
    const key = item.slice(2);
    if (["all", "json", "help"].includes(key)) {
      result[key] = true;
      continue;
    }
    const next = argv[++i];
    if (next === undefined) throw new Error(`参数 --${key} 缺少值`);
    result[key] = next;
  }
  return result;
}

async function app(args) {
  if (!input.isTTY || !output.isTTY) return legacyApp(args);
  return tuiApp(args);
}

async function loadBlessed() {
  const mod = await import("blessed");
  return mod.default || mod;
}

async function tuiApp(args) {
  const blessed = await loadBlessed();
  const settings = readSettingsSync();
  const state = {
    projectPath: resolveProjectPath(args.project),
    projectName: args.name || projectNameFromPath(resolveProjectPath(args.project)),
    dataSource: resolveDataSource(args, settings),
    args,
    busy: false,
    closed: false,
  };

  const screen = blessed.screen({
    smartCSR: true,
    fullUnicode: true,
    mouse: true,
    title: "sync-agent",
  });

  const sidebar = blessed.list({
    parent: screen,
    top: 0,
    left: 0,
    width: 28,
    height: "100%-1",
    keys: true,
    vi: true,
    mouse: true,
    border: "line",
    label: " sync-agent ",
    items: [
      "配置 WebDAV",
      "设置数据源",
      "选择项目目录",
      "查看本地会话",
      "备份一个会话",
      "备份全部会话",
      "查看云端会话",
      "恢复云端会话",
      "删除一个云端备份",
      "删除全部云端备份",
      "查看状态",
      "退出",
    ],
    style: {
      bg: "black",
      fg: "white",
      border: { fg: "cyan" },
      selected: { bg: "cyan", fg: "black", bold: true },
      item: { fg: "white", bg: "black" },
    },
  });

  const content = blessed.box({
    parent: screen,
    top: 0,
    left: 28,
    width: "100%-28",
    height: "100%-1",
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    keys: true,
    mouse: true,
    border: "line",
    label: " 工作区 ",
    padding: { top: 1, left: 2, right: 2, bottom: 1 },
    scrollbar: { ch: " ", track: { bg: "black" }, style: { bg: "blue" } },
    style: {
      bg: "black",
      fg: "white",
      border: { fg: "cyan" },
    },
  });

  const footer = blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: "100%",
    height: 1,
    tags: true,
    content: " ↑/↓ 选择   Enter 执行   鼠标点击   q 退出 ",
    style: { bg: "blue", fg: "white", bold: true },
  });

  const ui = { blessed, screen, sidebar, content, footer, state };
  const actions = [
    () => tuiConfigureWebdav(ui),
    () => tuiConfigureDataSource(ui),
    () => tuiChooseProject(ui),
    () => tuiListLocal(ui),
    () => tuiBackup(ui, "one"),
    () => tuiBackup(ui, "all"),
    () => tuiListRemote(ui),
    () => tuiRestore(ui),
    () => tuiDeleteRemote(ui, "one"),
    () => tuiDeleteRemote(ui, "all"),
    () => tuiStatus(ui),
    () => {
      closeTui(ui);
    },
  ];

  async function runAction(index) {
    if (state.busy) return;
    const action = actions[index];
    if (!action) return;
    state.busy = true;
    setFooter(ui, "处理中...");
    try {
      await action();
    } catch (error) {
      setContent(ui, `操作失败\n\n${error instanceof Error ? error.message : String(error)}`);
      setFooter(ui, "操作失败，按 q 退出或继续选择其他操作");
    } finally {
      state.busy = false;
      if (!state.closed) {
        renderHeader(ui);
        screen.render();
      }
    }
  }

  sidebar.on("select", (_item, index) => runAction(index));
  screen.key(["q", "C-c"], () => {
    closeTui(ui);
  });
  screen.key(["tab"], () => {
    if (state.busy) return;
    if (screen.focused === sidebar) content.focus();
    else sidebar.focus();
    screen.render();
  });

  renderHeader(ui);
  setContent(ui, getWelcomeText(state));
  sidebar.focus();
  screen.render();

  await new Promise((resolve) => screen.on("destroy", resolve));
  clearTerminalAfterTui();
}

function closeTui(ui) {
  if (ui.state.closed) return;
  ui.state.closed = true;
  ui.screen.destroy();
}

function renderHeader(ui) {
  ui.sidebar.setLabel(` sync-agent ${PACKAGE_VERSION} `);
  ui.content.setLabel(` ${dataSourceLabel(ui.state.dataSource)} / ${ui.state.projectName} `);
}

function getWelcomeText(state) {
  const dbPath = resolveAgentDbPath(state.args, state.dataSource);
  const configReady = fs.existsSync(configFile()) ? "已配置" : "未配置";
  return [
    "{bold}会话同步{/bold}",
    "",
    `数据源: ${dataSourceLabel(state.dataSource)}`,
    `WebDAV: ${configReady}`,
    `项目目录: ${state.projectPath}`,
    `备份项目名: ${state.projectName}`,
    `数据库: ${dbPath}`,
    `数据库状态: ${fs.existsSync(dbPath) ? "存在" : "未找到"}`,
    "",
    "从左侧选择操作。可以用方向键和回车，也可以鼠标点击。",
  ].join("\n");
}

function setContent(ui, text) {
  clearContentChildren(ui);
  ui.content.setScroll(0);
  ui.content.setContent(text);
  ui.screen.render();
}

function clearContentChildren(ui) {
  for (const child of [...ui.content.children]) child.destroy();
}

function setFooter(ui, text) {
  ui.footer.setContent(` ${text} `);
  ui.screen.render();
}

function clearTerminalAfterTui() {
  if (!output.isTTY) return;
  output.write("\x1b[2J\x1b[3J\x1b[H");
}

async function tuiConfigureWebdav(ui) {
  const current = fs.existsSync(configFile()) ? JSON.parse(await fsp.readFile(configFile(), "utf8")) : {};
  const urlAnswer = await promptText(ui, "配置 WebDAV", "WebDAV 地址", current.url || "");
  if (urlAnswer === null) return setFooter(ui, "已取消");
  const usernameAnswer = await promptText(ui, "配置 WebDAV", "用户名", current.username || "");
  if (usernameAnswer === null) return setFooter(ui, "已取消");
  const passwordAnswer = await promptText(ui, "配置 WebDAV", current.password ? "密码（留空保持不变）" : "密码", "", { secret: true });
  if (passwordAnswer === null) return setFooter(ui, "已取消");

  const config = {
    url: trimSlash(urlAnswer || current.url),
    username: usernameAnswer || current.username,
    password: passwordAnswer || current.password,
  };
  if (!config.url || !config.username || !config.password) throw new Error("WebDAV 地址、用户名和密码都不能为空。");
  setContent(ui, `正在连接 WebDAV 并创建远端目录...\n\n地址: ${config.url}\n用户: ${config.username}\n密码长度: ${Array.from(config.password).length}`);
  await ensureRemoteBase(config);
  await writeConfig(config);
  setContent(ui, [`WebDAV 已配置`, "", `地址: ${config.url}`, `用户: ${config.username}`, `远端目录: /${remoteUserDir(config)}`].join("\n"));
  setFooter(ui, "WebDAV 配置完成");
}

async function tuiConfigureDataSource(ui) {
  const selected = await chooseSessionModal(
    ui,
    dataSourceOptions().map((source) => ({
      id: source.id,
      title: source.id === ui.state.dataSource ? `${source.label}（当前）` : source.label,
    })),
    "设置数据源",
  );
  if (!selected) return setFooter(ui, "已取消");
  ui.state.dataSource = selected.id;
  await writeSettings({ ...readSettingsSync(), dataSource: selected.id });
  renderHeader(ui);
  setContent(ui, getWelcomeText(ui.state));
  setFooter(ui, `数据源已切换为 ${dataSourceLabel(selected.id)}`);
}

async function tuiChooseProject(ui) {
  const projectAnswer = await chooseProjectDirectory(ui);
  if (projectAnswer === null) {
    renderHeader(ui);
    setContent(ui, getWelcomeText(ui.state));
    return setFooter(ui, "已取消");
  }
  const projectPath = resolveProjectPath(projectAnswer);
  if (!fs.existsSync(projectPath)) throw new Error(`项目目录不存在: ${projectPath}`);

  ui.state.projectPath = projectPath;
  ui.state.projectName = projectNameFromPath(projectPath);
  renderHeader(ui);
  setContent(ui, getWelcomeText(ui.state));
  setFooter(ui, "项目已更新");
}

async function chooseProjectDirectory(ui) {
  const { blessed, screen } = ui;
  clearContentChildren(ui);
  ui.content.setContent("");

  return new Promise((resolve) => {
    const previous = screen.focused;
    let currentDir = resolveProjectPath(ui.state.projectPath);
    let entries = [];
    let done = false;

    const pathInput = blessed.textbox({
      parent: ui.content,
      top: 1,
      left: 2,
      width: "100%-4",
      height: 3,
      border: "line",
      inputOnFocus: true,
      keys: true,
      mouse: true,
      value: currentDir,
      style: {
        bg: "black",
        fg: "white",
        border: { fg: "cyan" },
        focus: { border: { fg: "yellow" } },
      },
    });
    blessed.text({
      parent: ui.content,
      top: 4,
      left: 2,
      width: "100%-4",
      height: 1,
      content: "路径框：输入目录后按 Enter 直接确认；按 Tab 切到目录列表",
      style: { bg: "black", fg: "white", bold: true },
    });
    const list = blessed.list({
      parent: ui.content,
      top: 6,
      left: 2,
      width: "100%-4",
      height: "100%-10",
      keys: true,
      vi: false,
      mouse: true,
      border: "line",
      items: [],
      style: {
        bg: "black",
        fg: "white",
        border: { fg: "cyan" },
        selected: { bg: "cyan", fg: "black", bold: true },
        item: { fg: "white", bg: "black" },
      },
      scrollbar: { ch: " ", track: { bg: "black" }, style: { bg: "cyan" } },
    });
    blessed.text({
      parent: ui.content,
      bottom: 0,
      left: 2,
      width: "100%-4",
      height: 1,
      content: "目录列表：↑/↓ 选择，→ 进入目录，Enter 确认当前目录，Tab 回到路径框，Esc 取消",
      style: { bg: "blue", fg: "white", bold: true },
    });

    const finish = (value) => {
      if (done) return;
      done = true;
      clearContentChildren(ui);
      if (previous && !previous.detached) previous.focus();
      screen.render();
      resolve(value);
    };
    const setFooterForCurrent = (extra = "") => {
      setFooter(ui, `当前目录: ${currentDir}${extra ? `  ${extra}` : ""}`);
    };
    const refresh = async (targetDir = currentDir, selectedPath = null) => {
      currentDir = resolveProjectPath(targetDir);
      pathInput.setValue(currentDir);
      try {
        entries = await readDirectoryEntries(currentDir);
        list.setItems(entries.map(formatDirectoryEntry));
        const selectedIndex = selectedPath ? entries.findIndex((entry) => samePath(entry.path, selectedPath)) : -1;
        list.select(selectedIndex >= 0 ? selectedIndex : 0);
        setFooterForCurrent();
      } catch (error) {
        entries = [];
        list.setItems([`无法读取目录: ${error instanceof Error ? error.message : String(error)}`]);
        setFooterForCurrent("无法读取");
      }
      screen.render();
    };
    const enterSelected = async () => {
      const entry = entries[list.selected];
      if (!entry) return;
      await refresh(entry.path, currentDir);
      list.focus();
    };
    const confirmPathInput = () => {
      const target = resolveProjectPath(pathInput.getValue() || currentDir);
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
        setFooter(ui, `目录不存在: ${target}`);
        pathInput.focus();
        return;
      }
      finish(target);
    };

    pathInput.on("submit", confirmPathInput);
    pathInput.key(["escape"], () => finish(null));
    pathInput.key(["tab"], () => {
      list.focus();
      screen.render();
    });
    list.key(["right"], () => enterSelected());
    list.key(["escape"], () => finish(null));
    list.key(["tab"], () => {
      pathInput.focus();
      screen.render();
    });
    list.on("select", () => finish(currentDir));

    ui.content.setLabel(" 选择项目目录 ");
    refresh(currentDir).then(() => list.focus());
  });
}

async function readDirectoryEntries(dirPath) {
  const entries = [];
  const parent = path.dirname(dirPath);
  if (!samePath(parent, dirPath)) entries.push({ name: "..", path: parent, kind: "parent" });
  for (const drivePath of listWindowsDrives(dirPath)) entries.push({ name: drivePath, path: drivePath, kind: "drive" });
  const dirents = await fsp.readdir(dirPath, { withFileTypes: true });
  for (const dirent of dirents) {
    if (dirent.isDirectory()) entries.push({ name: dirent.name, path: path.join(dirPath, dirent.name), kind: "directory" });
  }
  return entries.sort((a, b) => {
    const rank = { parent: 0, drive: 1, directory: 2 };
    return rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

function listWindowsDrives(dirPath) {
  if (process.platform !== "win32" || !samePath(path.parse(dirPath).root, dirPath)) return [];
  const currentRoot = path.parse(dirPath).root.toLowerCase();
  const drives = [];
  for (let code = 65; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:\\`;
    if (drive.toLowerCase() !== currentRoot && fs.existsSync(drive)) drives.push(drive);
  }
  return drives;
}

function formatDirectoryEntry(entry) {
  if (entry.kind === "parent") return "[..] 上一级";
  if (entry.kind === "drive") return `[盘符] ${entry.name}`;
  return `[目录] ${entry.name}`;
}

async function tuiListLocal(ui) {
  const db = openAgentDb(ui.state.args, ui.state.dataSource);
  try {
    const sessions = findLocalSessions(db, ui.state.projectPath);
    setContent(ui, formatSessions(sessions, "本地会话"));
    setFooter(ui, `本地会话 ${sessions.length} 个`);
  } finally {
    db.close();
  }
}

async function tuiBackup(ui, mode) {
  const config = await readConfig();
  const dbPath = resolveAgentDbPath(ui.state.args, ui.state.dataSource);
  const db = openAgentDb(ui.state.args, ui.state.dataSource);
  try {
    await ensureRemoteProject(config, ui.state.projectName);
    const sessions = findLocalSessions(db, ui.state.projectPath);
    if (!sessions.length) throw new Error(`未找到项目会话: ${ui.state.projectPath}`);
    const selected = mode === "all" ? sessions : [await chooseSessionModal(ui, sessions, "选择要备份的会话")].filter(Boolean);
    if (!selected.length) return setFooter(ui, "已取消");

    setContent(ui, `正在备份 ${selected.length} 个会话...`);
    const uploaded = [];
    for (const session of selected) {
      const bundle = createBundle(db, {
        dataDir: path.dirname(dbPath),
        dbPath,
        dataSource: ui.state.dataSource,
        projectPath: ui.state.projectPath,
        projectName: ui.state.projectName,
        sessionId: session.id,
      });
      await putJson(config, sessionRemotePath(config, ui.state.projectName, session.id), bundle);
      uploaded.push(toSessionSummary(bundle));
      setContent(ui, `正在备份 ${uploaded.length}/${selected.length}\n\n${session.title || session.id}`);
    }

    await putJson(config, projectManifestPath(config, ui.state.projectName), {
      version: 1,
      tool: APP_NAME,
      updatedAt: new Date().toISOString(),
      projectName: ui.state.projectName,
      sessions: mergeSessionSummaries(await readRemoteManifest(config, ui.state.projectName), uploaded),
    });
    setContent(ui, [`备份完成`, "", `数量: ${uploaded.length}`, `远端: /${remoteProjectDir(config, ui.state.projectName)}`, "", formatSessions(uploaded, "已备份会话")].join("\n"));
    setFooter(ui, "备份完成");
  } finally {
    db.close();
  }
}

async function tuiListRemote(ui) {
  const config = await readConfig();
  await ensureRemoteBase(config);
  const sessions = await listRemoteSessions(config, ui.state.projectName);
  setContent(ui, formatSessions(sessions, `云端会话: ${ui.state.projectName}`));
  setFooter(ui, `云端会话 ${sessions.length} 个`);
}

async function tuiRestore(ui) {
  const config = await readConfig();
  const sessions = await listRemoteSessions(config, ui.state.projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${ui.state.projectName}`);
  const selected = await chooseSessionModal(ui, sessions, "选择要恢复的会话");
  if (!selected) return setFooter(ui, "已取消");

  setContent(ui, `正在下载并恢复会话...\n\n${selected.title || selected.id}`);
  const bundle = await getJson(config, sessionRemotePath(config, ui.state.projectName, selected.id));
  const dbPath = resolveAgentDbPath(ui.state.args, ui.state.dataSource);
  await fsp.mkdir(path.dirname(dbPath), { recursive: true });
  const db = openAgentDb(ui.state.args, ui.state.dataSource);
  try {
    restoreBundle(db, bundle, {
      dataDir: path.dirname(dbPath),
      targetProjectPath: ui.state.projectPath,
      dataSource: ui.state.dataSource,
    });
    setContent(ui, [`恢复完成`, "", `会话: ${selected.id}`, `项目目录: ${ui.state.projectPath}`, "", dataSourceDefinition(ui.state.dataSource).restoreHint].join("\n"));
    setFooter(ui, "恢复完成");
  } finally {
    db.close();
  }
}

async function tuiDeleteRemote(ui, mode) {
  const config = await readConfig();
  const sessions = await listRemoteSessions(config, ui.state.projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${ui.state.projectName}`);

  const selected = mode === "all" ? sessions : [await chooseSessionModal(ui, sessions, "选择要删除的云端备份")].filter(Boolean);
  if (!selected.length) return setFooter(ui, "已取消");

  const confirmed = await confirmDanger(ui, "确认删除云端备份", [
    `项目: ${ui.state.projectName}`,
    `数量: ${selected.length}`,
    "",
    "此操作只删除云端备份，不删除本地会话。",
    "输入 删除 确认操作。",
  ]);
  if (!confirmed) return setFooter(ui, "已取消");

  setContent(ui, `正在删除云端备份 0/${selected.length}...`);
  const deleted = [];
  for (const session of selected) {
    await deleteRemoteSession(config, ui.state.projectName, session.id);
    deleted.push(session);
    setContent(ui, `正在删除云端备份 ${deleted.length}/${selected.length}\n\n${session.title || session.id}`);
  }
  await removeRemoteSessionsFromManifest(config, ui.state.projectName, deleted.map((session) => session.id));
  setContent(ui, [`删除完成`, "", `数量: ${deleted.length}`, `项目: ${ui.state.projectName}`, "", formatSessions(deleted, "已删除云端备份")].join("\n"));
  setFooter(ui, "云端备份已删除");
}

async function confirmDanger(ui, title, lines) {
  setContent(ui, [title, "", ...lines].join("\n"));
  const answer = await promptText(ui, title, "输入“删除”确认", "");
  return answer?.trim() === "删除";
}

async function tuiStatus(ui) {
  const config = fs.existsSync(configFile()) ? await readConfig() : null;
  const dbPath = resolveAgentDbPath(ui.state.args, ui.state.dataSource);
  setContent(ui, [
    "{bold}状态{/bold}",
    "",
    `数据源: ${dataSourceLabel(ui.state.dataSource)}`,
    `WebDAV: ${config ? config.url : "未配置"}`,
    `用户: ${config ? config.username : "-"}`,
    `远端目录: ${config ? `/${remoteUserDir(config)}` : "-"}`,
    `项目目录: ${ui.state.projectPath}`,
    `备份项目名: ${ui.state.projectName}`,
    `数据库: ${dbPath}`,
    `数据库状态: ${fs.existsSync(dbPath) ? "存在" : "未找到"}`,
  ].join("\n"));
  setFooter(ui, "状态已刷新");
}

function formatSessions(sessions, title) {
  if (!sessions.length) return `${title}\n\n没有会话`;
  const lines = [title, ""];
  sessions.forEach((session, index) => {
    const updated = session.updated ? new Date(Number(session.updated)).toLocaleString() : "-";
    lines.push(`${String(index + 1).padStart(2, " ")}. ${session.title || "(无标题)"}`);
    lines.push(`    ID: ${session.id}`);
    lines.push(`    更新时间: ${updated}`);
    if (session.directory) lines.push(`    目录: ${session.directory}`);
    lines.push("");
  });
  return lines.join("\n");
}

function readClipboardText() {
  const command =
    process.platform === "win32"
      ? ["powershell.exe", ["-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Get-Clipboard -Raw"]]
      : process.platform === "darwin"
        ? ["pbpaste", []]
        : ["sh", ["-c", "command -v wl-paste >/dev/null 2>&1 && wl-paste --no-newline || { command -v xclip >/dev/null 2>&1 && xclip -selection clipboard -out; } || { command -v xsel >/dev/null 2>&1 && xsel --clipboard --output; }"]];
  const result = spawnSync(command[0], command[1], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0 || result.error) return "";
  return result.stdout || "";
}

async function promptText(ui, title, label, initial = "", options = {}) {
  if (options.secret) return promptPassword(ui, title, label, initial);

  const { blessed, screen } = ui;
  return new Promise((resolve) => {
    const previous = screen.focused;
    const modal = blessed.box({
      parent: screen,
      top: "center",
      left: "center",
      width: "70%",
      height: 9,
      border: "line",
      label: ` ${title} `,
      padding: { left: 2, right: 2 },
      style: {
        border: { fg: "cyan" },
        fg: "white",
        bg: "black",
      },
    });
    blessed.text({
      parent: modal,
      top: 1,
      left: 2,
      width: "100%-4",
      height: 1,
      content: label,
    });
    const textbox = blessed.textbox({
      parent: modal,
      top: 3,
      left: 2,
      width: "100%-4",
      height: 3,
      inputOnFocus: true,
      mouse: true,
      keys: true,
      secret: false,
      censor: false,
      value: initial,
      border: "line",
      style: {
        bg: "black",
        fg: "white",
        border: { fg: "cyan" },
        focus: { border: { fg: "yellow" } },
      },
    });
    blessed.text({
      parent: modal,
      bottom: 0,
      left: 2,
      width: "100%-4",
      height: 1,
      content: "Enter 确认，Esc 取消",
      style: { bg: "black", fg: "white", bold: true },
    });

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      modal.destroy();
      if (previous && !previous.detached) previous.focus();
      screen.render();
      resolve(value);
    };
    textbox.on("keypress", (_ch, key) => {
      if (!key?.ctrl || key.name !== "v") return;
      const text = readClipboardText();
      if (!text) return;
      textbox.setValue(`${textbox.getValue()}${text.replace(/\r?\n$/, "")}`);
      screen.render();
    });
    textbox.on("submit", () => finish(textbox.getValue()));
    textbox.key(["escape"], () => finish(null));
    textbox.focus();
    screen.render();
  });
}

async function promptPassword(ui, title, label, initial = "") {
  const { blessed, screen } = ui;
  return new Promise((resolve) => {
    const previous = screen.focused;
    const previousGrabKeys = screen.grabKeys;
    let value = initial;
    let done = false;

    const modal = blessed.box({
      parent: screen,
      top: "center",
      left: "center",
      width: "70%",
      height: 9,
      border: "line",
      label: ` ${title} `,
      padding: { left: 2, right: 2 },
      style: {
        border: { fg: "cyan" },
        fg: "white",
        bg: "black",
      },
    });
    blessed.text({
      parent: modal,
      top: 1,
      left: 2,
      width: "100%-4",
      height: 1,
      content: label,
    });
    const field = blessed.box({
      parent: modal,
      top: 3,
      left: 2,
      width: "100%-4",
      height: 3,
      mouse: true,
      keys: true,
      border: "line",
      style: {
        bg: "black",
        fg: "white",
        border: { fg: "cyan" },
        focus: { border: { fg: "yellow" } },
      },
    });
    blessed.text({
      parent: modal,
      bottom: 0,
      left: 2,
      width: "100%-4",
      height: 1,
      content: "Enter 确认，Esc 取消，Ctrl+V 粘贴",
      style: { bg: "black", fg: "white", bold: true },
    });

    const renderValue = () => {
      field.setContent("*".repeat(Array.from(value).length));
      screen.render();
    };
    const appendValue = (text) => {
      const clean = text.replace(/[\r\n]+$/, "");
      if (!clean) return;
      value += clean;
      renderValue();
    };
    const finish = (result) => {
      if (done) return;
      done = true;
      field.removeListener("keypress", onKeypress);
      screen.grabKeys = previousGrabKeys;
      modal.destroy();
      if (previous && !previous.detached) previous.focus();
      screen.render();
      resolve(result);
    };
    const onKeypress = (ch, key = {}) => {
      if (key.name === "enter" || key.name === "return") return finish(value);
      if (key.name === "escape") return finish(null);
      if (key.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
        return renderValue();
      }
      if ((key.ctrl || key.meta) && key.name === "v") return appendValue(readClipboardText());
      if (ch && !/^[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]$/.test(ch)) appendValue(ch);
    };

    screen.grabKeys = true;
    field.on("keypress", onKeypress);
    field.focus();
    renderValue();
  });
}

async function chooseSessionModal(ui, sessions, title) {
  if (sessions.length === 1) return sessions[0];
  const { blessed, screen } = ui;
  return new Promise((resolve) => {
    const previous = screen.focused;
    const modalHeight = Math.min(24, Math.max(10, sessions.length + 6));
    const modal = blessed.box({
      parent: screen,
      top: "center",
      left: "center",
      width: "80%",
      height: modalHeight,
      border: "line",
      label: ` ${title} `,
      style: { border: { fg: "cyan" }, bg: "black", fg: "white" },
    });
    const list = blessed.list({
      parent: modal,
      top: 1,
      left: 1,
      width: "100%-2",
      height: "100%-4",
      keys: true,
      vi: true,
      mouse: true,
      items: sessions.map((session) => `${session.title || "(无标题)"}  ${session.id}`),
      style: {
        bg: "black",
        fg: "white",
        selected: { bg: "cyan", fg: "black", bold: true },
        item: { fg: "white", bg: "black" },
      },
      scrollbar: { ch: " ", track: { bg: "black" }, style: { bg: "cyan" } },
    });
    blessed.text({
      parent: modal,
      bottom: 0,
      left: 2,
      width: "100%-4",
      height: 1,
      content: "↑/↓ 选择，Enter 确认，Esc 取消",
      style: { bg: "black", fg: "white", bold: true },
    });

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      modal.destroy();
      if (previous && !previous.detached) previous.focus();
      screen.render();
      resolve(value);
    };
    list.on("select", (_item, index) => finish(sessions[index]));
    list.key(["escape"], () => finish(null));
    list.focus();
    screen.render();
  });
}

async function legacyApp(args) {
  const rl = readline.createInterface({ input, output });
  const settings = readSettingsSync();
  const state = {
    projectPath: resolveProjectPath(args.project),
    projectName: args.name || projectNameFromPath(resolveProjectPath(args.project)),
    dataSource: resolveDataSource(args, settings),
    args,
  };

  try {
    console.log(`sync-agent ${PACKAGE_VERSION}`);
    console.log("终端交互模式\n");
    await ensureConfiguredInApp(rl);

    while (true) {
      printAppMenu(state);
      const choice = (await rl.question("请选择: ")).trim();
      try {
        if (choice === "0" || choice.toLowerCase() === "q") return;
        if (choice === "1") await configureWebdav(rl, {});
        else if (choice === "2") await chooseDataSourceInApp(rl, state);
        else if (choice === "3") await chooseProjectInApp(rl, state);
        else if (choice === "4") await listLocalInApp(state);
        else if (choice === "5") await backupInApp(rl, state, "one");
        else if (choice === "6") await backupInApp(rl, state, "all");
        else if (choice === "7") await listRemoteInApp(state);
        else if (choice === "8") await restoreInApp(rl, state);
        else if (choice === "9") await deleteRemoteInApp(rl, state, "one");
        else if (choice === "10") await deleteRemoteInApp(rl, state, "all");
        else if (choice === "11") await statusInApp(state);
        else console.log("无效选择。");
      } catch (error) {
        console.log(error instanceof Error ? error.message : String(error));
      }
      await rl.question("\n按回车继续...");
      console.log("");
    }
  } finally {
    rl.close();
  }
}

function printAppMenu(state) {
  console.log("当前项目:");
  console.log(`  数据源: ${dataSourceLabel(state.dataSource)}`);
  console.log(`  目录: ${state.projectPath}`);
  console.log(`  名称: ${state.projectName}`);
  console.log("");
  console.log("1. 配置 WebDAV");
  console.log("2. 设置数据源");
  console.log("3. 选择项目目录");
  console.log("4. 查看本地会话");
  console.log("5. 备份一个会话");
  console.log("6. 备份全部会话");
  console.log("7. 查看云端会话");
  console.log("8. 恢复云端会话");
  console.log("9. 删除一个云端备份");
  console.log("10. 删除全部云端备份");
  console.log("11. 查看状态");
  console.log("0. 退出");
}

async function ensureConfiguredInApp(rl) {
  if (fs.existsSync(configFile())) return;
  console.log("还没有配置 WebDAV，请先完成配置。");
  await configureWebdav(rl, {});
}

async function chooseDataSourceInApp(rl, state) {
  console.log("数据源:");
  dataSourceOptions().forEach((source, index) => {
    console.log(`${index + 1}. ${source.label}${source.id === state.dataSource ? "（当前）" : ""}`);
  });
  const answer = (await rl.question("请选择数据源: ")).trim();
  const index = Number(answer);
  const selected = Number.isInteger(index) ? dataSourceOptions()[index - 1] : dataSourceOptions().find((source) => source.id === answer.toLowerCase());
  if (!selected) throw new Error("数据源选择无效。");
  state.dataSource = selected.id;
  await writeSettings({ ...readSettingsSync(), dataSource: selected.id });
  console.log(`数据源已切换为 ${selected.label}`);
}

async function chooseProjectInApp(rl, state) {
  const answer = await rl.question(`项目目录 [${state.projectPath}]: `);
  const projectPath = resolveProjectPath(answer.trim() || state.projectPath);
  if (!fs.existsSync(projectPath)) throw new Error(`项目目录不存在: ${projectPath}`);
  state.projectPath = projectPath;
  const defaultName = projectNameFromPath(projectPath);
  const name = await rl.question(`备份项目名 [${defaultName}]: `);
  state.projectName = sanitizeName(name.trim() || defaultName);
}

async function listLocalInApp(state) {
  const db = openAgentDb(state.args, state.dataSource);
  try {
    printSessions(findLocalSessions(db, state.projectPath), "本地会话");
  } finally {
    db.close();
  }
}

async function backupInApp(rl, state, mode) {
  const config = await readConfig();
  const dbPath = resolveAgentDbPath(state.args, state.dataSource);
  const db = openAgentDb(state.args, state.dataSource);
  try {
    await ensureRemoteProject(config, state.projectName);
    const sessions = findLocalSessions(db, state.projectPath);
    if (!sessions.length) throw new Error(`未找到项目会话: ${state.projectPath}`);
    const selected = mode === "all" ? sessions : [await chooseSessionWithReadline(rl, sessions, "选择要备份的会话")];
    const uploaded = [];
    for (const session of selected) {
      const bundle = createBundle(db, {
        dataDir: path.dirname(dbPath),
        dbPath,
        dataSource: state.dataSource,
        projectPath: state.projectPath,
        projectName: state.projectName,
        sessionId: session.id,
      });
      await putJson(config, sessionRemotePath(config, state.projectName, session.id), bundle);
      uploaded.push(toSessionSummary(bundle));
    }
    await putJson(config, projectManifestPath(config, state.projectName), {
      version: 1,
      tool: APP_NAME,
      updatedAt: new Date().toISOString(),
      projectName: state.projectName,
      sessions: mergeSessionSummaries(await readRemoteManifest(config, state.projectName), uploaded),
    });
    console.log(`备份完成: ${uploaded.length} 个会话 -> /${remoteProjectDir(config, state.projectName)}`);
  } finally {
    db.close();
  }
}

async function listRemoteInApp(state) {
  const config = await readConfig();
  await ensureRemoteBase(config);
  printSessions(await listRemoteSessions(config, state.projectName), `云端会话: ${state.projectName}`);
}

async function restoreInApp(rl, state) {
  const config = await readConfig();
  const sessions = await listRemoteSessions(config, state.projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${state.projectName}`);
  const selected = await chooseSessionWithReadline(rl, sessions, "选择要恢复的会话");
  const bundle = await getJson(config, sessionRemotePath(config, state.projectName, selected.id));
  const dbPath = resolveAgentDbPath(state.args, state.dataSource);
  await fsp.mkdir(path.dirname(dbPath), { recursive: true });
  const db = openAgentDb(state.args, state.dataSource);
  try {
    restoreBundle(db, bundle, {
      dataDir: path.dirname(dbPath),
      targetProjectPath: state.projectPath,
      dataSource: state.dataSource,
    });
    console.log(`恢复完成: ${selected.id}`);
    console.log(dataSourceDefinition(state.dataSource).restoreHint);
  } finally {
    db.close();
  }
}

async function deleteRemoteInApp(rl, state, mode) {
  const config = await readConfig();
  const sessions = await listRemoteSessions(config, state.projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${state.projectName}`);
  const selected = mode === "all" ? sessions : [await chooseSessionWithReadline(rl, sessions, "选择要删除的云端备份")];
  await confirmDangerWithReadline(rl, `即将删除 ${selected.length} 个云端备份。此操作不删除本地会话。`);
  for (const session of selected) await deleteRemoteSession(config, state.projectName, session.id);
  await removeRemoteSessionsFromManifest(config, state.projectName, selected.map((session) => session.id));
  console.log(`删除完成: ${selected.length} 个云端备份`);
}

async function statusInApp(state) {
  const config = await readConfig();
  const dbPath = resolveAgentDbPath(state.args, state.dataSource);
  console.log(`WebDAV: ${config.url}`);
  console.log(`数据源: ${dataSourceLabel(state.dataSource)}`);
  console.log(`用户: ${config.username}`);
  console.log(`远端目录: /${remoteUserDir(config)}`);
  console.log(`项目目录: ${state.projectPath}`);
  console.log(`项目名: ${state.projectName}`);
  console.log(`数据库: ${dbPath}`);
  console.log(`数据库状态: ${fs.existsSync(dbPath) ? "存在" : "未找到"}`);
}

async function login(args) {
  const rl = readline.createInterface({ input, output });
  try {
    await configureWebdav(rl, args);
  } finally {
    rl.close();
  }
}

async function configureWebdav(rl, args) {
  const current = fs.existsSync(configFile()) ? JSON.parse(await fsp.readFile(configFile(), "utf8")) : {};
  const urlAnswer = args.url || (await rl.question(`WebDAV 地址${current.url ? ` [${current.url}]` : ""}: `));
  const usernameAnswer = args.username || (await rl.question(`用户名${current.username ? ` [${current.username}]` : ""}: `));
  const passwordAnswer = args.password || (await questionPassword(rl, `密码${current.password ? " [保持不变]" : ""}: `));
  const url = trimSlash(urlAnswer || current.url);
  const username = usernameAnswer || current.username;
  const password = passwordAnswer || current.password;
  if (!url || !username || !password) throw new Error("WebDAV 地址、用户名和密码都不能为空。");

  const config = { url, username, password };
  await ensureRemoteBase(config);
  await writeConfig(config);
  console.log(`已连接并创建远端目录: /${remoteUserDir(config)}`);
}

async function status(args) {
  const config = await readConfig();
  const dataSource = resolveDataSource(args);
  const dbPath = resolveAgentDbPath(args, dataSource);
  console.log(`WebDAV: ${config.url}`);
  console.log(`数据源: ${dataSourceLabel(dataSource)}`);
  console.log(`用户: ${config.username}`);
  console.log(`远端目录: /${remoteUserDir(config)}`);
  console.log(`数据库: ${dbPath}`);
  console.log(`数据库状态: ${fs.existsSync(dbPath) ? "存在" : "未找到"}`);
}

async function local(args) {
  const dataSource = resolveDataSource(args);
  const projectPath = resolveProjectPath(args.project);
  const db = openAgentDb(args, dataSource);
  try {
    const sessions = findLocalSessions(db, projectPath);
    if (args.json) {
      console.log(JSON.stringify(sessions, null, 2));
      return;
    }
    printSessions(sessions, "本地会话");
  } finally {
    db.close();
  }
}

async function remote(args) {
  const config = await readConfig();
  const dataSource = resolveDataSource(args);
  const projectName = args.name || projectNameFromPath(resolveProjectPath(args.project));
  await ensureRemoteBase(config);
  const sessions = await listRemoteSessions(config, projectName);
  if (args.json) {
    console.log(JSON.stringify(sessions, null, 2));
    return;
  }
  printSessions(sessions, `云端会话: ${projectName}`);
}

async function backup(args) {
  const config = await readConfig();
  const dataSource = resolveDataSource(args);
  const projectPath = resolveProjectPath(args.project);
  const projectName = args.name || projectNameFromPath(projectPath);
  const dbPath = resolveAgentDbPath(args, dataSource);
  const dataDir = path.dirname(dbPath);
  const db = openAgentDb(args, dataSource);

  try {
    await ensureRemoteProject(config, projectName);
    const sessions = findLocalSessions(db, projectPath);
    if (!sessions.length) throw new Error(`未找到项目会话: ${projectPath}`);

    const selected = args.all ? sessions : args.session ? sessions.filter((item) => item.id === args.session) : [await chooseSession(sessions, "选择要备份的会话")];
    if (!selected.length) throw new Error(`未找到会话: ${args.session}`);

    const uploaded = [];
    for (const session of selected) {
      const bundle = createBundle(db, {
        dataDir,
        dbPath,
        dataSource,
        projectPath,
        projectName,
        sessionId: session.id,
      });
      const remotePath = sessionRemotePath(config, projectName, session.id);
      await putJson(config, remotePath, bundle);
      uploaded.push(toSessionSummary(bundle));
    }

    await putJson(config, projectManifestPath(config, projectName), {
      version: 1,
      tool: APP_NAME,
      updatedAt: new Date().toISOString(),
      projectName,
      sessions: mergeSessionSummaries(await readRemoteManifest(config, projectName), uploaded),
    });

    console.log(`备份完成: ${uploaded.length} 个会话 -> /${remoteProjectDir(config, projectName)}`);
  } finally {
    db.close();
  }
}

async function restore(args) {
  const config = await readConfig();
  const dataSource = resolveDataSource(args);
  const projectPath = resolveProjectPath(args.project);
  const projectName = args.name || projectNameFromPath(projectPath);
  const sessions = await listRemoteSessions(config, projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${projectName}`);

  const selected = args.session ? sessions.find((item) => item.id === args.session) : await chooseSession(sessions, "选择要恢复的会话");
  if (!selected) throw new Error(`云端没有找到会话: ${args.session}`);

  const bundle = await getJson(config, sessionRemotePath(config, projectName, selected.id));
  const dbPath = resolveAgentDbPath(args, dataSource);
  await fsp.mkdir(path.dirname(dbPath), { recursive: true });
  const db = openAgentDb(args, dataSource);
  try {
    restoreBundle(db, bundle, {
      dataDir: path.dirname(dbPath),
      targetProjectPath: projectPath,
      dataSource,
    });
    console.log(`恢复完成: ${selected.id}`);
    console.log(dataSourceDefinition(dataSource).restoreHint);
  } finally {
    db.close();
  }
}

async function deleteRemote(args) {
  const config = await readConfig();
  resolveDataSource(args);
  const projectPath = resolveProjectPath(args.project);
  const projectName = args.name || projectNameFromPath(projectPath);
  const sessions = await listRemoteSessions(config, projectName);
  if (!sessions.length) throw new Error(`云端没有找到项目会话: ${projectName}`);
  const selected = args.all ? sessions : args.session ? sessions.filter((item) => item.id === args.session) : [await chooseSession(sessions, "选择要删除的云端备份")];
  if (!selected.length) throw new Error(`云端没有找到会话: ${args.session}`);

  const rl = readline.createInterface({ input, output });
  try {
    await confirmDangerWithReadline(rl, `即将删除 ${selected.length} 个云端备份。此操作不删除本地会话。`);
  } finally {
    rl.close();
  }

  for (const session of selected) await deleteRemoteSession(config, projectName, session.id);
  await removeRemoteSessionsFromManifest(config, projectName, selected.map((session) => session.id));
  console.log(`删除完成: ${selected.length} 个云端备份`);
}

async function confirmDangerWithReadline(rl, message) {
  console.log(message);
  const answer = await rl.question("输入 删除 确认: ");
  if (answer.trim() !== "删除") throw new Error("已取消。");
}

function resolveProjectPath(project) {
  return path.resolve(project || process.cwd());
}

function projectNameFromPath(projectPath) {
  return sanitizeName(path.basename(projectPath) || "project");
}

function resolveAgentDbPath(args, dataSourceName = resolveDataSource(args)) {
  if (args.db) return path.resolve(args.db);
  const source = dataSourceDefinition(dataSourceName);
  if (args[source.homeArg]) return path.join(path.resolve(args[source.homeArg]), "data", source.dbName);
  if (args.home) return path.join(path.resolve(args.home), "data", source.dbName);
  if (process.env[source.dbEnv] && path.isAbsolute(process.env[source.dbEnv])) return process.env[source.dbEnv];
  if (process.env[source.homeEnv]) return path.join(process.env[source.homeEnv], "data", source.dbName);
  const commandPath = resolveDbPathFromCommand(source);
  if (commandPath) return commandPath;
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdgData, source.dataDirName, source.dbName);
}

function resolveDbPathFromCommand(source) {
  if (!source.dbPathCommand) return null;
  const [command, ...args] = source.dbPathCommand;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 2000,
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout) return null;
  const value = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  return value && path.isAbsolute(value) ? value : null;
}

function resolveProject(projectPath, dataSourceName = DEFAULT_DATA_SOURCE) {
  const source = dataSourceDefinition(dataSourceName);
  if (source.projectIdStrategy === "opencode") return resolveOpenCodeProject(projectPath);
  const gitDir = resolveMainGitDir(projectPath);
  if (gitDir) {
    const idFile = path.join(gitDir, source.gitProjectIdFile);
    return { id: readOrCreateId(idFile), worktree: projectPath, vcs: "git" };
  }
  const idFile = path.join(projectPath, source.projectIdFile);
  return { id: readOrCreateId(idFile), worktree: projectPath, vcs: null };
}

function resolveOpenCodeProject(projectPath) {
  const worktree = path.resolve(projectPath);
  const gitRoot = findGitRoot(worktree);
  const rootCommit = gitRoot ? readGitRootCommit(gitRoot) : null;
  if (rootCommit) return { id: rootCommit, worktree, vcs: "git" };
  return { id: sha1Hex(worktree), worktree, vcs: null };
}

function findGitRoot(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readGitRootCommit(gitRoot) {
  const result = spawnSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
    cwd: gitRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 2000,
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout) return null;
  return result.stdout.trim().split(/\s+/)[0] || null;
}

function sha1Hex(value) {
  return createHash("sha1").update(value).digest("hex");
}

function resolveMainGitDir(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    const candidate = path.join(dir, ".git");
    if (fs.existsSync(candidate)) {
      const stat = fs.statSync(candidate);
      if (stat.isDirectory()) return candidate;
      const content = fs.readFileSync(candidate, "utf8").trim();
      const match = content.match(/^gitdir:\s*(.+)$/);
      if (!match) return null;
      return path.resolve(path.dirname(candidate), match[1], "../..");
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readOrCreateId(file) {
  if (fs.existsSync(file)) {
    const value = fs.readFileSync(file, "utf8").trim();
    if (value) return value;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const value = cryptoRandomId();
  fs.writeFileSync(file, value);
  return value;
}

function cryptoRandomId() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function openAgentDb(args, dataSourceName = resolveDataSource(args)) {
  const dbPath = resolveAgentDbPath(args, dataSourceName);
  if (!fs.existsSync(dbPath)) throw new Error(`找不到 ${dataSourceLabel(dataSourceName)} 数据库: ${dbPath}`);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function findLocalSessions(db, projectPath) {
  ensureTable(db, "session");
  const rows = db
    .prepare("SELECT id, title, directory, project_id, parent_id, time_created, time_updated FROM session ORDER BY time_updated DESC")
    .all();
  return rows
    .filter((row) => samePath(row.directory, projectPath) && row.parent_id === null)
    .map((row) => ({
      id: row.id,
      title: row.title,
      directory: row.directory,
      projectId: row.project_id,
      created: row.time_created,
      updated: row.time_updated,
    }));
}

function createBundle(db, input) {
  const sessionRows = selectRows(db, "session", "id = ?", [input.sessionId]);
  if (!sessionRows.length) throw new Error(`未找到会话: ${input.sessionId}`);
  const session = sessionRows[0];
  const projectRows = selectRows(db, "project", "id = ?", [session.project_id]);
  const tables = {};

  for (const table of PROJECT_TABLES) {
    if (table === "project") tables[table] = projectRows;
    if (table === "permission") tables[table] = selectRows(db, table, "project_id = ?", [session.project_id]);
  }

  for (const table of SESSION_TABLES) {
    if (table === "session") tables[table] = sessionRows;
    else if (table === "event_sequence") tables[table] = selectRows(db, table, "aggregate_id = ?", [input.sessionId]);
    else if (table === "event") tables[table] = selectRows(db, table, "aggregate_id = ?", [input.sessionId]);
    else if (hasColumn(db, table, "session_id")) tables[table] = selectRows(db, table, "session_id = ?", [input.sessionId]);
    else tables[table] = [];
  }

  return {
    version: 1,
    tool: APP_NAME,
    toolVersion: PACKAGE_VERSION,
    createdAt: new Date().toISOString(),
    source: {
      dbPath: input.dbPath,
      dataDir: input.dataDir,
      dataSource: input.dataSource || DEFAULT_DATA_SOURCE,
      projectPath: input.projectPath,
      projectName: input.projectName,
    },
    session: {
      id: session.id,
      title: session.title,
      directory: session.directory,
      projectId: session.project_id,
      created: session.time_created,
      updated: session.time_updated,
    },
    tables,
    files: collectSessionFiles(input.dataDir, input.sessionId),
  };
}

function restoreBundle(db, bundle, input) {
  validateBundle(bundle);
  const tables = bundle.tables || {};
  const sessionRows = cloneRows(tables.session || []);
  if (!sessionRows.length) throw new Error("备份包缺少 session 数据。");

  const targetProject = resolveProject(input.targetProjectPath, input.dataSource || bundle.source?.dataSource || DEFAULT_DATA_SOURCE);
  const session = sessionRows[0];
  const projectRows = cloneRows(tables.project || []);
  const project = projectRows[0] || {
    id: targetProject.id,
    worktree: input.targetProjectPath,
    vcs: targetProject.vcs,
    name: path.basename(input.targetProjectPath),
    time_created: Date.now(),
    time_updated: Date.now(),
    sandboxes: "[]",
  };

  const sourceProjectId = session.project_id;
  project.id = targetProject.id;
  project.worktree = input.targetProjectPath;
  project.vcs = targetProject.vcs;
  if ("name" in project && !project.name) project.name = path.basename(input.targetProjectPath);
  session.directory = input.targetProjectPath;
  session.project_id = targetProject.id;

  const permissions = cloneRows(tables.permission || []).map((row) => ({ ...row, project_id: targetProject.id }));
  for (const row of sessionRows) {
    if (row.project_id === sourceProjectId) row.project_id = targetProject.id;
    if (row.id === session.id) row.directory = input.targetProjectPath;
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    upsertRows(db, "project", [project], "IGNORE");
    upsertRows(db, "permission", permissions);
    upsertRows(db, "session", [session]);

    deleteSessionRows(db, "task_event", session.id);
    for (const table of ["message", "part", "todo", "actor_registry", "task", "workflow_run", "session_share"]) {
      upsertRows(db, table, cloneRows(tables[table] || []));
    }
    upsertRows(db, "task_event", cloneRows(tables.task_event || []).map((row) => ({ ...row, id: null })));

    upsertRows(db, "event_sequence", cloneRows(tables.event_sequence || []));
    upsertRows(db, "event", cloneRows(tables.event || []));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  restoreSessionFiles(input.dataDir, bundle.files || []);
}

function validateBundle(bundle) {
  if (!bundle || bundle.tool !== APP_NAME || bundle.version !== 1) {
    throw new Error("备份包格式不受支持。");
  }
}

function selectRows(db, table, where, values) {
  if (!tableExists(db, table)) return [];
  return db.prepare(`SELECT * FROM ${quoteIdent(table)} WHERE ${where}`).all(...values);
}

function upsertRows(db, table, rows, conflict = "REPLACE") {
  if (!rows.length || !tableExists(db, table)) return;
  const columns = tableColumns(db, table);
  const available = rows.map((row) => filterColumns(row, columns));
  const insertColumns = columns.filter((column) => available.some((row) => Object.prototype.hasOwnProperty.call(row, column)));
  if (!insertColumns.length) return;

  const placeholders = insertColumns.map(() => "?").join(", ");
  const sql = `INSERT OR ${conflict} INTO ${quoteIdent(table)} (${insertColumns.map(quoteIdent).join(", ")}) VALUES (${placeholders})`;
  const statement = db.prepare(sql);
  for (const row of available) statement.run(...insertColumns.map((column) => row[column] ?? null));
}

function deleteSessionRows(db, table, sessionId) {
  if (!tableExists(db, table) || !hasColumn(db, table, "session_id")) return;
  db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE session_id = ?`).run(sessionId);
}

function filterColumns(row, columns) {
  const result = {};
  for (const column of columns) {
    if (Object.prototype.hasOwnProperty.call(row, column)) result[column] = row[column];
  }
  return result;
}

function cloneRows(rows) {
  return rows.map((row) => ({ ...row }));
}

function tableExists(db, table) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
}

function ensureTable(db, table) {
  if (!tableExists(db, table)) throw new Error(`数据库缺少表: ${table}`);
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((row) => row.name);
}

function hasColumn(db, table, column) {
  return tableExists(db, table) && tableColumns(db, table).includes(column);
}

function quoteIdent(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function collectSessionFiles(dataDir, sessionId) {
  const roots = [
    path.join(dataDir, "memory", "sessions", sessionId),
    path.join(dataDir, "session", sessionId),
    path.join(dataDir, "sessions", sessionId),
  ];
  const files = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const file of walkFiles(root)) {
      files.push({
        path: toPortablePath(path.relative(dataDir, file)),
        encoding: "base64",
        data: fs.readFileSync(file).toString("base64"),
      });
    }
  }
  return files;
}

function restoreSessionFiles(dataDir, files) {
  for (const file of files) {
    const target = path.resolve(dataDir, fromPortablePath(file.path));
    const dataRoot = path.resolve(dataDir);
    if (!target.startsWith(dataRoot + path.sep) && target !== dataRoot) {
      throw new Error(`备份包包含非法文件路径: ${file.path}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(file.data, file.encoding || "base64"));
  }
}

function walkFiles(root) {
  const result = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) result.push(...walkFiles(full));
    if (entry.isFile()) result.push(full);
  }
  return result;
}

function toSessionSummary(bundle) {
  return {
    id: bundle.session.id,
    title: bundle.session.title,
    directory: bundle.session.directory,
    projectId: bundle.session.projectId,
    created: bundle.session.created,
    updated: bundle.session.updated,
    backedUpAt: bundle.createdAt,
  };
}

function mergeSessionSummaries(manifest, sessions) {
  const map = new Map();
  for (const item of manifest?.sessions || []) map.set(item.id, item);
  for (const item of sessions) map.set(item.id, item);
  return [...map.values()].sort((a, b) => Number(b.updated || 0) - Number(a.updated || 0));
}

async function chooseSession(sessions, title) {
  if (sessions.length === 1) return sessions[0];
  const rl = readline.createInterface({ input, output });
  try {
    return await chooseSessionWithReadline(rl, sessions, title);
  } finally {
    rl.close();
  }
}

async function chooseSessionWithReadline(rl, sessions, title) {
  if (sessions.length === 1) return sessions[0];
  printSessions(sessions, title);
  const answer = await rl.question("输入序号或会话 ID: ");
  const byIndex = Number(answer);
  if (Number.isInteger(byIndex) && byIndex >= 1 && byIndex <= sessions.length) return sessions[byIndex - 1];
  const byId = sessions.find((item) => item.id === answer.trim());
  if (byId) return byId;
  throw new Error("选择无效。");
}

function printSessions(sessions, title) {
  console.log(title);
  if (!sessions.length) {
    console.log("  没有会话");
    return;
  }
  sessions.forEach((session, index) => {
    const updated = session.updated ? new Date(Number(session.updated)).toLocaleString() : "-";
    console.log(`${String(index + 1).padStart(2, " ")}. ${session.id}  ${session.title || "(无标题)"}  ${updated}`);
  });
}

async function readConfig() {
  const file = configFile();
  if (!fs.existsSync(file)) throw new Error("还没有配置 WebDAV。请先运行 sync-agent login。");
  return JSON.parse(await fsp.readFile(file, "utf8"));
}

async function writeConfig(config) {
  const file = configFile();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(config, null, 2), { mode: 0o600 });
}

function readSettingsSync() {
  const file = settingsFile();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

async function writeSettings(settings) {
  const file = settingsFile();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function configFile() {
  return path.join(appConfigDir(), "config.json");
}

function settingsFile() {
  return path.join(appConfigDir(), "settings.json");
}

function appConfigDir() {
  if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), APP_NAME);
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", APP_NAME);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), APP_NAME);
}

function resolveDataSource(args = {}, settings = readSettingsSync()) {
  return normalizeDataSource(args.source || args.agent || settings.dataSource || DEFAULT_DATA_SOURCE);
}

function normalizeDataSource(value) {
  const key = String(value || DEFAULT_DATA_SOURCE).toLowerCase();
  if (!DATA_SOURCES[key]) throw new Error(`不支持的数据源: ${value}。可选: ${Object.keys(DATA_SOURCES).join(", ")}`);
  return key;
}

function dataSourceDefinition(value) {
  return DATA_SOURCES[normalizeDataSource(value)];
}

function dataSourceLabel(value) {
  return dataSourceDefinition(value).label;
}

function dataSourceOptions() {
  return Object.values(DATA_SOURCES);
}

async function questionPassword(rl, prompt) {
  const muted = output.write;
  output.write = (chunk, encoding, callback) => {
    if (typeof chunk === "string" && chunk.includes(prompt)) return muted.call(output, chunk, encoding, callback);
    return true;
  };
  try {
    const value = await rl.question(prompt);
    output.write = muted;
    console.log("");
    return value;
  } finally {
    output.write = muted;
  }
}

async function ensureRemoteBase(config) {
  await ensureRemoteDirectory(config, ROOT_DIR, { parentMayAlreadyExist: true });
  await ensureRemoteDirectory(config, remoteUserDir(config));
}

async function ensureRemoteProject(config, projectName) {
  await ensureRemoteBase(config);
  await ensureRemoteDirectory(config, remoteProjectDir(config, projectName));
}

async function readRemoteManifest(config, projectName) {
  try {
    return await getJson(config, projectManifestPath(config, projectName));
  } catch {
    return { sessions: [] };
  }
}

async function listRemoteSessions(config, projectName) {
  const manifest = await readRemoteManifest(config, projectName);
  if (manifest.sessions?.length) return manifest.sessions;
  const names = await propfind(config, remoteProjectDir(config, projectName));
  return names
    .filter((name) => name.endsWith(".json") && name !== "manifest.json")
    .map((name) => ({ id: name.replace(/\.json$/, ""), title: "" }));
}

function projectManifestPath(config, projectName) {
  return `${remoteProjectDir(config, projectName)}/manifest.json`;
}

function sessionRemotePath(config, projectName, sessionId) {
  return `${remoteProjectDir(config, projectName)}/${sessionId}.json`;
}

function remoteUserDir(config) {
  return `${ROOT_DIR}/${config.username}`;
}

function remoteProjectDir(config, projectName) {
  return `${remoteUserDir(config)}/${projectName}`;
}

async function putJson(config, remotePath, value) {
  await request(config, remotePath, {
    method: "PUT",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(value, null, 2),
  });
}

async function deleteRemoteSession(config, projectName, sessionId) {
  await deleteRemotePath(config, sessionRemotePath(config, projectName, sessionId));
}

async function removeRemoteSessionsFromManifest(config, projectName, sessionIds) {
  const deleted = new Set(sessionIds);
  const manifest = await readRemoteManifest(config, projectName);
  const sessions = (manifest.sessions || []).filter((session) => !deleted.has(session.id));
  await putJson(config, projectManifestPath(config, projectName), {
    version: 1,
    tool: APP_NAME,
    updatedAt: new Date().toISOString(),
    projectName,
    sessions,
  });
}

async function deleteRemotePath(config, remotePath) {
  await request(config, remotePath, { method: "DELETE" }, [200, 202, 204, 404]);
}

async function getJson(config, remotePath) {
  const response = await request(config, remotePath, { method: "GET" });
  return response.json();
}

async function mkcol(config, remotePath) {
  const response = await request(config, remotePath, { method: "MKCOL" }, [201, 405]);
  return response;
}

async function ensureRemoteDirectory(config, remotePath, options = {}) {
  const response = await request(config, remotePath, { method: "MKCOL" }, [201, 405, 401]);
  if (response.status === 201 || response.status === 405) return;
  if (response.status === 401 && options.parentMayAlreadyExist) return;
  if (response.status === 401 && (await canWriteInsideDirectory(config, remotePath))) return;
  throw new Error(`WebDAV 目录不可用: /${remotePath}`);
}

async function canWriteInsideDirectory(config, remotePath) {
  const probePath = `${remotePath}/__sync_agent_probe_${Date.now()}__`;
  const created = await request(config, probePath, { method: "MKCOL" }, [201, 405, 401]).catch(() => null);
  if (!created || created.status === 401) return false;
  await request(config, `${probePath}/`, { method: "DELETE" }, [200, 204, 404]).catch(() => null);
  return true;
}

async function propfind(config, remotePath) {
  const response = await request(
    config,
    remotePath,
    {
      method: "PROPFIND",
      headers: { Depth: "1" },
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
    },
    [207, 404],
  );
  if (response.status === 404) return [];
  const text = await response.text();
  const base = new URL(joinUrl(config.url, remotePath)).pathname;
  return [...text.matchAll(/<[^:>]*:?href>(.*?)<\/[^:>]*:?href>/gi)]
    .map((match) => decodeXml(match[1]))
    .map((href) => {
      try {
        return decodeURIComponent(new URL(href, config.url).pathname);
      } catch {
        return decodeURIComponent(href);
      }
    })
    .filter((href) => href !== base && href !== `${base}/`)
    .map((href) => href.replace(/\/$/, "").split("/").pop())
    .filter(Boolean);
}

async function request(config, remotePath, init, okStatuses = []) {
  const url = joinUrl(config.url, remotePath);
  let authEncoding = "utf8";
  let response = await fetchWithBasicAuth(url, init, config, authEncoding);
  if (response.status === 401 && canEncodeBasicLatin1(config)) {
    const utf8Auth = basicAuthHeader(config, "utf8");
    const latin1Auth = basicAuthHeader(config, "latin1");
    if (utf8Auth !== latin1Auth) {
      authEncoding = "latin1";
      response = await fetchWithBasicAuth(url, init, config, authEncoding);
    }
  }
  const ok = okStatuses.length ? okStatuses.includes(response.status) : response.ok;
  if (!ok) {
    const body = await response.text().catch(() => "");
    const auth = response.headers.get("www-authenticate");
    const details = [
      `WebDAV 请求失败: ${init.method} ${url} -> ${response.status} ${response.statusText}`,
      auth ? `认证方式: ${auth}` : "",
      response.status === 401 ? `凭据检查: 用户名 ${config.username}，密码长度 ${Array.from(config.password).length}，编码 ${authEncoding}` : "",
      body ? body.slice(0, 500) : "",
    ].filter(Boolean);
    throw new Error(details.join("\n"));
  }
  return response;
}

async function fetchWithBasicAuth(url, init, config, encoding) {
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", basicAuthHeader(config, encoding));
  return fetch(url, { ...init, headers });
}

function basicAuthHeader(config, encoding) {
  return `Basic ${Buffer.from(`${config.username}:${config.password}`, encoding).toString("base64")}`;
}

function canEncodeBasicLatin1(config) {
  const value = `${config.username}:${config.password}`;
  return Buffer.from(value, "latin1").toString("latin1") === value;
}

function joinUrl(base, remotePath) {
  return `${trimSlash(base)}/${remotePath.split("/").map(encodeSegment).join("/")}`;
}

function encodeSegment(value) {
  return encodeURIComponent(String(value));
}

function sanitizeName(value) {
  return String(value).trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").slice(0, 120) || "project";
}

function samePath(a, b) {
  const left = path.resolve(a || "");
  const right = path.resolve(b || "");
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function trimSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function toPortablePath(value) {
  return value.split(path.sep).join("/");
}

function fromPortablePath(value) {
  return String(value).split("/").join(path.sep);
}

function decodeXml(value) {
  return value.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'");
}
