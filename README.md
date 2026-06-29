# sync-agent

通过 WebDAV 在两台电脑之间同步本地 agent 会话的终端交互工具，当前支持 MiMo Code 和 opencode。

## 使用

```bash
npm install -g .
sync-agent
```

运行后会进入终端菜单，可以在里面完成：

- 配置 WebDAV 地址、用户名、密码
- 设置数据源：MiMo Code 或 opencode
- 选择本地项目目录
- 查看该项目的本地会话
- 备份单个会话或全部会话
- 查看云端已备份会话
- 恢复云端会话到当前电脑
- 删除一个或全部云端备份

默认界面是全屏终端 UI，支持方向键、回车和鼠标点击。`q` 可以退出。
如果在管道或非交互终端中运行，会自动回退到普通文本菜单。

远端目录结构：

```text
sync-agent/
  <用户名>/
    <项目名>/
      manifest.json
      <sessionId>.json
```

默认数据源是 MiMo Code。可以在交互菜单里的“设置数据源”切换为 opencode，也可以启动时用参数指定：

```bash
sync-agent --source mimocode
sync-agent --source opencode
```

MiMo Code 默认读取 `MIMOCODE_HOME`，未设置时读取 `~/.local/share/mimocode/mimocode.db`。
opencode 会优先读取 `opencode db path` 的结果；如果读取失败，会读取 `OPENCODE_HOME`，再回退到 `~/.local/share/opencode/opencode.db`。
如果使用了自定义数据目录，也可以显式传入：

```bash
sync-agent --source mimocode --mimo-home /absolute/path/to/MIMOCODE_HOME
sync-agent --source opencode --opencode-home /absolute/path/to/OPENCODE_HOME
sync-agent --source opencode --db /absolute/path/to/opencode.db
```

通过菜单切换的数据源会保存到本机设置；命令行里的 `--source` 只影响本次运行。

## 兼容命令

默认推荐直接运行 `sync-agent` 使用交互菜单。下面这些命令保留给调试或脚本化场景：

- `login`: 配置 WebDAV 地址、用户名、密码，并创建 `sync-agent/<用户名>` 目录。
- `status`: 查看当前配置和数据库位置。
- `local`: 列出某个项目的本地会话。
- `remote`: 列出某个项目已经备份到云端的会话。
- `backup`: 备份单个会话或全部会话。
- `restore`: 恢复云端会话到当前电脑的本地数据库。
- `delete`: 删除单个或全部云端备份，删除前需要输入“删除”二次确认。

这些命令都支持 `--source mimocode|opencode`。例如：

```bash
sync-agent local --source opencode --project /path/to/project
sync-agent backup --source opencode --project /path/to/project --all
sync-agent restore --source opencode --project /path/to/project --session <ID>
sync-agent delete --source opencode --project /path/to/project --session <ID>
```

恢复会使用 SQLite 主键合并数据，只写入备份包内对应会话，不覆盖其他本地会话。

## 更新全局命令

本地代码更新后，在项目目录重新执行：

```bash
npm install -g .
```
