# 冒险与挖矿 · 实服真规则 PvP 模拟器

严格按测试服实测验证通过的规则构建，支持 **命令行 CLI** 与 **本地网页端（无需外网/无需额外前端依赖）**。

## 已对齐的实服核心规则

1. **同名 20 级符文可叠加**：支持 `5× 同名符文`、`3+2` 等任意组合（如 `3×防王 + 2×先王衰弱`）。
2. **合体技优先个人技判定**：合体技排在个人主动技之前，不会被个人 >100% 主动技概率池截断。
3. **封印严格大于与敌方回合计数**：`seal_cond1` 使用严格 `>` 判定（如 `>7%` 不会封印 `7%` 技能）；`seal_turn` 按敌方每次行动递减 1。
4. **GM 新增复合技与结算顺序**：完整执行 `gm_combo_effects`（先段伤害后的二段纯粹/按前段伤害吸血）、`gm_after_attack_total_heal_percent` 战后回血、`reply_after_attack` 及被动转化属性优先于符文加成。
5. **双成长档位切换**：
   - `max`：100 级 + 满觉醒（理论满配天花板，约 7,300 万战力）。
   - `server30`：主角 100 级 8 觉 + 佣兵 30 级 5 觉（对齐当前测试服 `测试09` 及好友实战面板，约 2,700 万战力）。
6. **实服获取上限校验**：自动检测 `雅典娜(22000007)`、`波塞冬(22000014)` 等唯一/限数佣兵上阵人数是否违规。

## 测试服 Battle V2 天赋

测试服 Creator 3.8.8 新增了按阵型保存的 Battle V2 天赋。测试服助手现在能只读查询 F1~F5 及扩展阵型的天赋配点，并使用客户端原生协议校验器核对规则版本、点数池、等级表、请求编号和成员快照。助手内的「读取天赋」入口只查询，不保存或重置配点；阵型快照 JSON 会附带完整天赋读取结果，PNG 元数据保留规则版本、点数池与等级表。

Python 入口现已接入完整 Battle V2 战斗内核。任一方阵容 JSON 含 `battle_v2_talents` 时，双方均使用离线固定版本的客户端原生模块，执行全部 51 个天赋及其伤害、治疗、护盾、锁血、状态和概率修正；无天赋的一方按 0 点处理。双方都没有此字段时，继续使用原有 Lua 引擎。声明空 `ranks: {}` 可进行同一 Battle V2 引擎内的无天赋对照。

天赋输入会严格校验规则版本、节点、整数等级、前置投入、终极/精通/合修互斥，以及按当前 30 名佣兵流派计算的点数池。错误配点会报错，不会悄悄忽略。网页端可切换 Battle V2、查看和修改全部节点；JSON 和阵容 PNG 元数据均保留配点。网页更换佣兵后会清空天赋，避免沿用失效的成员快照。

运行 Battle V2 需要 **Node.js 18+**，不需要连接助手或游戏。原生模块来源、SHA-256 和提取方法见 `native/battle_v2_manifest.json` 与 `sync_battle_v2_native.mjs`；只固定公开客户端的纯战斗模块。规则版本相同也可能有数值热更，更新时需同时刷新模块和目录并重跑回归。

当前 F2 已保存为 `examples/current_f2_battle_v2.json`，CLI 和网页预设名为 `current_f2_battle_v2`：2026-12-04 只读快照，回复系 29 点池 + 通用 1 点池，共投入 30 点，保留原有成员、符文、面板与天赋。该实机快照有重复织女，旧版获取上限校验仍会显示警告；保留该记录用于复现，不作为新阵容合规证明。模拟对手使用已有预设的快照，未声明的对手天赋按 0 点计算；本地结果不代表当前实机胜率，也不复现服务端随机数序列。

```powershell
python sim.py info current_f2_battle_v2 --mode server30
python sim.py vs current_f2_battle_v2 friend_3YPN0 --mode server30 -n 1000
python sim.py trace current_f2_battle_v2 friend_3YPN0 --mode server30
python sim.py export current_f2_battle_v2 --mode server30
python sim.py check
```

`sim.py check` 同时运行当前 Battle V2 接入测试和历史面板回归。历史 7 组四维使用已验证时的 2026-11-25 词库夹具，避免 `live_sync.mjs` 的后续技能/成长更新改变历史输入；当前 F2 测试使用当前词库。这不证明旧面板在今天的实服仍然相同。详细验证记录见 `BATTLE_V2_VALIDATION.md`。

## 文件说明

* `engine.py`：核心 Lua/Python 战斗模拟与阵容解析引擎（默认从 `F:\codex1\tmp\test-server-pvp` 读取游戏表，可用环境变量 `PVP_DATA_DIR` 覆盖）
* `presets.json`：内置 12 套预设阵容（`my_best_balanced`、`my_best_speed`、`codex_original`、9 位实服强好友）
* `sim.py`：命令行工具（支持 `presets`、`find`、`info`、`vs`、`bench`、`trace`）
* `web_ui.py` + `index.html`：本地交互式可视化网页模拟器
* `test_sim.py`：规则与接口自动化测试

## 快速使用

### 1. 打开网页可视化模拟器
```powershell
cd f:\antigra\pvp-simulator
python web_ui.py
```
浏览器打开 `http://127.0.0.1:18080/`，即可直接选预设、换站位/洗练/符文/武器、切 `满配/实服档`、跑对称胜率、跑全预设基准、看单局逐回合战报或导入导出 JSON。

### 2. 命令行测试示例
```powershell
cd f:\antigra\pvp-simulator

# 列出内置预设
python sim.py presets

# 查看主推阵容在实服档（Lv30 5觉）的面板、合体技与技能池
python sim.py info my_best_balanced --mode server30

# 两套阵容对称模拟 1000 场（500 先手侧 + 500 后手侧）
python sim.py vs my_best_balanced friend_GE0Z2 -n 500

# 查看单局逐回合详细战报
python sim.py trace my_best_balanced friend_GE0Z2 --seed 20261125

# 用主推阵容跑全部 12 个预设基准
python sim.py bench my_best_balanced -n 300

# 搜索佣兵/符文/武器 ID
python sim.py find 大魔王
```
