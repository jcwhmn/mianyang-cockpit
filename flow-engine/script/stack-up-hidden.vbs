' MIANYANG: stack-up 静默启动器 —— 计划任务跑这个,不弹任何控制台窗口。
' 纪律:常驻进程一律静默(windowsHide / Hidden),弹窗即 bug。
CreateObject("WScript.Shell").Run _
  "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""D:\code\mianyang\flow-engine\script\stack-up.ps1""", 0, False