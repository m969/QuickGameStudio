using System;
using System.Collections.Generic;
using ECS;
using NetGame.Combat;
using NetGame.SkillFlow;

namespace Game.SkillFlow.QuickStart
{
    /// <summary>
    /// Game.SkillFlow 的最小可运行示例（float 时间步版本）。
    ///
    /// <para>
    /// 本例演示三种典型接入方式：
    /// 1) 动作节点 + 外部注册的效果处理器协同执行；
    /// 2) Loop / WaitEvent / Switch 组合出的“多段连发 + 命中分支”流程；
    /// 3) 触发器配置只承载稳定 ID 与不透明负载，解析权在接入方。
    /// </para>
    ///
    /// <para>
    /// 时间驱动说明：解释器不读取系统时钟，全部时间来自调用方传入的秒级 <see cref="float"/> 增量，
    /// 因此本示例用固定步长 <see cref="StepSeconds"/> 循环调用 <see cref="SkillFlowInterpreter.Tick"/>。
    /// </para>
    /// </summary>
    internal static class Program
    {
        /// <summary>示例效果类型标识，用于把效果载荷路由到接入方处理器。</summary>
        private const string EffectTypeId = "sample.message";

        /// <summary>示例命中事件键，供 WaitEvent 节点等待。</summary>
        private const string ProjectileHitEvent = "projectile.hit";

        /// <summary>固定时间步长（秒）：由调用方决定，解释器不自行计时。</summary>
        private const float StepSeconds = 0.05f;

        /// <summary>
        /// 程序入口：依次运行两个流程示例并打印配置示例，全部成功时返回 0。
        /// </summary>
        private static int Main()
        {
            var effectHandlers = new EffectHandlerRegistry();
            // 具体效果类型和处理器由接入的游戏注册，SkillFlow 只提供通用扩展接口。
            effectHandlers.Register(EffectTypeId, new MessageEffectHandler());

            var quickStartExecution = CreateExecution(
                CreateQuickStartConfig(),
                effectHandlers,
                new ConsoleActionHost());
            var quickStartResult = RunToCompletion(quickStartExecution);
            Console.WriteLine($"QuickStart finished with {quickStartResult.Status}.");

            var eventSource = new DeterministicEventSource();
            var channelExecution = CreateExecution(
                CreateChannelConfig(),
                effectHandlers,
                new ConsoleActionHost(),
                eventSource);
            var channelResult = RunToCompletion(channelExecution, eventSource, ProjectileHitEvent);
            Console.WriteLine($"Channel example finished with {channelResult.Status}.");

            var extensionTrigger = CreateExtensionTriggerConfig();
            Console.WriteLine(
                $"Configured extension trigger {extensionTrigger.TriggerTypeId} (payload v{extensionTrigger.PayloadVersion}).");

            return quickStartResult.Status == NodeStatus.Success &&
                   channelResult.Status == NodeStatus.Success &&
                   extensionTrigger.Enabled
                ? 0
                : 1;
        }

        /// <summary>
        /// 触发器配置示例：核心只保存稳定 ID 与不透明负载，负载结构与版本由处理器自行维护。
        /// </summary>
        private static TriggerConfig CreateExtensionTriggerConfig()
        {
            return new TriggerConfig
            {
                TriggerTypeId = "com.example.trigger.on-cast",
                Enabled = true,
                PayloadVersion = 1,
                PayloadJson = "{\"windowTicks\":3}",
            };
        }

        /// <summary>
        /// 流程示例一：先执行宿主动作，再通过外部注册表分发配置的 Effect。
        /// </summary>
        private static SkillFlowConfig CreateQuickStartConfig()
        {
            return new SkillFlowConfig
            {
                SkillId = 10001,
                Name = "QuickStart",
                Root = SkillFlowNodes.Sequence(
                    SkillFlowNodes.Action("announce"),
                    SkillFlowNodes.AbilityEffect(new MessageEffect
                    {
                        EffectTypeId = EffectTypeId,
                        Enabled = true,
                        Message = "Hello from an external Effect handler.",
                    })),
            };
        }

        /// <summary>
        /// “三段式连发”示例：Loop 重复发射三次，每次通过 WaitEvent 等待命中事件，
        /// 再由 Switch 区分普通命中、暴击和默认的未命中分支。
        /// </summary>
        private static SkillFlowConfig CreateChannelConfig()
        {
            return new SkillFlowConfig
            {
                SkillId = 10002,
                Name = "ThreePulseChannel",
                Root = SkillFlowNodes.Sequence(
                    SkillFlowNodes.Action("begin_channel"),
                    // 循环体每次等待命中事件，再根据命中结果选择对应分支。
                    SkillFlowNodes.Loop(
                        3,
                        SkillFlowNodes.Sequence(
                            SkillFlowNodes.Action("launch_pulse"),
                            SkillFlowNodes.WaitEvent(ProjectileHitEvent),
                            // hit_quality 为 0/1 时匹配对应分支；其他值走默认的未命中分支。
                            SkillFlowNodes.Switch(
                                "hit_quality",
                                defaultBranch: SkillFlowNodes.Action("resolve_missed_hit"),
                                cases: new[]
                                {
                                    (0, SkillFlowNodes.Action("resolve_normal_hit")),
                                    (1, SkillFlowNodes.Action("resolve_critical_hit")),
                                }))),
                    SkillFlowNodes.Action("finish_channel")),
            };
        }

        /// <summary>
        /// 组装一次执行：配置 + 上下文（黑板、施法者、效果宿主）+ 动作宿主。
        /// 每次运行中的技能都应创建独立实例，避免多次执行之间共享状态。
        /// </summary>
        /// <param name="config">技能流程配置。</param>
        /// <param name="effectHandlers">效果处理器注册表，作为上下文的 EffectHost 注入。</param>
        /// <param name="actionHost">原子动作宿主。</param>
        /// <param name="eventSource">可选事件源；不注入时 WaitEvent 退化为轮询黑板布尔信号。</param>
        private static SkillExecuteComponent CreateExecution(
            SkillFlowConfig config,
            EffectHandlerRegistry effectHandlers,
            ISkillActionHost actionHost,
            ISkillEventSource? eventSource = null)
        {
            var context = new SkillFlowContext
            {
                ExecutionId = config.SkillId,
                SkillId = config.SkillId,
                Caster = new EcsEntity(),
                PrimaryTarget = new EcsEntity(),
                EffectHost = effectHandlers,
            };
            if (eventSource != null)
            {
                context.EventSource = eventSource;
            }

            return new SkillExecuteComponent
            {
                Config = config,
                Context = context,
                ActionHost = actionHost,
            };
        }

        /// <summary>
        /// 用固定步长把流程推到终态。
        /// 真实游戏中应在游戏更新循环里持续调用 Tick，这里仅为了在一次控制台运行中演示完整生命周期。
        /// </summary>
        /// <param name="execution">执行组件。</param>
        /// <param name="eventSource">可选事件源；提供时每个时间步之后发布一次事件。</param>
        /// <param name="eventKey">要发布的事件键。</param>
        /// <returns>流程的最终结果。</returns>
        private static NodeResult RunToCompletion(
            SkillExecuteComponent execution,
            DeterministicEventSource? eventSource = null,
            string eventKey = "")
        {
            var result = NodeResult.Failure("execution did not start");
            try
            {
                result = SkillFlowInterpreter.Enter(execution);
                while (result.Status == NodeStatus.Running)
                {
                    result = SkillFlowInterpreter.Tick(execution, StepSeconds);
                    // 在固定步长驱动中发布事件，确保示例回调按确定性顺序执行。
                    eventSource?.Publish(eventKey);
                }
                return result;
            }
            finally
            {
                // 退出流程时释放仍未清理的事件订阅。
                SkillFlowInterpreter.Exit(execution, result);
            }
        }

        /// <summary>
        /// 控制台动作宿主：把稳定 action key 映射到示例行为。
        /// 真实接入时这里通常是角色的技能、移动或动画驱动代码。
        /// </summary>
        private sealed class ConsoleActionHost : ISkillActionHost
        {
            /// <summary>已发射的脉冲段数，用于演示命中质量轮换。</summary>
            private int _pulseCount;

            /// <inheritdoc />
            public NodeResult Execute(SkillFlowContext context, string actionKey, NodeFrame frame)
            {
                switch (actionKey)
                {
                    case "announce":
                        Console.WriteLine("Action: " + actionKey);
                        return NodeResult.Success();
                    case "begin_channel":
                        Console.WriteLine("Channel begins.");
                        return NodeResult.Success();
                    case "launch_pulse":
                        _pulseCount++;
                        // 用预设结果覆盖 Switch 的显式分支和默认分支；真实游戏通常由命中系统在发布事件时写入此值。
                        context.Variables["hit_quality"] = (_pulseCount - 1) % 3;
                        Console.WriteLine($"Pulse {_pulseCount} launched; waiting for {ProjectileHitEvent}.");
                        return NodeResult.Success();
                    case "resolve_normal_hit":
                        Console.WriteLine("Pulse impact: normal hit.");
                        return NodeResult.Success();
                    case "resolve_critical_hit":
                        Console.WriteLine("Pulse impact: critical hit.");
                        return NodeResult.Success();
                    case "resolve_missed_hit":
                        Console.WriteLine("Pulse impact: miss (Switch default branch).");
                        return NodeResult.Success();
                    case "finish_channel":
                        Console.WriteLine("Channel complete.");
                        return NodeResult.Success();
                    default:
                        return NodeResult.Failure("unregistered sample action: " + actionKey);
                }
            }
        }

        /// <summary>
        /// 进程内同步事件源：让示例不依赖游戏事件总线也能运行。
        /// 订阅回调在发布事件的线程上同步执行，因此发布点必须是调用方定义的确定性调度点。
        /// </summary>
        private sealed class DeterministicEventSource : ISkillEventSource
        {
            /// <summary>事件键 → 回调列表。</summary>
            private readonly Dictionary<string, List<Action>> _callbacks = new Dictionary<string, List<Action>>();

            /// <inheritdoc />
            public IDisposable Subscribe(string eventKey, Action onEvent)
            {
                if (!_callbacks.TryGetValue(eventKey, out var callbacks))
                {
                    callbacks = new List<Action>();
                    _callbacks.Add(eventKey, callbacks);
                }

                callbacks.Add(onEvent);
                return new EventSubscription(this, eventKey, onEvent);
            }

            /// <summary>
            /// 发布一次事件：对当前回调快照逐个调用，允许回调内部触发订阅变更。
            /// </summary>
            /// <param name="eventKey">事件键。</param>
            public void Publish(string eventKey)
            {
                if (!_callbacks.TryGetValue(eventKey, out var callbacks))
                {
                    return;
                }

                foreach (var callback in new List<Action>(callbacks))
                {
                    callback();
                }
            }

            /// <summary>移除单个回调；该键下无回调时一并清理键。</summary>
            private void Unsubscribe(string eventKey, Action callback)
            {
                if (!_callbacks.TryGetValue(eventKey, out var callbacks))
                {
                    return;
                }

                callbacks.Remove(callback);
                if (callbacks.Count == 0)
                {
                    _callbacks.Remove(eventKey);
                }
            }

            /// <summary>订阅句柄：释放后不再收到回调，重复释放安全。</summary>
            private sealed class EventSubscription : IDisposable
            {
                /// <summary>事件源引用；释放后置空以标记已注销。</summary>
                private DeterministicEventSource? _eventSource;

                /// <summary>订阅的事件键。</summary>
                private readonly string _eventKey;

                /// <summary>订阅时登记的回调。</summary>
                private readonly Action _callback;

                public EventSubscription(DeterministicEventSource eventSource, string eventKey, Action callback)
                {
                    _eventSource = eventSource;
                    _eventKey = eventKey;
                    _callback = callback;
                }

                /// <inheritdoc />
                public void Dispose()
                {
                    var eventSource = _eventSource;
                    if (eventSource == null)
                    {
                        return;
                    }

                    _eventSource = null;
                    eventSource.Unsubscribe(_eventKey, _callback);
                }
            }
        }

        /// <summary>
        /// 示例效果载荷：继承 <see cref="Effect"/> 以携带业务字段，EffectTypeId 决定由哪个处理器执行。
        /// </summary>
        private sealed class MessageEffect : Effect
        {
            /// <summary>要打印的消息文本。</summary>
            public string Message { get; set; } = string.Empty;
        }

        /// <summary>
        /// 示例效果处理器：校验载荷类型后打印消息。
        /// 真实接入时这里通常是对目标扣血、加 Buff 或播放表现。
        /// </summary>
        private sealed class MessageEffectHandler : IAbilityEffectHandler
        {
            /// <inheritdoc />
            public NodeResult Execute(SkillFlowContext context, Effect effect, NodeFrame frame)
            {
                if (effect is not MessageEffect messageEffect)
                {
                    return NodeResult.Failure("effect payload has the wrong type");
                }

                Console.WriteLine(messageEffect.Message);
                return NodeResult.Success();
            }
        }
    }
}
