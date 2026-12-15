# Game.SkillFlow.QuickStart

Game.SkillFlow 的最小可运行示例（控制台程序）。它演示技能流程的完整生命周期：组装配置与上下文、`Enter` 启动、按固定时间步 `Tick` 推进、`Exit` 释放订阅。

## 运行

在本目录执行：

```sh
dotnet run
```

全部示例成功时进程返回 `0`，否则返回 `1`。

## 示例内容

| 示例 | 覆盖的节点 / 契约 | 说明 |
| --- | --- | --- |
| QuickStart | `Sequence`、`Action`、`AbilityEffect`、`ISkillActionHost`、`EffectHandlerRegistry` | 先执行宿主动作，再把效果载荷交给外部注册的处理器 |
| ThreePulseChannel | `Loop`、`WaitEvent`、`Switch`、`ISkillEventSource` | 三段连发，每次等待命中事件，再按黑板 `hit_quality` 选择普通命中 / 暴击 / 默认分支 |
| 触发器配置 | `TriggerConfig` | 核心只保存稳定 `TriggerTypeId` 与不透明 `PayloadJson`，解析与运行由接入方负责 |

## 时间驱动

解释器不读取系统时钟，`SkillFlowInterpreter.Tick(execution, deltaSeconds)` 的时间增量由调用方按秒传入 `float`。示例使用固定步长 `0.05f` 循环推进，仅在控制台程序里为了跑完整个流程；真实游戏中应在游戏更新循环中持续调用 `Tick`，不要在单次调用里循环推进。

## 事件与订阅

`DeterministicEventSource` 是进程内同步事件源实现：`Subscribe` 返回可 `Dispose` 的句柄，`Publish` 在发布点同步调用回调。流程结束或被取消时必须调用 `SkillFlowInterpreter.Exit`，由解释器释放尚未清理的订阅，避免残留回调。

未注入事件源时，`WaitEvent` 退化为轮询黑板中同名布尔信号，方便 headless 或旧调用方复用同一份配置。
