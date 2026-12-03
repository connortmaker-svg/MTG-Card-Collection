$ProjectDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ElectronExe = Join-Path $ProjectDir "node_modules\electron\dist\electron.exe"
$IconPath = Join-Path $ProjectDir "assets\icon.ico"
$AppUserModelId = "com.mtgarenavault.desktop"

if (-not (Test-Path $ElectronExe)) {
  Write-Error "Electron executable not found at $ElectronExe. Run 'npm install' first."
  exit 1
}

# Stamp System.AppUserModel.ID onto .lnk files so Windows Taskbar matches the pinned icon
# to the running Electron window (no duplicate icon, no re-pinning needed).
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ShortcutAppIdHelper {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  private struct PropertyKey {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Explicit)]
  private struct PropVariant : IDisposable {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pwszVal;
    public void Dispose() {
      if (pwszVal != IntPtr.Zero) {
        Marshal.FreeCoTaskMem(pwszVal);
        pwszVal = IntPtr.Zero;
      }
    }
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PropertyKey pkey);
    int GetValue(ref PropertyKey key, out PropVariant pv);
    int SetValue(ref PropertyKey key, ref PropVariant pv);
    int Commit();
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHGetPropertyStoreFromParsingName(
    string pszPath,
    IntPtr pbc,
    uint flags,
    [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    out IPropertyStore ppv
  );

  public static void SetAppUserModelId(string lnkPath, string appId) {
    IPropertyStore store;
    SHGetPropertyStoreFromParsingName(lnkPath, IntPtr.Zero, 2 /* GPS_READWRITE */, typeof(IPropertyStore).GUID, out store);
    var key = new PropertyKey {
      fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
      pid = 5 // System.AppUserModel.ID
    };
    var pv = new PropVariant { vt = 31 /* VT_LPWSTR */, pwszVal = Marshal.StringToCoTaskMemUni(appId) };
    try {
      Marshal.ThrowExceptionForHR(store.SetValue(ref key, ref pv));
    } finally {
      pv.Dispose();
    }
    Marshal.ThrowExceptionForHR(store.Commit());
    Marshal.ReleaseComObject(store);
  }
}
"@

$WshShell = New-Object -ComObject WScript.Shell

$Locations = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) "My MTG Collection.lnk"),
  (Join-Path ([Environment]::GetFolderPath('Programs')) "My MTG Collection.lnk"),
  (Join-Path $ProjectDir "My MTG Collection.lnk")
)

# If already pinned to Taskbar, update that pinned shortcut in place too
$TaskBarDir = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
foreach ($PinnedName in @("My MTG Collection.lnk", "MTG Arena Vault.lnk")) {
  $PinnedLnk = Join-Path $TaskBarDir $PinnedName
  if (Test-Path $PinnedLnk) {
    $Locations += $PinnedLnk
  }
}

foreach ($LnkPath in $Locations) {
  $Shortcut = $WshShell.CreateShortcut($LnkPath)
  $Shortcut.TargetPath = $ElectronExe
  $Shortcut.Arguments = "`"$ProjectDir`""
  $Shortcut.WorkingDirectory = $ProjectDir
  $Shortcut.IconLocation = "$IconPath,0"
  $Shortcut.Description = "My MTG Collection — Magic: The Gathering Collection & Commander Deck Studio"
  $Shortcut.Save()
  [ShortcutAppIdHelper]::SetAppUserModelId($LnkPath, $AppUserModelId)
  Write-Output "Updated shortcut with AppUserModelId: $LnkPath"
}
