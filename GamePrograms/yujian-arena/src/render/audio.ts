/**
 * render · 程序化音效（WebAudio · 修仙主题）
 *
 * 定位：五层架构里唯一碰 WebAudio 的地方（与 DOM / three 同属输出层）。
 *       不加载任何音频文件：用振荡器 + 噪声缓冲 + 包络 + 声像实时合成全部音效。
 *       音色取向：剑气破空、五行灵器出手 / 离火符爆裂 / 落石砸地、天雷轰鸣、玉磬 / 古筝式提示音。
 *
 * 输入：
 *   createAudio()          创建音效句柄（此时还没有 AudioContext，等用户手势）
 *   audio.unlock()         在点击 / 按键等用户手势里调用：创建并恢复 AudioContext
 *   audio.update(vm)       每帧消费 vm.sounds（present 已算好音量与声像），按种类节流后合成播放
 *   audio.toggle()         开关静音（返回切换后的状态）
 *
 * 副作用：持有 AudioContext 与主增益；每个音效临时创建振荡器 / 噪声源节点，播放完自动回收。
 */
import type { SoundCue, SoundKind, ViewModel } from "../present/presenter.ts";

export interface AudioHandle {
    /** 用户手势里调用：懒创建 AudioContext 并在挂起时恢复。 */
    unlock(): void;
    /** 每帧调用：播放 vm.sounds 里的音效。 */
    update(vm: ViewModel): void;
    /** 切换静音，返回切换后的“是否开启”。 */
    toggle(): boolean;
    isEnabled(): boolean;
    dispose(): void;
}

/** 主音量（0..1）。 */
const MASTER_GAIN = 0.55;

/** 每种音效的最小触发间隔（秒），避免多玩家同时出手时节点爆炸 / 削波。 */
const THROTTLE: Record<SoundKind, number> = {
    sword: 0.05,
    spirit: 0.1,
    explode: 0.07,
    thunder: 0.15,
    hit: 0.045,
    hitConfirm: 0.035,
    guard: 0.06,
    kill: 0.055,
    death: 0.15,
    impact: 0.045,
    dash: 0.08,
    respawn: 0.08,
    join: 0.08,
    leave: 0.08,
    victory: 0.25,
    defeat: 0.25,
    restart: 0.1,
};

export function createAudio(): AudioHandle {
    let ctx: AudioContext | null = null;
    let master: GainNode | null = null;
    let noiseBuffer: AudioBuffer | null = null;
    let enabled = true;
    let swordCounter = 0;
    const lastPlayed = new Map<SoundKind, number>();

    /** 懒创建 AudioContext / 主增益 / 压缩器 / 噪声缓冲。 */
    function ensureContext(): void {
        if (ctx) return;
        const Ctor: typeof AudioContext | undefined =
            window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;

        ctx = new Ctor();
        master = ctx.createGain();
        master.gain.value = enabled ? MASTER_GAIN : 0;

        // 压缩器兜底：多路音效叠加时不至于爆音
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.knee.value = 20;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.18;
        master.connect(compressor);
        compressor.connect(ctx.destination);

        // 0.5s 白噪声缓冲：确定性 LCG 填充，不依赖 Math.random
        const length = Math.floor(ctx.sampleRate * 0.5);
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        let seed = 0x1234567;
        for (let i = 0; i < length; i += 1) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            data[i] = (seed / 0xffffffff) * 2 - 1;
        }
        noiseBuffer = buffer;
    }

    function unlock(): void {
        ensureContext();
        if (!ctx) return;
        if (ctx.state === "suspended") {
            void ctx.resume().catch(() => undefined);
        }
    }

    /** 输出连接：有 StereoPanner 就做左右声像，否则直接进主增益。 */
    function connectOut(node: AudioNode, pan: number): void {
        if (!ctx || !master) return;
        if (typeof ctx.createStereoPanner === "function") {
            const panner = ctx.createStereoPanner();
            panner.pan.value = Math.max(-1, Math.min(1, pan));
            node.connect(panner);
            panner.connect(master);
        } else {
            node.connect(master);
        }
    }

    /** 合成一个带指数包络与频率滑音的振荡器音符。 */
    function playTone(
        type: OscillatorType,
        fromHz: number,
        toHz: number,
        duration: number,
        gain: number,
        pan: number,
        delay = 0
    ): void {
        if (!ctx || !master || gain <= 0.0005) return;
        const t0 = ctx.currentTime + delay;

        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(20, fromHz), t0);
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, toHz), t0 + duration);

        const env = ctx.createGain();
        const attack = Math.min(0.008, duration * 0.4);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

        osc.connect(env);
        connectOut(env, pan);
        osc.start(t0);
        osc.stop(t0 + duration + 0.03);
    }

    /** 合成一段经过滤波的噪声（用于破空 / 爆裂 / 天雷 / 落地 / 撞击）。 */
    function playNoise(
        duration: number,
        gain: number,
        pan: number,
        filterType: BiquadFilterType,
        fromHz: number,
        toHz: number,
        q: number,
        delay = 0
    ): void {
        if (!ctx || !noiseBuffer || !master || gain <= 0.0005) return;
        const t0 = ctx.currentTime + delay;

        const source = ctx.createBufferSource();
        source.buffer = noiseBuffer;
        source.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.Q.value = q;
        filter.frequency.setValueAtTime(Math.max(20, fromHz), t0);
        filter.frequency.exponentialRampToValueAtTime(Math.max(20, toHz), t0 + duration);

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(0.01, duration * 0.3));
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

        source.connect(filter);
        filter.connect(env);
        connectOut(env, pan);
        source.start(t0);
        source.stop(t0 + duration + 0.03);
    }

    /** 古筝式拨弦：三角波主音 + 高八度正弦余韵。 */
    function playPluck(hz: number, gain: number, pan: number, delay = 0, duration = 0.26): void {
        playTone("triangle", hz, hz, duration, gain, pan, delay);
        playTone("sine", hz * 2, hz * 2, duration * 0.9, gain * 0.32, pan, delay);
    }

    /** 按种类合成单个音效。 */
    function playCue(cue: SoundCue): void {
        if (!ctx || !enabled) return;
        const g = Math.max(0, cue.gain);
        const pan = cue.pan;

        switch (cue.kind) {
            case "sword": {
                // 剑气破空：清亮剑鸣（中高频下滑） + 加厚带通破空声 + 锯齿泛音 + 尾音余韵
                // 之前只有短促的高频下滑、峰值偏小，容易被环境音盖住；这里提高增益与时长并补足中频。
                swordCounter += 1;
                const detune = swordCounter % 2 === 0 ? 1 : 0.94;
                playTone("triangle", 1400 * detune, 480 * detune, 0.16, 0.24 * g, pan);
                playTone("sawtooth", 2100 * detune, 680 * detune, 0.1, 0.08 * g, pan);
                playNoise(0.17, 0.11 * g, pan, "bandpass", 2800, 700, 1.6);
                playTone("sine", 3200 * detune, 3800 * detune, 0.08, 0.05 * g, pan);
                break;
            }
            case "spirit": {
                // 五行灵器出手：法器清鸣 + 短促灵风
                playNoise(0.16, 0.08 * g, pan, "bandpass", 900, 2200, 1.1);
                playTone("triangle", 520, 780, 0.16, 0.075 * g, pan);
                playTone("sine", 1040, 1320, 0.14, 0.04 * g, pan, 0.03);
                break;
            }
            case "explode": {
                // 灵器爆裂（离火符 / 落石）：闷响 + 纸灰噪声 + 铃音
                playNoise(0.4, 0.25 * g, pan, "lowpass", 1800, 140, 0.8);
                playTone("sine", 180, 50, 0.45, 0.18 * g, pan);
                playTone("triangle", 520, 180, 0.2, 0.08 * g, pan);
                playTone("sine", 880, 880, 0.25, 0.04 * g, pan, 0.05);
                break;
            }
            case "thunder": {
                // 天雷：高频炸裂 + 低频滚雷
                playNoise(0.55, 0.28 * g, pan, "bandpass", 3500, 200, 1.0);
                playNoise(0.35, 0.2 * g, pan, "lowpass", 300, 80, 0.7, 0.04);
                playTone("sawtooth", 120, 35, 0.5, 0.16 * g, pan);
                playTone("sine", 60, 30, 0.6, 0.12 * g, pan);
                break;
            }
            case "hit": {
                playTone("triangle", 700, 260, 0.06, 0.08 * g, pan);
                playNoise(0.04, 0.05 * g, pan, "bandpass", 1600, 500, 1.2);
                break;
            }
            case "hitConfirm": {
                // 本人命中确认：玉磬双音
                playTone("sine", 1568, 1568, 0.06, 0.11 * g, 0);
                playTone("sine", 2093, 2093, 0.08, 0.07 * g, 0, 0.02);
                break;
            }
            case "guard": {
                // 重生保护挡伤：护体玉铃
                playTone("sine", 1100, 1650, 0.11, 0.08 * g, pan);
                playTone("sine", 2200, 2200, 0.08, 0.035 * g, pan, 0.02);
                break;
            }
            case "impact": {
                playNoise(0.06, 0.07 * g, pan, "bandpass", 700, 280, 0.9);
                playTone("sine", 180, 80, 0.07, 0.04 * g, pan);
                break;
            }
            case "kill": {
                // 击杀：铜锣短鸣 + 爆点
                playNoise(0.3, 0.16 * g, pan, "lowpass", 1200, 160, 0.7);
                playTone("sawtooth", 480, 90, 0.3, 0.12 * g, pan);
                playTone("sine", 720, 240, 0.22, 0.07 * g, pan);
                break;
            }
            case "death": {
                // 本人阵亡：低沉丧钟式下滑
                playTone("sine", 220, 70, 0.7, 0.16 * g, 0);
                playTone("sawtooth", 300, 55, 0.55, 0.1 * g, 0);
                playNoise(0.4, 0.1 * g, 0, "lowpass", 600, 100, 0.8);
                break;
            }
            case "respawn": {
                // 重生：古筝上行三音
                playPluck(523, 0.08 * g, pan, 0);
                playPluck(659, 0.08 * g, pan, 0.09);
                playPluck(784, 0.075 * g, pan, 0.18);
                break;
            }
            case "dash": {
                // 御风：风声掠过
                playNoise(0.22, 0.12 * g, pan, "bandpass", 450, 2000, 1.3);
                playTone("sine", 260, 520, 0.16, 0.035 * g, pan);
                break;
            }
            case "join": {
                playTone("sine", 880, 880, 0.12, 0.06 * g, 0);
                playTone("sine", 1320, 1320, 0.14, 0.04 * g, 0, 0.08);
                break;
            }
            case "leave": {
                playTone("sine", 660, 440, 0.16, 0.055 * g, 0);
                break;
            }
            case "victory": {
                // 五声音阶古筝上行：C D E G A
                const notes = [523, 587, 659, 784, 880];
                notes.forEach((hz, index) => playPluck(hz, 0.085 * g, 0, index * 0.1, 0.3));
                playTone("sine", 1174, 1174, 0.6, 0.05 * g, 0, 0.5);
                break;
            }
            case "defeat": {
                const notes = [440, 392, 330, 262];
                notes.forEach((hz, index) => playPluck(hz, 0.08 * g, 0, index * 0.14, 0.34));
                break;
            }
            case "restart": {
                playNoise(0.25, 0.06 * g, 0, "bandpass", 500, 1800, 1.1);
                playTone("sine", 440, 880, 0.22, 0.05 * g, 0);
                break;
            }
        }
    }

    function update(vm: ViewModel): void {
        if (!ctx || !enabled || ctx.state !== "running") return;
        const now = performance.now() / 1000;
        for (const cue of vm.sounds) {
            const minInterval = THROTTLE[cue.kind] ?? 0.05;
            const last = lastPlayed.get(cue.kind) ?? -1;
            if (now - last < minInterval) continue;
            lastPlayed.set(cue.kind, now);
            playCue(cue);
        }
    }

    function toggle(): boolean {
        enabled = !enabled;
        if (master && ctx) {
            const now = ctx.currentTime;
            master.gain.cancelScheduledValues(now);
            master.gain.setTargetAtTime(enabled ? MASTER_GAIN : 0, now, 0.02);
        }
        return enabled;
    }

    function isEnabled(): boolean {
        return enabled;
    }

    function dispose(): void {
        if (ctx) void ctx.close().catch(() => undefined);
        ctx = null;
        master = null;
        noiseBuffer = null;
    }

    return { unlock, update, toggle, isEnabled, dispose };
}
