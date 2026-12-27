param([int]$Seconds = 90, [switch]$SelfTest)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  public delegate void Cb(IntPtr h, uint ev, IntPtr hwnd, int idObj, int idChild, uint t, uint th);
  [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint eMin,uint eMax,IntPtr hmod,Cb cb,uint pProc,uint idThr,uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}
"@
$script:out = New-Object System.Collections.ArrayList
$cb = [W+Cb]{
  param($h,$ev,$hwnd,$idObj,$idChild,$t,$th)
  if($idObj -ne 0){ return }
  if(-not [W]::IsWindowVisible($hwnd)){ return }
  $sb = New-Object System.Text.StringBuilder 512
  [void][W]::GetWindowText($hwnd,$sb,512); $title = $sb.ToString()
  if(-not $title){ return }
  $c = New-Object System.Text.StringBuilder 256
  [void][W]::GetClassName($hwnd,$c,256)
  $procId = 0; [void][W]::GetWindowThreadProcessId($hwnd,[ref]$procId)
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  [void]$script:out.Add(("{0:HH:mm:ss.fff} pid={1} name={2} class={3} title={4}" -f (Get-Date),$procId,$p.ProcessName,$c.ToString(),$title))
}
$hook = [W]::SetWinEventHook(0x8002,0x8002,[IntPtr]::Zero,$cb,0,0,0)
if($SelfTest){ Start-Process notepad; # silent-allow(自测故意弹窗,采样器自校准) Start-Sleep -Milliseconds 2500; Stop-Process -Name notepad -ErrorAction SilentlyContinue }
$end=(Get-Date).AddSeconds($Seconds)
while((Get-Date) -lt $end){ [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 40 }
$script:out | Select-Object -Unique
