import { app, BrowserWindow, Menu, session, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

// Pick the native icon format per OS (Windows uses .ico; macOS & Linux use .png)
const ICON_PATH = path.join(ROOT_DIR, 'assets', IS_WIN ? 'icon.ico' : 'icon.png');

app.setName('My MTG Collection');

// Give Windows a dedicated AppUserModelId so pinning to the Taskbar works cleanly
if (IS_WIN && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('com.mtgarenavault.desktop');
}

// When packaged into an installer/AppImage/.app bundle, store vault.json in the OS userData folder
// (since the packaged bundle is read-only). When run from source, keep using <project>/data.
if (app.isPackaged && !process.env.VAULT_DATA_DIR) {
  process.env.VAULT_DATA_DIR = path.join(app.getPath('userData'), 'data');
}

let mainWindow = null;
let serverInstance = null;
let activePort = null;
let flushVaultSyncRef = () => {};

// Single-instance lock: launching again focuses the existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else if (activePort) {
      openMainWindow(activePort);
    }
  });
}

function isLocalAppUrl(url, port) {
  if (!url) return false;
  if (port) {
    return url.startsWith(`http://localhost:${port}`) || url.startsWith(`http://127.0.0.1:${port}`);
  }
  return url.startsWith('http://localhost:') || url.startsWith('http://127.0.0.1:');
}

function buildAppMenu() {
  const template = [
    ...(IS_MAC
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : [
          {
            label: 'File',
            submenu: [{ role: 'quit', label: 'Exit My MTG Collection' }],
          },
        ]),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    ...(IS_MAC
      ? [
          {
            label: 'Window',
            submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
          },
        ]
      : []),
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function ensureServerStarted() {
  if (serverInstance && activePort) return activePort;
  const serverModule = await import('../server/index.js');
  flushVaultSyncRef = serverModule.flushVaultSync;

  // Prefer port 3456, fall back to any open ephemeral port if 3456 is busy
  try {
    const started = await serverModule.startServer({ port: 3456, serveStatic: true });
    serverInstance = started.server;
    activePort = started.port;
  } catch {
    const started = await serverModule.startServer({ port: 0, serveStatic: true });
    serverInstance = started.server;
    activePort = started.port;
  }
  return activePort;
}

async function openMainWindow(port) {
  const hasIcon = fs.existsSync(ICON_PATH);

  mainWindow = new BrowserWindow({
    title: 'My MTG Collection',
    width: 1460,
    height: 920,
    minWidth: 720,
    minHeight: 540,
    backgroundColor: '#1f130a',
    ...(hasIcon ? { icon: ICON_PATH } : {}),
    autoHideMenuBar: !IS_MAC,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  // Tell Windows the exact relaunch command, icon, and AppUserModelId so pinning to the
  // Taskbar always launches My MTG Collection directly and never needs re-pinning after updates.
  if (IS_WIN && typeof mainWindow.setAppDetails === 'function') {
    mainWindow.setAppDetails({
      appId: 'com.mtgarenavault.desktop',
      appIconPath: ICON_PATH,
      appIconIndex: 0,
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${ROOT_DIR}"`,
      relaunchDisplayName: 'My MTG Collection',
    });
  }

  // Open external links (Scryfall, Archidekt, TCGplayer, Card Kingdom, etc.) in the system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      if (!isLocalAppUrl(url, port)) {
        shell.openExternal(url);
        return { action: 'deny' };
      }
    }
    return { action: 'allow' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if ((url.startsWith('http://') || url.startsWith('https://')) && !isLocalAppUrl(url, port)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`http://localhost:${port}`);
}

async function bootstrap() {
  // Set Dock icon on macOS when running from source
  if (IS_MAC && app.dock && fs.existsSync(ICON_PATH)) {
    try {
      app.dock.setIcon(ICON_PATH);
    } catch {
      // ignore if dock icon fails on headless/older macOS
    }
  }

  // Allow camera/media access for our local localhost app so Live Camera Card Scanning works on all OSes
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL() || '';
    if (permission === 'media' && isLocalAppUrl(url)) {
      callback(true);
      return;
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const url = webContents?.getURL() || '';
    return permission === 'media' && isLocalAppUrl(url);
  });

  buildAppMenu();
  const port = await ensureServerStarted();
  await openMainWindow(port);
}

app.whenReady().then(bootstrap);

// Standard macOS behavior: clicking the Dock icon re-creates a window if none are open
app.on('activate', async () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    const port = await ensureServerStarted();
    await openMainWindow(port);
  }
});

app.on('before-quit', () => {
  flushVaultSyncRef();
  if (serverInstance) {
    try {
      serverInstance.close();
    } catch {
      // ignore
    }
    serverInstance = null;
  }
});

app.on('window-all-closed', () => {
  flushVaultSyncRef();
  if (!IS_MAC) {
    if (serverInstance) {
      try {
        serverInstance.close();
      } catch {
        // ignore
      }
      serverInstance = null;
    }
    app.quit();
  }
});
