const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const { spawn, execFile } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let pendingFilePath = null;

// Support double-clicking a .rms / .litematic / .nbs / .mid file to open directly in app
function extractFileArg(argv) {
  const exts = ['.rms', '.litematic', '.mcfunction', '.nbs', '.mid', '.midi', '.png', '.mp3', '.wav'];
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    const lower = arg.toLowerCase();
    if (exts.some(e => lower.endsWith(e)) && fs.existsSync(arg)) {
      return arg;
    }
  }
  return null;
}

function sendFileToRenderer(filePath) {
  if (!mainWindow || !filePath || !fs.existsSync(filePath)) return;
  try {
    const data = fs.readFileSync(filePath);
    mainWindow.webContents.send('rms:open-file-data', {
      name: path.basename(filePath),
      b64: data.toString('base64'),
    });
  } catch (err) {
    console.error('Failed to read file:', err);
  }
}

async function openFileDialog() {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '打开红石图纸或音乐文件',
    properties: ['openFile'],
    filters: [
      {
        name: '支持的所有红石 / 音乐文件',
        extensions: ['litematic', 'mcfunction', 'rms', 'nbs', 'mid', 'midi', 'png', 'mp3', 'wav', 'ogg', 'flac', 'm4a', 'json'],
      },
      { name: '红石图纸 (.litematic / .mcfunction / .rms / .png)', extensions: ['litematic', 'mcfunction', 'rms', 'png'] },
      { name: '乐谱文件 (.mid / .nbs)', extensions: ['mid', 'midi', 'nbs'] },
      { name: '音频文件 (.mp3 / .wav / .ogg)', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  const p = res.filePaths[0];
  return {
    name: path.basename(p),
    b64: fs.readFileSync(p).toString('base64'),
  };
}

function createMenu() {
  const template = [
    {
      label: '文件 (&F)',
      submenu: [
        {
          label: '打开 / 导入文件…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const payload = await openFileDialog();
            if (payload && mainWindow) {
              mainWindow.webContents.send('rms:open-file-data', payload);
            }
          },
        },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '视图 (&V)',
      submenu: [
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        { label: '全屏切换', accelerator: 'F11', role: 'togglefullscreen' },
        { type: 'separator' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
      ],
    },
    {
      label: '帮助 (&H)',
      submenu: [
        {
          label: '关于 Redstone Music Studio',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 Redstone Music Studio',
              message: 'Redstone Music Studio v1.0.0',
              detail:
                'Minecraft Java 版多轨红石音符盒图纸工坊\n' +
                '支持 .litematic / .mcfunction / .rms / .nbs / .mid / 无损 .png 双向互通与本地试听。\n\n' +
                'NOT AN OFFICIAL MINECRAFT PRODUCT.',
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    title: 'Redstone Music Studio · 红石音乐图纸工坊',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  createMenu();
  mainWindow.loadFile(path.join(__dirname, '..', 'web', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (pendingFilePath) {
      sendFileToRenderer(pendingFilePath);
      pendingFilePath = null;
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC handlers for native Open / Save dialogs
ipcMain.handle('rms:open-file', async () => openFileDialog());

ipcMain.handle('rms:save-file', async (_event, filename, b64Data) => {
  const ext = path.extname(filename).replace(/^\./, '');
  const filters = ext
    ? [{ name: `.${ext} 文件`, extensions: [ext] }, { name: '所有文件', extensions: ['*'] }]
    : [{ name: '所有文件', extensions: ['*'] }];
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '保存文件',
    defaultPath: filename,
    filters,
  });
  if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
  fs.writeFileSync(res.filePath, Buffer.from(b64Data, 'base64'));
  return { ok: true, path: res.filePath };
});

// =========================================================================
// Offline AI Audio-to-MIDI Engine IPC (Lite: Demucs+BasicPitch / Pro: MuScriptor)
// =========================================================================
function getAiScriptPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'ai_transcribe.py');
  }
  return path.join(__dirname, '..', 'ai_transcribe.py');
}

function findPython() {
  return process.platform === 'win32' ? 'python' : 'python3';
}

ipcMain.handle('rms:ai-status', async () => {
  return new Promise((resolve) => {
    const py = findPython();
    const code = "import json, shutil\n"
      + "def has(m):\n"
      + "  try: __import__(m); return True\n"
      + "  except: return False\n"
      + "print(json.dumps({'python': True, 'lite': has('demucs') and has('basic_pitch') and has('mido'), 'pro': shutil.which('muscriptor') is not None}))";
    execFile(py, ['-c', code], { timeout: 10000 }, (err, stdout) => {
      if (err) return resolve({ python: false, lite: false, pro: false });
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        resolve({ python: true, lite: false, pro: false });
      }
    });
  });
});

ipcMain.handle('rms:ai-install-lite', async () => {
  return new Promise((resolve) => {
    const py = findPython();
    const send = (pct, msg) => {
      if (mainWindow) mainWindow.webContents.send('rms:ai-progress', { pct, msg });
    };
    send(5, '正在通过清华镜像安装轻量 AI 组件 (demucs + basic-pitch + mido)…');
    const proc = spawn(py, [
      '-m', 'pip', 'install',
      '-i', 'https://pypi.tuna.tsinghua.edu.cn/simple',
      'demucs', 'basic-pitch', 'mido',
    ], { windowsHide: true });

    let tail = '';
    const onOut = (d) => {
      const s = d.toString('utf8');
      tail = (tail + s).slice(-1200);
      const line = s.trim().split(/\r?\n/).pop();
      if (line) send(45, line.slice(0, 80));
    };
    proc.stdout.on('data', onOut);
    proc.stderr.on('data', onOut);
    proc.on('error', (err) => resolve({ ok: false, error: `未找到 Python 环境：${err.message}` }));
    proc.on('close', (code) => {
      if (code === 0) {
        send(100, '✅ 轻量 AI 扒谱引擎安装完成！');
        resolve({ ok: true });
      } else {
        resolve({ ok: false, error: tail || `pip exited with code ${code}` });
      }
    });
  });
});

ipcMain.handle('rms:ai-transcribe', async (_event, { mode, filename, b64Data }) => {
  return new Promise((resolve) => {
    const py = findPython();
    const script = getAiScriptPath();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-ai-'));
    const ext = path.extname(filename || 'audio.mp3') || '.mp3';
    const inPath = path.join(tmpDir, 'input' + ext);
    const outMid = path.join(tmpDir, 'output.mid');
    fs.writeFileSync(inPath, Buffer.from(b64Data, 'base64'));

    const send = (pct, msg) => {
      if (mainWindow) mainWindow.webContents.send('rms:ai-progress', { pct, msg });
    };
    send(2, '正在启动离线 AI 扒谱进程…');

    const proc = spawn(py, [script, '--mode', mode || 'lite', inPath, outMid], { windowsHide: true });
    let lastError = '';
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          const obj = JSON.parse(l);
          if (typeof obj.pct === 'number') send(obj.pct, obj.msg || '');
          if (obj.error) lastError = obj.error;
        } catch {}
      }
    });
    proc.stderr.on('data', (chunk) => {
      lastError = (lastError + chunk.toString('utf8')).slice(-800);
    });
    proc.on('error', (err) => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      resolve({ ok: false, error: err.message });
    });
    proc.on('close', (code) => {
      try {
        if (code === 0 && fs.existsSync(outMid)) {
          const midB64 = fs.readFileSync(outMid).toString('base64');
          send(100, '✅ AI 扒谱完成，正在生成红石图纸…');
          resolve({ ok: true, midB64 });
        } else {
          resolve({ ok: false, error: lastError || `AI 进程异常退出 (${code})` });
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

// Single instance lock so double-clicking .rms opens in the existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  pendingFilePath = extractFileArg(process.argv);
  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const fp = extractFileArg(argv);
      if (fp) sendFileToRenderer(fp);
    }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
