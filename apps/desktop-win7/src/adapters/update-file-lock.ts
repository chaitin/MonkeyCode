/**
 * [INPUT]: 依赖 C# 2.0 与 Windows 7 文件句柄、共享权限和文件信息 API。
 * [OUTPUT]: 提供Windows 文件及父目录锁，拒绝重解析点与并发改写。
 * [POS]: Win7 更新安全边界；任何验证失败都拒绝安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 以 C# 2.0 语法供 PowerShell 2.0 的 Add-Type 编译。
// 锁住每一级父目录，保证签名、版本信息和进程启动使用同一路径。
export const updateFileLockSource = String.raw`
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public sealed class MonkeyAIUpdateFileLock : IDisposable {
  [StructLayout(LayoutKind.Sequential)]
  private struct FileInformation {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
    public uint VolumeSerialNumber, FileSizeHigh, FileSizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation info);
  private readonly List<SafeFileHandle> directories = new List<SafeFileHandle>();
  public FileStream Stream;
  public readonly string Path;

  private static SafeFileHandle Open(string path, bool directory) {
    // 仅共享读权限，拒绝写入、删除和重命名。
    // 目录句柄必须包含 FILE_LIST_DIRECTORY，单读属性不参与共享权限校验。
    SafeFileHandle handle = CreateFile(path, directory ? 0x81u : 0x80000000u, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle.IsInvalid) {
      int error = Marshal.GetLastWin32Error();
      handle.Dispose();
      throw new System.ComponentModel.Win32Exception(error, "Cannot lock update path");
    }
    FileInformation info;
    if (!GetFileInformationByHandle(handle, out info) || (info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory) {
      handle.Dispose();
      throw new IOException("Update path must not contain reparse points or non-regular files");
    }
    return handle;
  }
  public MonkeyAIUpdateFileLock(string file) {
    Path = System.IO.Path.GetFullPath(file);
    if (Path.Length < 4 || !Char.IsLetter(Path[0]) || Path[1] != ':' || Path[2] != '\\') throw new IOException("Update must be on a local drive");
    string[] parts = Path.Substring(3).Split('\\');
    foreach (string part in parts) {
      if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") || part.IndexOf(':') >= 0) throw new IOException("Ambiguous update path");
    }
    try {
      string parent = Path.Substring(0, 3);
      directories.Add(Open(parent, true));
      for (int i = 0; i < parts.Length - 1; i++) {
        parent = System.IO.Path.Combine(parent, parts[i]);
        directories.Add(Open(parent, true));
      }
      SafeFileHandle handle = Open(Path, false);
      try { Stream = new FileStream(handle, FileAccess.Read); }
      catch { handle.Dispose(); throw; }
    } catch { Dispose(); throw; }
  }
  public string Sha512() {
    Stream.Position = 0;
    using (System.Security.Cryptography.SHA512 hash = System.Security.Cryptography.SHA512.Create()) {
      return Convert.ToBase64String(hash.ComputeHash(Stream));
    }
  }
  public void Dispose() {
    if (Stream != null) { Stream.Dispose(); Stream = null; }
    for (int i = directories.Count - 1; i >= 0; i--) directories[i].Dispose();
    directories.Clear();
  }
}
`
