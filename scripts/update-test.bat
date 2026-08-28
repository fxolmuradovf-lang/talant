@echo off
rem Ҳеч нарса юкламайди: файлларни текширади, расмларни _out папкасига чиқаради,
rem мослик ҳисоботини _out\report.csv га ёзади. Биринчи марта шуни ишлатинг.
chcp 65001 >nul
cd /d "%~dp0"
call "%~dp0update.bat" --dry-run --limit 30
