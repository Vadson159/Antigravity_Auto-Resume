@echo off
setlocal EnableExtensions
title Auto-Resume - Uninstaller

set "DEST=%USERPROFILE%\.gemini\config\plugins\quota-auto-resume"
set "DATA_DIR=%USERPROFILE%\.gemini\config\quota-auto-resume"
set "EXIT_CODE=0"
set "WAS_INSTALLED=0"

echo ============================================================
echo   Auto-Resume for Antigravity - Uninstaller
echo ============================================================
echo.
echo   Plugin directory: %DEST%
echo   User data dir:    %DATA_DIR%
echo.

echo [1/3] Checking installed plugin...
if exist "%DEST%" (
  set "WAS_INSTALLED=1"
  echo       [OK] Installed plugin found.
) else (
  echo       [INFO] Plugin directory not found ^(already uninstalled^).
)
echo.

echo [2/3] Removing plugin files...
if "%WAS_INSTALLED%"=="1" (
  echo       [INFO] Removing plugin directory...
  rmdir /s /q "%DEST%" >nul 2>&1
  if exist "%DEST%" (
    echo       [ERROR] Failed to remove all files in the plugin directory.
    echo       [HINT]  Files may be in use by Antigravity or the running sidecar.
    echo               Close Antigravity and run uninstall.bat again.
    set "EXIT_CODE=1"
  ) else (
    echo       [OK] Plugin directory removed successfully.
  )
) else (
  echo       [SKIP] Nothing to remove.
)
echo.

echo [3/3] Checking user settings and state...
if not exist "%DATA_DIR%" goto :no_data_dir
echo       [INFO] User settings and queue data were preserved in:
echo              %DATA_DIR%
echo              (Delete this folder manually if you want a complete reset.)
goto :summary

:no_data_dir
echo       [INFO] No user settings directory found.

:summary
echo.
if "%EXIT_CODE%"=="0" (
  echo ============================================================
  if "%WAS_INSTALLED%"=="1" (
    echo   Uninstallation completed successfully!
  ) else (
    echo   Auto-Resume is already uninstalled.
  )
  echo ============================================================
) else (
  echo ============================================================
  echo   Uninstallation failed ^(exit code %EXIT_CODE%^).
  echo ============================================================
)
echo.
echo Press any key to exit...
pause >nul
endlocal & exit /b %EXIT_CODE%
