@echo off
setlocal EnableExtensions
title Auto-Resume - Installer

set "SRC=%~dp0"
if "%SRC:~-1%"=="\" set "SRC=%SRC:~0,-1%"
set "DEST=%USERPROFILE%\.gemini\config\plugins\quota-auto-resume"
set "LOG_FILE="
if defined TEMP set "LOG_FILE=%TEMP%\quota-auto-resume-install.log"
set "EXIT_CODE=0"
set "LOCK_CREATED=0"
set "IS_UPDATE=0"

echo ============================================================
echo   Auto-Resume for Antigravity - Installer
echo ============================================================
echo.
echo   Source:      %SRC%
echo   Destination: %DEST%
echo.

echo [1/5] Checking source files and environment...
if not exist "%SRC%\plugin.json" (
  echo       [ERROR] plugin.json was not found in the source directory.
  echo       Please run install.bat from the plugin repository folder.
  set "EXIT_CODE=1"
  goto :finish
)
if not exist "%SRC%\sidecars\quota_auto_resume\server.mjs" (
  echo       [ERROR] Sidecar files were not found in the source directory.
  echo       Please run install.bat from the plugin repository folder.
  set "EXIT_CODE=1"
  goto :finish
)
echo       [OK] Source files verified.

set "NODE_VER="
for /f "delims=" %%V in ('node -v 2^>nul') do set "NODE_VER=%%V"
if defined NODE_VER (
  echo       [OK] Node.js detected: %NODE_VER% ^(requires Node.js ^>= 22.5^)
) else (
  echo       [WARN] Node.js was not found in PATH ^(Node.js ^>= 22.5 is required^).
)
echo.

echo [2/5] Preparing destination directory...
if exist "%DEST%" (
  set "IS_UPDATE=1"
  echo       [INFO] Existing installation found - updating files in place.
) else (
  echo       [INFO] Creating plugin directory...
  mkdir "%DEST%" >nul 2>&1
  if errorlevel 1 (
    echo       [ERROR] Failed to create destination directory.
    set "EXIT_CODE=1"
    goto :finish
  )
  echo       [OK] Destination directory created.
)

echo updating>"%DEST%\.update-in-progress" 2>nul
if errorlevel 1 (
  echo       [ERROR] Cannot write to destination directory.
  set "EXIT_CODE=1"
  goto :finish
)
if not exist "%DEST%\.update-in-progress" (
  echo       [ERROR] Failed to create update lock file.
  set "EXIT_CODE=1"
  goto :finish
)
set "LOCK_CREATED=1"
echo       [OK] Update lock created ^(pausing sidecar auto-reload during copy^).
echo.

echo [3/5] Copying plugin files...
if defined LOG_FILE (
  robocopy "%SRC%" "%DEST%" /MIR /XD .git .github docs tests types node_modules /XF .gitignore .gitattributes jsconfig.json install.bat install.sh uninstall.bat uninstall.sh .update-in-progress /R:3 /W:2 >"%LOG_FILE%" 2>&1
) else (
  robocopy "%SRC%" "%DEST%" /MIR /XD .git .github docs tests types node_modules /XF .gitignore .gitattributes jsconfig.json install.bat install.sh uninstall.bat uninstall.sh .update-in-progress /R:3 /W:2 >nul 2>&1
)
set "RC=%ERRORLEVEL%"

if %RC% GEQ 8 (
  echo       [ERROR] File copy failed ^(robocopy exit code %RC%^).
  set "EXIT_CODE=%RC%"
  goto :copy_failed
)

if defined LOG_FILE if exist "%LOG_FILE%" del /q "%LOG_FILE%" >nul 2>&1

set /a "FILES_COPIED=RC & 1"
if "%IS_UPDATE%"=="0" (
  echo       [OK] Plugin files copied successfully.
) else if "%FILES_COPIED%"=="1" (
  echo       [OK] Plugin files updated successfully.
) else (
  echo       [OK] Destination is synchronized and up to date.
)
echo.

echo [4/5] Verifying installed files...
set "MISSING=0"
for %%F in ("plugin.json" "hooks.json" "mcp_config.json" "scripts\quota-hook.mjs" "scripts\pre-invocation-hook.mjs" "scripts\mcp-server.mjs" "scripts\auto-resume-cli.mjs" "skills\auto-resume\SKILL.md" "sidecars\quota_auto_resume\sidecar.json" "sidecars\quota_auto_resume\server.mjs" "sidecars\quota_auto_resume\version.mjs" "sidecars\quota_auto_resume\hook_store.mjs" "sidecars\quota_auto_resume\scheduler_tasks.mjs" "sidecars\quota_auto_resume\scheduler_signals.mjs" "sidecars\quota_auto_resume\scheduler_execution.mjs" "sidecars\quota_auto_resume\scheduler_views.mjs" "sidecars\quota_auto_resume\conversation_discovery.mjs" "sidecars\quota_auto_resume\mcp_app_ui.mjs" "sidecars\quota_auto_resume\mcp_app_settings.mjs" "sidecars\quota_auto_resume\prompt_expander.mjs" "sidecars\quota_auto_resume\queue_policy.mjs" "sidecars\quota_auto_resume\state_store.mjs" "sidecars\quota_auto_resume\widget_shared.mjs" "sidecars\quota_auto_resume\ui\sidebar.html" "sidecars\quota_auto_resume\ui\sidebar_core.js" "sidecars\quota_auto_resume\ui\widget_studio.js" "sidecars\quota_auto_resume\cdp\client.mjs" "sidecars\quota_auto_resume\cdp\dom_scanner.mjs" "sidecars\quota_auto_resume\cdp\widget_assets.mjs" "sidecars\quota_auto_resume\cdp\widget_renderer.mjs" "sidecars\quota_auto_resume\cdp\widget_observer.mjs" "sidecars\quota_auto_resume\cdp\launcher.mjs" "assets\logo.svg") do (
  if exist "%DEST%\%%~F" (
    echo       [OK] %%~F
  ) else (
    echo       [ERROR] Missing expected file: %%~F
    set "MISSING=1"
  )
)

if "%MISSING%"=="1" (
  echo       [ERROR] Verification failed: one or more required files are missing.
  set "EXIT_CODE=1"
  goto :cleanup
)

set /a FILE_COUNT=0
for /r "%DEST%" %%I in (*) do (
  if /i not "%%~nxI"==".update-in-progress" set /a FILE_COUNT+=1
)
echo       [OK] Verified core components ^(%FILE_COUNT% total files installed^).
echo.

echo [5/5] Finalizing installation...
if exist "%DEST%\.update-in-progress" (
  del /q "%DEST%\.update-in-progress" >nul 2>&1
)
set "LOCK_CREATED=0"
echo       [OK] Update lock removed.
goto :finish

:copy_failed
if defined LOG_FILE if exist "%LOG_FILE%" echo       See log for details: %LOG_FILE%

:cleanup
if "%LOCK_CREATED%"=="1" (
  if exist "%DEST%\.update-in-progress" (
    del /q "%DEST%\.update-in-progress" >nul 2>&1
  )
)

:finish
echo.
if "%EXIT_CODE%"=="0" (
  echo ============================================================
  echo   Installation completed successfully!
  echo ============================================================
  echo.
  echo Next steps in Antigravity:
  echo   1. Open Customizations ^> Installed and make sure "Auto-Resume" is enabled.
  echo   2. Enable the "Auto-Resume" sidecar/extension in Antigravity Settings ^> Extensions.
  echo   3. ^(Optional, for the inline checkbox directly inside chat messages^) launch Antigravity with:
  echo      --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
) else (
  echo ============================================================
  echo   Installation failed ^(exit code %EXIT_CODE%^).
  echo ============================================================
)
echo.
echo Press any key to exit...
pause >nul
endlocal & exit /b %EXIT_CODE%
