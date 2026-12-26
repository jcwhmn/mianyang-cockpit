@echo off
rem MIANYANG-55: supervise ?? wrapper(???? + append ???,? boss-wrap ???)?
rem ??: supervise-wrap.cmd boss | supervise-wrap.cmd qa
cd /d D:\code\mianyang\flow-engine
if "%~1"=="boss" goto boss
"C:\nvm4w\nodejs\node.exe" D:\code\mianyang\flow-engine\supervise.mjs --config D:\code\mianyang\flow-engine\project.yangzhou.yaml >> D:\data\mianyang\flow\yangzhou\supervise-qa-wrap.out.log 2>> D:\data\mianyang\flow\yangzhou\supervise-qa-wrap.err.log
goto :eof
:boss
"C:\nvm4w\nodejs\node.exe" D:\code\mianyang\flow-engine\supervise.mjs --name boss --config D:\code\mianyang\flow-engine\project.yangzhou.yaml >> D:\data\mianyang\flow\yangzhou\supervise-boss-wrap.out.log 2>> D:\data\mianyang\flow\yangzhou\supervise-boss-wrap.err.log
