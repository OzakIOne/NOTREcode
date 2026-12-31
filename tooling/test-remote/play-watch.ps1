# Is someone playing on this Windows PC? Read by play-watch.sh, which starts it
# from Linux and decides. Nothing is installed, no admin rights are needed.
#
# Every 10 seconds one line: FULLSCREEN LOAD OWN INPUT_AGE
#   FULLSCREEN  1 when a program fills the screen, else 0
#   LOAD        graphics load of all programs in percent since the line before
#   OWN         the part of LOAD that is this PC's own Linux side (WSL), 0 when
#               that cannot be told: then all of it counts as someone's
#   INPUT_AGE   seconds since the last key, mouse or controller input
# or "unknown" when Windows does not answer. It reads numbers only, never the
# window of a program or its name. The one thing it looks up is the WSL machine.
$ErrorActionPreference = 'Stop'
$every = 10
(Get-Process -Id $PID).PriorityClass = 'BelowNormal'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PlayWatch {
  [StructLayout(LayoutKind.Sequential)]
  struct LastInput { public uint size; public uint time; }
  [StructLayout(LayoutKind.Sequential)]
  struct Pad { public uint packet; public ulong buttons; public uint sticks; }
  [StructLayout(LayoutKind.Sequential)]
  struct Item { public IntPtr name; public uint status; public double value; }

  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("xinput1_4.dll")] static extern uint XInputGetState(uint pad, out Pad state);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
  static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
  static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")]
  static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr items);

  // The process number of the program that runs the WSL machine, 0 when it is not known.
  public static int Own;

  static IntPtr query, counter;
  static readonly uint[] packets = new uint[4];
  static uint padTime;
  static bool padSeen;

  static uint Now() { return unchecked((uint)Environment.TickCount); }

  static void Check(uint code) {
    if (code != 0) throw new InvalidOperationException("pdh " + code.ToString("x"));
  }

  public static void Open() {
    Check(PdhOpenQueryW(null, IntPtr.Zero, out query));
    Check(PdhAddEnglishCounterW(query, @"\GPU Engine(*engtype_3D)\Utilization Percentage", IntPtr.Zero, out counter));
    Check(PdhCollectQueryData(query));
    Controllers();
  }

  // The load of all programs together and the part of Own, as averages since
  // the last call. Windows names each value `pid_<process number>_luid_...`.
  static double Load(out double own) {
    own = 0;
    Check(PdhCollectQueryData(query));
    uint size = 0, count;
    uint code = PdhGetFormattedCounterArrayW(counter, 0x200, ref size, out count, IntPtr.Zero);
    if (code != 0x800007D2) Check(code);
    if (size == 0) throw new InvalidOperationException("no graphics counter");
    IntPtr items = Marshal.AllocHGlobal((int)size);
    try {
      Check(PdhGetFormattedCounterArrayW(counter, 0x200, ref size, out count, items));
      double sum = 0;
      int width = Marshal.SizeOf(typeof(Item));
      for (int i = 0; i < count; i++) {
        Item item = (Item)Marshal.PtrToStructure(new IntPtr(items.ToInt64() + (long)i * width), typeof(Item));
        // A program that just started or ended has no value yet.
        if (item.status > 1) continue;
        sum += item.value;
        if (Own > 0 && Marshal.PtrToStringUni(item.name).StartsWith("pid_" + Own + "_", StringComparison.Ordinal)) own += item.value;
      }
      return sum;
    } finally { Marshal.FreeHGlobal(items); }
  }

  // Windows does not count a controller as input. Its packet number changes
  // with every button and stick movement.
  static void Controllers() {
    for (uint i = 0; i < 4; i++) {
      Pad pad;
      if (XInputGetState(i, out pad) != 0 || pad.packet == packets[i]) continue;
      packets[i] = pad.packet;
      padTime = Now();
      padSeen = true;
    }
  }

  public static string Line() {
    int state;
    if (SHQueryUserNotificationState(out state) != 0) return "unknown";
    LastInput input = new LastInput();
    input.size = (uint)Marshal.SizeOf(typeof(LastInput));
    if (!GetLastInputInfo(ref input)) return "unknown";
    uint age = unchecked(Now() - input.time);
    Controllers();
    if (padSeen) age = Math.Min(age, unchecked(Now() - padTime));
    // 2 a program fills the screen, 3 a full-screen game, 4 a presentation,
    // 7 a full-screen Store app.
    bool full = state == 2 || state == 3 || state == 4 || state == 7;
    double own;
    double load = Load(out own);
    return (full ? 1 : 0) + " " + (int)Math.Round(load) + " " + (int)Math.Round(own) + " " + age / 1000;
  }
}
'@

# Windows gives the graphics load of the WSL machine to the program that runs it, a `vmwp.exe`, and none to `vmmemWSL`.
# Every virtual machine has a `vmwp.exe`: ours is the one that started `vmmemWSL`.
$vms = @(Get-CimInstance Win32_Process -Filter "Name = 'vmmemWSL' OR Name = 'vmwp.exe'" -ErrorAction SilentlyContinue)
$wsl = @($vms | Where-Object { $_.Name -eq 'vmmemWSL' })
$runs = @($vms | Where-Object { $_.Name -eq 'vmwp.exe' -and $wsl.Count -eq 1 -and $_.ProcessId -eq $wsl[0].ParentProcessId })
if ($runs.Count -eq 1) { [PlayWatch]::Own = $runs[0].ProcessId }
[PlayWatch]::Open()
while ($true) {
  Start-Sleep -Seconds $every
  try { $line = [PlayWatch]::Line() } catch { $line = 'unknown' }
  # Fails when nobody reads any more, which ends this program.
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
