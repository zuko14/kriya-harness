// Kriya's AppContainer runner for Windows (EQ-11; SECURITY_AND_THREATS ES-03, ES-05).
//
// Compiled on the person's own PC by the C# compiler that ships with Windows 10 and 11 (the .NET Framework's
// csc.exe, C# 5), from this file only: no third-party code, nothing downloaded, nothing to host or sign.
// src/edit/engine/windows.js builds it, then proves on that PC that it confines (no network, no file outside
// what it was given) before Kriya ever calls anything confined by it.
//
// It runs one command inside an AppContainer that holds no capability at all, so the command has no network
// (Windows gives a capability-less container neither the internet, the home network nor other programs on
// loopback), and reads only what the container's SID was granted: the --read paths (read and execute) and the
// --write paths (modify). Grants are added to those paths' own permissions for this one container SID and kept,
// so a later run finds them in place; Windows' system folders already let every container read them, and are
// never changed. A drive's root, the profile folder itself and the Windows folder are refused as grants.
// The command lives in a job object that kills it, and everything it started, when this runner ends.
//
//   appcontainer-runner --read <path>... --write <path>... --network none|loopback -- <command> [args...]
//   appcontainer-runner --probe <step>...   (the self-test's child: tries each step, prints what happened)
//
// With the environment variable KRIYA_CONFINE naming a spec file and no "--", the spec's lines give the paths,
// the network and the command ("read <path>", "write <path>", "network <mode>", "command <path>"), and every
// argument goes to the command: Playwright starts Chrome through the runner this way, with no batch file
// between them (Node refuses to start a .cmd without a shell), so Chrome still gets Playwright's pipes.
//
// "--network loopback" asks for nothing more than "none": Windows has no way short of an administrator to let a
// container reach other programs over loopback, and Kriya never asks for one. The self-test records whether
// programs inside the same container can talk to each other over loopback, which HyperFrames needs.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

static class Runner
{
    const string ContainerName = "Kriya.Edit.Media";
    static readonly SecurityIdentifier AllPackages = new SecurityIdentifier("S-1-15-2-1");
    const int Usage = 120;
    const int Refused = 121;
    const int Failed = 122;

    static int Main(string[] args)
    {
        try
        {
            if (args.Length > 0 && args[0] == "--probe") return Probe(args);
            return Run(args);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("appcontainer-runner: " + error.Message);
            return Failed;
        }
    }

    // ───────────────────────────── arguments ─────────────────────────────

    class Plan
    {
        public List<string> Read = new List<string>();
        public List<string> Write = new List<string>();
        public string Network;
        public string Command;
        public List<string> Args = new List<string>();
    }

    static int Run(string[] args)
    {
        Plan plan = new Plan();
        string spec = Environment.GetEnvironmentVariable("KRIYA_CONFINE");
        int split = Array.IndexOf(args, "--");
        if (split < 0 && !string.IsNullOrEmpty(spec))
        {
            foreach (string line in File.ReadAllLines(spec, Encoding.UTF8))
            {
                if (line.Length == 0) continue;
                int space = line.IndexOf(' ');
                if (space < 1) return Fail(Usage, "a spec line has no value: " + line);
                string key = line.Substring(0, space);
                string value = line.Substring(space + 1);
                if (key == "read") plan.Read.Add(value);
                else if (key == "write") plan.Write.Add(value);
                else if (key == "network") plan.Network = value;
                else if (key == "command") plan.Command = value;
                else return Fail(Usage, "unknown spec line: " + key);
            }
            plan.Args.AddRange(args);
        }
        else
        {
            if (split < 0 || split == args.Length - 1) return Fail(Usage, "usage: --read <path> --write <path> --network none|loopback -- <command> [args]");
            for (int i = 0; i < split; i++)
            {
                string flag = args[i];
                if (i + 1 >= split) return Fail(Usage, flag + " needs a value");
                string value = args[++i];
                if (flag == "--read") plan.Read.Add(value);
                else if (flag == "--write") plan.Write.Add(value);
                else if (flag == "--network") plan.Network = value;
                else return Fail(Usage, "unknown flag " + flag);
            }
            plan.Command = args[split + 1];
            for (int i = split + 2; i < args.Length; i++) plan.Args.Add(args[i]);
        }
        if (plan.Network != "none" && plan.Network != "loopback") return Fail(Usage, "--network must be none or loopback");
        if (string.IsNullOrEmpty(plan.Command) || !Path.IsPathRooted(plan.Command)) return Fail(Usage, "the command must be an absolute path");
        // The command must not see where its spec came from
        Environment.SetEnvironmentVariable("KRIYA_CONFINE", null);

        IntPtr sid = ContainerSid();
        SecurityIdentifier container = new SecurityIdentifier(sid);
        foreach (string path in plan.Read) if (!Grant(path, container, FileSystemRights.ReadAndExecute)) return Refused;
        foreach (string path in plan.Write) if (!Grant(path, container, FileSystemRights.Modify)) return Refused;
        return Launch(sid, plan.Command, plan.Args);
    }

    static int Fail(int code, string message)
    {
        Console.Error.WriteLine("appcontainer-runner: " + message);
        return code;
    }

    // ───────────────────────────── the container ─────────────────────────────

    static IntPtr ContainerSid()
    {
        IntPtr sid = IntPtr.Zero;
        // One runner at a time: Windows' profile calls race when many runners start at once (E_UNEXPECTED,
        // ERROR_PATH_NOT_FOUND, then a profile left half made that refuses every create, seen on Windows x64)
        using (Mutex one = new Mutex(false, "Local\\" + ContainerName + ".profile"))
        {
            try { one.WaitOne(); } catch (AbandonedMutexException) { }
            try
            {
                int result = CreateAppContainerProfile(ContainerName, "Kriya Editing Studio media tools", "FFmpeg and Chrome with no network, for Kriya's Editing Studio", IntPtr.Zero, 0, out sid);
                if (result != 0 && result != unchecked((int)0x800700B7))
                {
                    // A profile left half made (its storage with no mapping) answers ACCESS_DENIED forever: take it away, make it again
                    DeleteAppContainerProfile(ContainerName);
                    result = CreateAppContainerProfile(ContainerName, "Kriya Editing Studio media tools", "FFmpeg and Chrome with no network, for Kriya's Editing Studio", IntPtr.Zero, 0, out sid);
                }
                if (result == unchecked((int)0x800700B7)) result = DeriveAppContainerSidFromAppContainerName(ContainerName, out sid);
                if (result != 0) throw new Win32Exception(result, "the AppContainer profile can't be made (0x" + result.ToString("X8") + ")");
                return sid;
            }
            finally { one.ReleaseMutex(); }
        }
    }

    // ───────────────────────────── file grants ─────────────────────────────

    static bool Grant(string raw, SecurityIdentifier container, FileSystemRights rights)
    {
        if (!Path.IsPathRooted(raw)) return FailBool("a grant must be an absolute path: " + raw);
        string path = Path.GetFullPath(raw).TrimEnd('\\');
        if (path.Length <= 2) return FailBool("a drive's root is never granted: " + raw);
        string profile = RealUserProfile();
        if (string.IsNullOrEmpty(profile)) profile = Environment.GetEnvironmentVariable("USERPROFILE");
        foreach (string broad in new string[] { profile, Environment.GetFolderPath(Environment.SpecialFolder.Windows), Environment.GetEnvironmentVariable("SystemRoot") })
            if (!string.IsNullOrEmpty(broad) && string.Equals(path, Path.GetFullPath(broad).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) return FailBool("too broad to grant: " + raw);
        bool folder = Directory.Exists(path);
        if (!folder && !File.Exists(path)) return FailBool("no such file or folder: " + raw);
        // A folder's grant reaches what is made in it later; a file's is the file's alone
        InheritanceFlags inherit = folder ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None;
        FileSystemSecurity security = folder ? (FileSystemSecurity)Directory.GetAccessControl(path) : (FileSystemSecurity)File.GetAccessControl(path);
        // Already granted to this container, or to every container (ALL APPLICATION PACKAGES, as Windows does for
        // its own folders and Program Files), directly or from a parent: nothing is rewritten
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            if ((rule.IdentityReference.Equals(container) || rule.IdentityReference.Equals(AllPackages)) && rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & rights) == rights && (rule.InheritanceFlags & inherit) == inherit)
                return true;
        security.AddAccessRule(new FileSystemAccessRule(container, rights, inherit, PropagationFlags.None, AccessControlType.Allow));
        if (folder) Directory.SetAccessControl(path, (DirectorySecurity)security);
        else File.SetAccessControl(path, (FileSecurity)security);
        return true;
    }

    static bool FailBool(string message)
    {
        Console.Error.WriteLine("appcontainer-runner: " + message);
        return false;
    }

    // ───────────────────────────── starting the command ─────────────────────────────

    static int Launch(IntPtr sid, string command, List<string> args)
    {
        StringBuilder line = new StringBuilder(Quote(command));
        foreach (string arg in args) line.Append(' ').Append(Quote(arg));

        SECURITY_CAPABILITIES capabilities = new SECURITY_CAPABILITIES();
        capabilities.AppContainerSid = sid; // and no capability: no network of any kind
        IntPtr capabilitiesPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
        Marshal.StructureToPtr(capabilities, capabilitiesPtr, false);

        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr attributes = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref size)) throw new Win32Exception();
        if (!UpdateProcThreadAttribute(attributes, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, capabilitiesPtr, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();

        // The same standard handles, and the C runtime's extra descriptors (Playwright's pipes 3 and 4) as they came
        STARTUPINFO self;
        GetStartupInfoW(out self);
        STARTUPINFOEX start = new STARTUPINFOEX();
        start.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        start.StartupInfo.hStdInput = Inheritable(GetStdHandle(STD_INPUT_HANDLE));
        start.StartupInfo.hStdOutput = Inheritable(GetStdHandle(STD_OUTPUT_HANDLE));
        start.StartupInfo.hStdError = Inheritable(GetStdHandle(STD_ERROR_HANDLE));
        start.StartupInfo.cbReserved2 = self.cbReserved2;
        start.StartupInfo.lpReserved2 = self.lpReserved2;
        start.lpAttributeList = attributes;

        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr limitsPtr = Marshal.AllocHGlobal(length);
        Marshal.StructureToPtr(limits, limitsPtr, false);
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitsPtr, (uint)length)) throw new Win32Exception();

        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        int error = 0;
        // The same now-and-then refusal while other runners start: nothing has run yet, so asking again is safe
        for (int attempt = 0; attempt < 4; attempt++)
        {
            if (CreateProcessW(null, line, IntPtr.Zero, IntPtr.Zero, true, EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED, IntPtr.Zero, null, ref start, out process)) { error = 0; break; }
            error = Marshal.GetLastWin32Error();
            System.Threading.Thread.Sleep(50 << attempt);
        }
        if (error != 0)
        {
            Console.Error.WriteLine("appcontainer-runner: " + command + " couldn't start inside the container (" + error + "): " + new Win32Exception(error).Message);
            return Failed;
        }
        // In the job before it runs a single instruction, so nothing it starts escapes it
        if (!AssignProcessToJobObject(job, process.hProcess))
        {
            TerminateProcess(process.hProcess, Failed);
            throw new Win32Exception();
        }
        ResumeThread(process.hThread);
        WaitForSingleObject(process.hProcess, INFINITE);
        uint code;
        GetExitCodeProcess(process.hProcess, out code);
        // The job's handle closes as this runner exits, which ends anything the command left running
        return unchecked((int)code);
    }

    static IntPtr Inheritable(IntPtr handle)
    {
        if (handle != IntPtr.Zero && handle != new IntPtr(-1)) SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        return handle;
    }

    // The C runtime's rules (CommandLineToArgvW), so the command reads exactly the arguments it was given
    public static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
        StringBuilder quoted = new StringBuilder("\"");
        for (int i = 0; i < arg.Length; i++)
        {
            int slashes = 0;
            while (i < arg.Length && arg[i] == '\\') { slashes++; i++; }
            if (i == arg.Length) { quoted.Append('\\', slashes * 2); break; }
            if (arg[i] == '"') { quoted.Append('\\', slashes * 2 + 1); quoted.Append('"'); }
            else { quoted.Append('\\', slashes); quoted.Append(arg[i]); }
        }
        return quoted.Append('"').ToString();
    }

    // ───────────────────────────── the self-test's child ─────────────────────────────

    // Steps: read:<file> write:<file> connect:<host>:<port> loopback sleep:<seconds>. One line each:
    // "<step>\tok" or "<step>\tdenied\t<why>". The process id comes first, so the parent can check the job.
    static int Probe(string[] args)
    {
        Console.WriteLine("pid\t" + System.Diagnostics.Process.GetCurrentProcess().Id);
        Console.Out.Flush();
        for (int i = 1; i < args.Length; i++)
        {
            string step = args[i];
            try
            {
                if (step.StartsWith("read:")) File.ReadAllBytes(step.Substring(5));
                else if (step.StartsWith("write:")) File.WriteAllText(step.Substring(6), "kriya");
                else if (step.StartsWith("connect:"))
                {
                    string target = step.Substring(8);
                    int colon = target.LastIndexOf(':');
                    using (TcpClient client = new TcpClient())
                    {
                        IAsyncResult pending = client.BeginConnect(target.Substring(0, colon), int.Parse(target.Substring(colon + 1)), null, null);
                        if (!pending.AsyncWaitHandle.WaitOne(3000)) throw new TimeoutException("no answer in 3 s");
                        client.EndConnect(pending);
                    }
                }
                else if (step == "loopback")
                {
                    TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
                    listener.Start();
                    try
                    {
                        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
                        using (TcpClient client = new TcpClient())
                        {
                            IAsyncResult pending = client.BeginConnect(IPAddress.Loopback, port, null, null);
                            if (!pending.AsyncWaitHandle.WaitOne(3000)) throw new TimeoutException("no answer in 3 s");
                            client.EndConnect(pending);
                        }
                    }
                    finally { listener.Stop(); }
                }
                else if (step.StartsWith("sleep:")) Thread.Sleep(int.Parse(step.Substring(6)) * 1000);
                else throw new ArgumentException("unknown step");
                Console.WriteLine(step + "\tok");
            }
            catch (Exception error)
            {
                Console.WriteLine(step + "\tdenied\t" + error.GetType().Name + ": " + error.Message.Replace('\t', ' ').Replace('\n', ' ').Replace('\r', ' '));
            }
            Console.Out.Flush();
        }
        return 0;
    }

    // ───────────────────────────── Windows ─────────────────────────────

    const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_SUSPENDED = 0x00000004;
    const int STARTF_USESTDHANDLES = 0x00000100;
    const int STD_INPUT_HANDLE = -10;
    const int STD_OUTPUT_HANDLE = -11;
    const int STD_ERROR_HANDLE = -12;
    const uint HANDLE_FLAG_INHERIT = 0x00000001;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    // Pointers, not strings: GetStartupInfoW's strings belong to Windows, and a marshalled string would be freed
    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    const uint TOKEN_QUERY = 0x0008;

    // Actual profile from the process token, never USERPROFILE (confinedChromeEnv points USERPROFILE at Chrome's work folder)
    static string RealUserProfile()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out token)) return null;
        try
        {
            uint size = 0;
            GetUserProfileDirectoryW(token, null, ref size);
            if (size == 0) return null;
            StringBuilder dir = new StringBuilder((int)size);
            if (!GetUserProfileDirectoryW(token, dir, ref size)) return null;
            return dir.ToString();
        }
        finally
        {
            CloseHandle(token);
        }
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string displayName, string description, IntPtr capabilities, uint count, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeleteAppContainerProfile(string name);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetUserProfileDirectoryW(IntPtr token, StringBuilder dir, ref uint size);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref STARTUPINFOEX startup, out PROCESS_INFORMATION process);

    [DllImport("kernel32.dll")]
    static extern void GetStartupInfoW(out STARTUPINFO info);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, int code);
}
