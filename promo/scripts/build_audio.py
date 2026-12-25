"""漫迹 50 秒品牌片《点亮》· 声音工程
输入：audio/music_raw_b.m4a（选定的 45s 配乐：氛围钢琴与弦乐）
输出：audio/final_mix.wav（48kHz / 16-bit / stereo）与 audio/ui_clicks_x8.wav（操作音单独试听）
处理：整首配乐以 atempo=0.90 舒展到 49.98s，自然贴合 50.0s 成片；界面操作音与纸页气流声全部由本脚本合成，
      时间点与 src/timeline.js 的 T 常量一一对应。
"""
import os
import wave
import subprocess
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FFMPEG = os.path.join(ROOT, 'tools', 'ffmpeg.exe')
if not os.path.exists(FFMPEG):
    FFMPEG = 'ffmpeg'
MUSIC = os.path.join(ROOT, 'audio', 'music_raw_b.m4a')
OUT = os.path.join(ROOT, 'audio', 'final_mix.wav')
SR = 48000
DUR = 50.0
N = int(SR * DUR)

# ---------------- 1. 读取并舒展配乐（atempo=0.90 → 49.98s） ----------------
raw = subprocess.check_output([
    FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', MUSIC,
    '-af', 'atempo=0.90', '-ar', str(SR), '-ac', '2', '-f', 'f32le', '-'
])
music = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
if len(music) < N:
    music = np.vstack([music, np.zeros((N - len(music), 2))])
music = music[:N].copy()

# 结尾安全淡出（最后 0.45s 防硬切）与开头 15ms 防爆音
fade = int(SR * 0.45)
music[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None] ** 1.5
music[:int(SR * 0.015)] *= np.linspace(0.0, 1.0, int(SR * 0.015))[:, None]


# ---------------- 2. 合成界面操作音 ----------------
def soft_tick(peak=0.020, f_hi=1900.0, f_lo=440.0, decay=0.014, body=0.050, dur=0.17, seed=1):
    """一枚克制的界面轻触音：高频“嗒”+ 低频木质共鸣，极短起音。"""
    r = np.random.default_rng(20261225 + seed)
    t = np.arange(int(SR * dur)) / SR
    attack = 1.0 - np.exp(-t / 0.0011)
    hi = np.sin(2 * np.pi * f_hi * t + 0.15) * np.exp(-t / decay) * attack
    hi2 = np.sin(2 * np.pi * (f_hi * 1.48) * t) * np.exp(-t / (decay * 0.55)) * attack * 0.32
    lo = np.sin(2 * np.pi * f_lo * t) * np.exp(-t / body) * (1.0 - np.exp(-t / 0.002)) * 0.55
    n = r.standard_normal(len(t))
    n = np.diff(n, prepend=0.0)
    noise = n * np.exp(-t / 0.006) * 0.10
    y = hi * 0.62 + hi2 + lo + noise
    y *= 0.5 * (1.0 + np.tanh(3.0 * t))
    edge = int(SR * 0.012)
    y[-edge:] *= np.linspace(1.0, 0.0, edge)
    y = y / (np.max(np.abs(y)) + 1e-12) * peak
    return y


def place(buf, sig, t, pan=0.0):
    """把单声道 / 立体声信号放入立体声缓冲，pan ∈ [-1,1]。"""
    i0 = int(round(t * SR))
    if i0 >= N:
        return
    end = min(N, i0 + len(sig))
    seg = sig[:end - i0]
    if seg.ndim == 2:
        buf[i0:end] += seg
        return
    left = np.sqrt(0.5 * (1.0 - pan))
    right = np.sqrt(0.5 * (1.0 + pan))
    buf[i0:end, 0] += seg * left * 1.4142
    buf[i0:end, 1] += seg * right * 1.4142


def paper_swish(dur=0.34, peak=0.0032, seed=7, center=1600.0, width=0.55):
    """纸页 / 气流声：700–3600Hz 宽带内平滑升起再落下。"""
    r = np.random.default_rng(seed)
    n = int(SR * dur)
    tt = np.arange(n) / SR
    white = r.standard_normal((n, 2))
    freqs = np.fft.rfftfreq(n, 1.0 / SR)
    mask = np.exp(-0.5 * ((np.log(np.maximum(freqs, 1.0)) - np.log(center)) / width) ** 2)
    for c in range(2):
        spec = np.fft.rfft(white[:, c]) * mask
        white[:, c] = np.fft.irfft(spec, n)
    env = np.sin(np.pi * tt / dur) ** 2.2
    y = white * env[:, None]
    y = y / (np.max(np.abs(y)) + 1e-12) * peak * 1.4142
    return y


clicks = np.zeros((N, 2), dtype=np.float64)

# —— 6 次真实点击（与成片焦点光标严格同帧）——
# 13.25 开启水墨迷雾（左下「迷雾」按钮）
place(clicks, soft_tick(peak=0.0128, f_hi=1660, f_lo=380, decay=0.013, body=0.046, seed=1), 13.25, pan=-0.12)
# 16.62 关闭迷雾，云散见地图
place(clicks, soft_tick(peak=0.0110, f_hi=1880, f_lo=440, decay=0.012, body=0.042, seed=2), 16.62, pan=-0.12)
# 22.02 点击顶栏统计入口
place(clicks, soft_tick(peak=0.0122, f_hi=1720, f_lo=400, decay=0.013, body=0.044, seed=3), 22.02, pan=0.22)
# 25.40 点击奖牌入口 → 足迹徽章
place(clicks, soft_tick(peak=0.0126, f_hi=1540, f_lo=365, decay=0.014, body=0.048, seed=4), 25.40, pan=0.20)
# 31.46 点击羊皮纸入口 → 中国制霸
place(clicks, soft_tick(peak=0.0126, f_hi=1460, f_lo=350, decay=0.014, body=0.050, seed=5), 31.46, pan=0.20)
# 35.70 点击「生成制霸战报」
place(clicks, soft_tick(peak=0.0134, f_hi=1380, f_lo=335, decay=0.015, body=0.052, seed=6), 35.70, pan=0.14)

# —— 轻柔的纸页 / 云气转场（不抢戏）——
place(clicks, paper_swish(dur=0.85, peak=0.0016, seed=10, center=1500), 0.10, pan=0.0)      # 开场清晰地图自纸面缓缓显影
place(clicks, paper_swish(dur=0.92, peak=0.0024, seed=11, center=1500), 5.00, pan=0.0)      # 圆蒙版展开全国清晰地图
place(clicks, paper_swish(dur=0.62, peak=0.0017, seed=12, center=1450), 6.42, pan=-0.18)    # 品牌纸面板滑入
place(clicks, paper_swish(dur=0.55, peak=0.0015, seed=13, center=1450), 10.78, pan=-0.22)   # 纸面板滑出
place(clicks, paper_swish(dur=0.60, peak=0.0020, seed=14, center=1500), 11.86, pan=0.0)     # 清晰底图叠化到真实界面
place(clicks, paper_swish(dur=2.95, peak=0.0022, seed=15, center=1200, width=0.62), 13.25, pan=-0.06)  # 水墨云海涌入
place(clicks, paper_swish(dur=1.05, peak=0.0019, seed=16, center=1250, width=0.62), 16.62, pan=-0.06)  # 云散
place(clicks, paper_swish(dur=0.55, peak=0.0017, seed=17, center=1500), 22.00, pan=0.0)     # 真实界面退场、纸面舞台入场
place(clicks, paper_swish(dur=0.42, peak=0.0014, seed=18, center=1500), 25.42, pan=0.10)    # 统计 → 徽章（同一卡片换页）
place(clicks, paper_swish(dur=0.50, peak=0.0016, seed=19, center=1450), 31.60, pan=0.0)     # 徽章 → 中国制霸
place(clicks, paper_swish(dur=0.62, peak=0.0018, seed=20, center=1400), 35.72, pan=0.04)    # 战报在暗化纸面上浮起
place(clicks, paper_swish(dur=0.62, peak=0.0015, seed=21, center=1500), 38.02, pan=0.0)     # 纸质舞台退场
place(clicks, paper_swish(dur=1.15, peak=0.0015, seed=22, center=1400), 42.55, pan=0.0)     # 双端淡出、终幕浮现


# ---------------- 2.5 尾声暖垫 ----------------
# 配乐在 44s 后转柔、48s 自然衰减；在终幕 43.8–49.8s 铺一层极轻的 D–A 暖色长音（与配乐结尾和弦一致），
# 只做安静托底，不推进、不煽情。
def warm_pad(start_t, dur, target_rms=0.0070, seed=11):
    r = np.random.default_rng(seed)
    n = int(SR * dur)
    tt = np.arange(n) / SR
    freqs = [146.83, 220.00, 293.66, 440.00, 587.33]
    amps = [0.55, 0.50, 0.42, 0.20, 0.08]
    y = np.zeros((n, 2), dtype=np.float64)
    for i, (f, a) in enumerate(zip(freqs, amps)):
        for c in range(2):
            detune = 1.0 + (r.uniform(-1, 1) * 0.0014)
            vib = 1.0 + 0.0012 * np.sin(2 * np.pi * (0.11 + 0.017 * i) * tt + r.uniform(0, 6.28))
            phase = r.uniform(0, 6.28)
            y[:, c] += a * np.sin(2 * np.pi * f * detune * tt * vib + phase) * (0.92 + 0.08 * np.sin(2 * np.pi * 0.07 * tt + phase))
    env = np.ones(n)
    fi = int(SR * 1.7)
    fo = int(SR * 2.5)
    env[:fi] = np.sin(np.linspace(0, np.pi / 2, fi)) ** 2
    env[-fo:] = np.cos(np.linspace(0, np.pi / 2, fo)) ** 2
    y *= env[:, None]
    rms = np.sqrt(np.mean(y ** 2)) + 1e-12
    y *= target_rms / rms
    d = int(SR * 0.008)
    y[d:, 1] = y[:-d, 1].copy()
    buf = np.zeros((N, 2), dtype=np.float64)
    i0 = int(round(start_t * SR))
    end = min(N, i0 + n)
    buf[i0:end] = y[:end - i0]
    return buf


pad = warm_pad(43.8, 6.1, target_rms=0.0070)

# ---------------- 3. 混合与输出 ----------------
# 配乐整体 +0.5 dB；操作音与极轻尾声暖垫混入后总峰值控制在 -1.0 dBFS 以内
mix = music * 1.059 + clicks + pad
peak = float(np.max(np.abs(mix)))
if peak > 0.89:
    mix *= 0.89 / peak
print(f'music rms: {20*np.log10(np.sqrt(np.mean(music**2))+1e-12):.2f} dBFS | mix peak: {20*np.log10(np.max(np.abs(mix))+1e-12):.2f} dBFS')

pcm = np.clip(mix, -1.0, 1.0)
pcm16 = (pcm * 32767.0).astype(np.int16)
with wave.open(OUT, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm16.tobytes())
print('saved', OUT, f'{len(pcm16)/SR:.2f}s', os.path.getsize(OUT) // 1024, 'KB')

clicks16 = (np.clip(clicks * 8.0, -1.0, 1.0) * 32767.0).astype(np.int16)
cp = os.path.join(ROOT, 'audio', 'ui_clicks_x8.wav')
with wave.open(cp, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(clicks16.tobytes())
print('saved', cp, '(clicks amplified x8 for audition)')