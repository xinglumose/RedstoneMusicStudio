# Redstone Music Studio · 红石音乐图纸工坊

一款面向 Minecraft Java 版的**本地多轨红石音符盒图纸生成器与编辑器**。  
导入 `.mid` / `.nbs` / `.mp3`·`.wav`，即可自动生成**俯视多轨逐小节红石图纸**，支持实时试听、点击单格微调、材料组数统计，并一键导出游戏内可直接建造的文件。

---

## 核心特性

- **全格式双向 100% 无损互通（方便玩家之间互相分享图纸）**：
  - 支持 **`.litematic`**（Litematica 投影 NBT 无损解析）、**`.mcfunction`**（原版指令无损解析）、**`.rms`**（超小体积无损工程分享包）、**`.nbs`**（OpenNBS v5）、**`.mid`**（标准 MIDI）双向导入导出；
  - 导出的**高清 `.png` 图纸**自动隐式内嵌无损乐谱数据（PNG `tEXt` 块），发给朋友后直接把图片拖回软件就能 100% 还原可试听、可编辑的完整工程！
  - 也支持 **MP3 / WAV / OGG** 本地音频导入（内置浏览器频谱扒谱，或按需启用本地离线 AI 六轨分轨扒谱）。
- **俯视逐小节红石图纸**：
  - 自动按乐器角色分配多条并行红石轨道（每轨支持左 / 中 / 右三连音符盒，轨间留空防串电）；
  - 全部 **16 种 Minecraft 原版音符盒乐器垫块**（纯代码生成 16×16 像素纹理，不含任何游戏原版素材）+ `0–24` 调音数字清晰标注；
  - 自动生成起点按钮 + 红石同步总线 + 中继器档位（支持自动误差扩散 1–4 档或固定 2 档）。
- **交互式编辑与试听**：
  - 内置 Web Audio 16 种音符盒音色合成器，按 `Space` 实时跟拍试听；
  - 点击画布任意音符盒即可修改调音数字、切换垫块或删除；
  - 实时统计所需红石、中继器、音符盒与各类垫块的精确数量与「组数（×64）」。
- **一键导出游戏内可用文件**：
  - **`.litematic`**：Litematica 投影图纸，进游戏直接按投影照建或一键粘贴；
  - **`.mcfunction`**：原版 Minecraft 数据包指令，`/function` 一键生成整首红石音乐；
  - **`.nbs`**：标准 OpenNBS v5 工程文件，可导入其他音符盒编辑器继续混音；
  - **高清 PNG 图纸**：单页导出或整曲批量打包逐小节图册。

---

## 快速开始

### 方式一：安装 Windows 独立桌面软件（推荐）
从 GitHub Releases 下载 **`RedstoneMusicStudio-Setup-1.0.0.exe`**，双击按安装向导选择路径安装，自动创建桌面图标与开始菜单快捷方式，并关联 `.rms` 工程文件（支持双击直接打开，完全独立运行，不依赖任何浏览器或 Python）。

### 方式二：从源码开发与自行打包安装程序
```bash
npm install
npm start          # 直接以 Electron 桌面窗口运行
npm run dist:win   # 在 release/ 目录生成 Windows 安装包 (Setup.exe)
```

*(也可直接双击 `web/index.html` 免安装体验纯网页版。)*

### 可选：启用离线 AI 高精度 MP3 分轨扒谱
如果你经常需要直接从 MP3/WAV 混音音频生成多轨红石图纸，可一次性安装免费开源的本地 AI 音频模型（全程离线运行，无需 API Key）：

```bash
pip install -r requirements-ai.txt
```

安装完成后通过 `server.py` 启动，即可调用 `Demucs (htdemucs_6s)` 六轨分轨 + `basic-pitch` 逐轨神经网络转 MIDI 流水线。

---

## 目录结构

```text
RedstoneMusicStudio/
├── start.bat                # Windows 一键启动脚本
├── server.py                # 轻量本地服务 + 可选离线 AI MP3 扒谱后端
├── requirements-ai.txt      # 可选离线 AI 扒谱依赖
├── LICENSE                  # MIT 开源协议
├── THIRD_PARTY_NOTICES.md   # 可选第三方开源组件说明
└── web/
    ├── index.html           # 主界面（可独立双击运行）
    ├── styles.css           # 界面样式
    └── js/
        ├── mc_data.js       # 16 种音符盒乐器音域表与程序化像素纹理
        ├── audio_engine.js  # Web Audio 16 种乐器合成器与限幅播放引擎
        ├── parsers.js       # MIDI / OpenNBS v5 / 本地音频解析器与内置示例曲
        ├── layout_engine.js # 节拍量化、中继器档位分配与多轨红石布局引擎
        ├── renderer.js      # Canvas 2D 俯视逐小节红石图纸渲染器
        ├── exporters.js     # .litematic / .mcfunction / .nbs / PNG 导出器
        ├── history_store.js # IndexedDB 本地历史图纸库
        ├── library_presets.js # 可选自定义曲库配置
        └── app.js           # 应用主交互控制器
```

---

## 许可与声明

本项目基于 [MIT License](LICENSE) 开源。项目源码不包含任何 Minecraft 游戏原版代码、贴图、声音文件或受版权保护的商业曲目。

> **NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.**
