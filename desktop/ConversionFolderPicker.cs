using System;
using System.IO;
using System.Runtime.InteropServices;

// The .NET Framework FolderBrowserDialog only provides a tree. The Windows
// common item dialog also lets people paste a path and use the address bar.
internal static class ConversionFolderPicker
{
    const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800;
    const uint NoChangeDir = 8, FileSystemPath = 0x80058000;
    const int Cancelled = unchecked((int)0x800704C7);

    // Keep the SDK vtable order through GetResult / GetDisplayName.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint flags);
        void GetOptions(out uint flags);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem selection);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetResult(out IShellItem result);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    internal static string Show(IntPtr parent, string current)
    {
        var type = Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7"));
        var dialog = (IFileDialog)Activator.CreateInstance(type);
        IShellItem start = null, result = null;
        try {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist | NoChangeDir);
            dialog.SetTitle("选择 PPT 转换文件夹");
            dialog.SetOkButtonLabel("选择文件夹");
            Guid iid = typeof(IShellItem).GUID;
            if (Directory.Exists(current) && SHCreateItemFromParsingName(current,IntPtr.Zero,ref iid,out start)==0)
                dialog.SetFolder(start);
            int hr = dialog.Show(parent);
            if (hr == Cancelled) return null;
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out result);
            string path;
            result.GetDisplayName(FileSystemPath,out path);
            return path;
        } finally {
            if (result != null) Marshal.ReleaseComObject(result);
            if (start != null) Marshal.ReleaseComObject(start);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
