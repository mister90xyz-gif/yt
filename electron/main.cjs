const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

let mainWindow = null;
let serverProc = null;

function startBackendServer() {
  const isDev = !app.isPackaged;
  if (isDev) {
    // In dev mode, npm run electron:dev starts Express + Vite concurrently
    return;
  }

  const serverEntry = path.join(process.resourcesPath, 'app.asar.unpacked', 'server.ts');
  serverProc = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: 'inherit',
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'StudioTube',
    backgroundColor: '#0f0f0f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadURL('http://127.0.0.1:3000');

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('studio:select-directory', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('studio:reveal-in-folder', async (_event, targetPath) => {
  if (typeof targetPath !== 'string' || !targetPath) return false;
  shell.showItemInFolder(path.resolve(targetPath));
  return true;
});

app.whenReady().then(() => {
  startBackendServer();
  setTimeout(createWindow, app.isPackaged ? 1200 : 300);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (serverProc) {
    serverProc.kill('SIGTERM');
    serverProc = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
