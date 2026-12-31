#define Product "可页"
[Setup]
AppId=ClasspageStudio.Desktop
ChangesAssociations=yes
AppName={#Product}
AppPublisher=项目作者（GitHub 账号）：BooksBoss17
AppPublisherURL=https://github.com/BooksBoss17/Keye
AppSupportURL=https://github.com/BooksBoss17/Keye/issues
AppVersion=1.26.43
AppMutex=Keye.Desktop.Editor
SetupMutex=Keye.Desktop.Setup
DefaultDirName={userdesktop}\可页
DefaultGroupName={#Product}
UsePreviousGroup=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
WizardStyle=modern
OutputDir={#BuildRoot}
OutputBaseFilename=Keye-Setup-x64
SetupIconFile=..\studio.ico
WizardImageFile=wizard-brand.bmp
WizardSmallImageFile=wizard-symbol.bmp
UninstallDisplayIcon={app}\Keye.exe
UninstallDisplayName={#Product}
Compression=lzma2
SolidCompression=yes
CloseApplications=no
RestartApplications=no
; An earlier selection must not re-create MCPs disconnected in the editor.
UsePreviousTasks=no
; Show the choice on upgrades too, prefilled with the last successful location.
DisableDirPage=no
UsePreviousAppDir=yes
DisableWelcomePage=no
ShowLanguageDialog=no

[Tasks]
Name: codex; Description: "Codex"; GroupDescription: "为以下 Agent 额外登记可页 MCP（已有登记自动保留）"; Check: HasCodex; Flags: unchecked
Name: dsh; Description: "DeepSeek Harness 桌面版"; GroupDescription: "为以下 Agent 额外登记可页 MCP（已有登记自动保留）"; Check: HasDSH; Flags: unchecked
Name: workbuddy; Description: "WorkBuddy"; GroupDescription: "为以下 Agent 额外登记可页 MCP（已有登记自动保留）"; Check: HasWorkBuddy; Flags: unchecked
Name: claude; Description: "Claude Code（本机）"; GroupDescription: "为以下 Agent 额外登记可页 MCP（已有登记自动保留）"; Check: HasClaudeCode; Flags: unchecked
Name: desktopicon; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式"

[Dirs]
Name: "{app}\转换文件"

[Files]
#include BuildRoot + "\files.iss"
Source: "{#BuildRoot}\payload\Keye.exe"; DestDir: "{app}"; DestName: "ClasspageStudio.exe"; Flags: ignoreversion onlyifdoesntexist; Check: FileExists(ExpandConstant('{app}\ClasspageStudio.exe'))
Source: "{#BuildRoot}\net48.exe"; Flags: dontcopy
Source: "{#BuildRoot}\webview.exe"; Flags: dontcopy

[Registry]
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide"; ValueType: string; ValueData: "可页幻灯片"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide\DefaultIcon"; ValueType: string; ValueData: """{app}\app\ui\htmlppt.ico"",0"
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide\shell"; ValueType: string; ValueData: "open"
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide\shell\open\command"; ValueType: string; ValueData: """{app}\Keye.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide\Application"; ValueType: string; ValueName: "ApplicationName"; ValueData: "{#Product}"
Root: HKCU; Subkey: "Software\Classes\ClasspageStudio.Slide\Application"; ValueType: string; ValueName: "ApplicationIcon"; ValueData: """{app}\Keye.exe"",0"
; Per-user Open With registration. Always refresh the quoted command after a move or upgrade.
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "{#Product}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\DefaultIcon"; ValueType: string; ValueData: """{app}\Keye.exe"",0"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\shell"; Flags: uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\shell\open"; Flags: uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\shell\open\command"; ValueType: string; ValueData: """{app}\Keye.exe"" ""%1"""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\SupportedTypes"; ValueType: string; ValueName: ".htmlppt"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\SupportedTypes"; ValueType: string; ValueName: ".html"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\SupportedTypes"; ValueType: string; ValueName: ".ppt"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\Applications\Keye.exe\SupportedTypes"; ValueType: string; ValueName: ".pptx"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\App Paths\Keye.exe"; ValueType: string; ValueData: "{app}\Keye.exe"; Flags: uninsdeletevalue uninsdeletekeyifempty
; Only nominate our own extension in Default Apps. Do not claim PPT, PPTX or browser defaults.
Root: HKCU; Subkey: "Software\ClasspageStudio\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "{#Product}"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\ClasspageStudio\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "用可页打开、编辑和放映 HTMLPPT 互动幻灯片。"
Root: HKCU; Subkey: "Software\ClasspageStudio\Capabilities"; ValueType: string; ValueName: "ApplicationIcon"; ValueData: """{app}\Keye.exe"",0"
Root: HKCU; Subkey: "Software\ClasspageStudio\Capabilities\FileAssociations"; ValueType: string; ValueName: ".htmlppt"; ValueData: "ClasspageStudio.Slide"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "{#Product}"; ValueData: "Software\ClasspageStudio\Capabilities"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\.html\OpenWithProgids"; ValueType: string; ValueName: "ClasspageStudio.Slide"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\.ppt\OpenWithProgids"; ValueType: string; ValueName: "ClasspageStudio.Slide"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\.pptx\OpenWithProgids"; ValueType: string; ValueName: "ClasspageStudio.Slide"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\.htmlppt\OpenWithProgids"; ValueType: string; ValueName: "ClasspageStudio.Slide"; ValueData: ""; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\.htmlppt"; ValueType: string; ValueData: "ClasspageStudio.Slide"; Flags: uninsdeletekeyifempty; Check: HtmlpptNeedsDefault

[InstallDelete]
Type: files; Name: "{userprograms}\课页 Studio\课页播放器.lnk"
Type: files; Name: "{userprograms}\课页 Studio\课页 Studio.lnk"
Type: dirifempty; Name: "{userprograms}\课页 Studio"
Type: files; Name: "{userdesktop}\课页 Studio.lnk"

[Icons]
Name: "{group}\可页"; Filename: "{app}\Keye.exe"
Name: "{group}\卸载可页"; Filename: "{uninstallexe}"
Name: "{userdesktop}\可页"; Filename: "{app}\Keye.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\runtime\python.exe"; Parameters: "-B -X utf8 ""{app}\app\studio.py"" init-home"; StatusMsg: "正在准备可页上手指南…"; Flags: runhidden waituntilterminated; BeforeInstall: CheckInstalledFiles
Filename: "{app}\Keye.exe"; Description: "打开可页"; Flags: postinstall nowait skipifsilent unchecked

[UninstallRun]
Filename: "{app}\runtime\python.exe"; Parameters: "-B -X utf8 ""{app}\setup\agents.py"" remove codex dsh workbuddy claude"; Flags: runhidden waituntilterminated; RunOnceId: RemoveClasspageRegistrations

[Code]
var
  AgentFailure, GuardPending, GuardExtracted, Staged, IsUpgrade: Boolean;
  ProgramFailure: Integer;
  Gate: LongWord;
  UpdateForm: TSetupForm;
  UpdateText: TNewStaticText;
  UpdateBar: TNewProgressBar;

{ The old updater starts /VERYSILENT while holding the update mutex.
  Check before taking the installer's own lock. Leave unattended installs alone. }
procedure ShowUpdateStage(Stage: Integer; MessageText: String);
begin
  if UpdateForm = nil then exit;
  UpdateText.Caption := MessageText;
  UpdateBar.Position := Stage;
  UpdateForm.Refresh;
  Log('Keye progress ' + IntToStr(Stage) + ' ' + MessageText);
end;

procedure InitializeWizard;
var Hint: TNewStaticText;
begin
  if not WizardSilent then exit;
  if (ExpandConstant('{param:KEYEUPDATE|0}') <> '1') and
     (not CheckForMutexes('Keye.Desktop.Updating')) then exit;
  UpdateForm := CreateCustomForm(ScaleX(380), ScaleY(128), False, True);
  UpdateForm.Caption := '正在更新可页';
  UpdateForm.BorderIcons := [];
  UpdateForm.Color := clWhite;
  UpdateText := TNewStaticText.Create(UpdateForm);
  UpdateText.Parent := UpdateForm;
  UpdateText.Left := ScaleX(22);
  UpdateText.Top := ScaleY(19);
  UpdateText.Font.Size := 11;
  UpdateText.Font.Style := [fsBold];
  UpdateBar := TNewProgressBar.Create(UpdateForm);
  UpdateBar.Parent := UpdateForm;
  UpdateBar.SetBounds(ScaleX(22), ScaleY(55), ScaleX(336), ScaleY(12));
  UpdateBar.Max := 5;
  Hint := TNewStaticText.Create(UpdateForm);
  Hint.Parent := UpdateForm;
  Hint.Left := ScaleX(22);
  Hint.Top := ScaleY(85);
  Hint.Font.Color := $695444;
  Hint.Caption := '请勿关闭电脑。更新完成后，可页会自动重新打开。';
  ShowUpdateStage(0, '正在检查运行环境…');
  UpdateForm.Show;
  UpdateForm.Refresh;
end;


function HtmlpptNeedsDefault: Boolean;
var
  Key, Owner: String;
begin
  Key := 'Software\Classes\.htmlppt';
  Result := False;
  { Leave existing non-empty and unknown values intact, including a machine default. }
  if RegValueExists(HKCU, Key, '') then
    if not RegQueryStringValue(HKCU, Key, '', Owner) or (Owner <> '') then exit;
  if RegValueExists(HKLM, Key, '') then
    if not RegQueryStringValue(HKLM, Key, '', Owner) or (Owner <> '') then exit;
  Result := True;
end;

function NeedsFile(Name, Expected: String): Boolean;
var Dest: String;
begin
  Dest := ExpandConstant('{app}\') + Name;
  { Once prepared, all existing files have been checked by the guard.
    Only genuinely missing files still belong to the copy stage. }
  if GuardPending then begin
    Result := not FileExists(Dest);
    exit;
  end;
  Result := True;
  if FileExists(Dest) then
    Result := CompareText(GetSHA256OfFile(Dest), Expected) <> 0;
end;

function HasCodex: Boolean;
begin
  Result := DirExists(ExpandConstant('{%USERPROFILE}\.codex')) or (GetEnv('CODEX_HOME') <> '');
end;

function HasDSH: Boolean;
begin
  Result := DirExists(ExpandConstant('{%USERPROFILE}\.dsh')) or (GetEnv('DSH_HOME') <> '') or
            FileExists(ExpandConstant('{localappdata}\Programs\DeepSeek Harness\DeepSeek Harness.exe'));
end;

function HasClaudeCode: Boolean;
begin
  Result := FileExists(ExpandConstant('{%USERPROFILE}\.claude.json')) or
            FileExists(ExpandConstant('{%USERPROFILE}\.local\bin\claude.exe')) or
            FileExists(ExpandConstant('{userappdata}\npm\claude.cmd')) or
            DirExists(ExpandConstant('{localappdata}\Claude-3p\claude-code')) or
            DirExists(ExpandConstant('{localappdata}\Claude\claude-code')) or
            (GetEnv('CLAUDE_CONFIG_DIR') <> '');
end;

function HasWorkBuddy: Boolean;
begin
  Result := DirExists(ExpandConstant('{%USERPROFILE}\.workbuddy')) or
            FileExists(ExpandConstant('{pf64}\WorkBuddy\WorkBuddy.exe'));
end;

function HasFramework: Boolean;
var Release: Cardinal;
begin
  Result := RegQueryDWordValue(HKLM32, 'SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full', 'Release', Release) and (Release >= 528040);
end;

function RuntimeAt(Root: Integer): Boolean;
var V: String; Parsed: Int64;
begin
  Result := RegQueryStringValue(Root,'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V) and
            StrToVersion(V, Parsed) and (Parsed > 0);
end;

function HasWebView: Boolean;
begin
  Result := RuntimeAt(HKCU) or RuntimeAt(HKLM32);
end;

function SetupProcessId: LongWord;
  external 'GetCurrentProcessId@kernel32.dll stdcall';
function OpenUpdateGate(Attributes: LongWord; InitialOwner: Boolean; Name: String): LongWord;
  external 'CreateMutexW@kernel32.dll stdcall';
function CloseUpdateGate(Handle: LongWord): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

procedure UnlockUpgrade;
begin
  if Gate <> 0 then begin
    CloseUpdateGate(Gate);
    Gate := 0;
  end;
end;

function UpgradeMessage(Code: Integer): String;
begin
  case Code of
    21: Result := '可页文件正在使用。请保存课件，退出可页和正在调用它的应用，再重新安装。';
    22: Result := 'Windows 拒绝替换程序文件。请核对安装目录权限和系统防护记录，处理后再试。';
    23: Result := '安装文件校验失败。请从可页官网重新下载安装包。';
    24: Result := '安装盘剩余空间不足。请腾出空间后重试。';
    27: Result := '新文件仍被系统占用，请稍后重新运行同一安装包。若提示恢复未完成，请保留备份。';
    25: Result := '旧版恢复尚未完成。请保留安装目录内的 .keye-upgrade 备份，关闭占用程序后重新运行同一个安装包。';
  else
    Result := '无法安全完成更新。请关闭占用程序并检查磁盘空间，重新运行安装包。';
  end;
end;

function Guard(Action: String): Integer;
var Tool, Params: String; RC, Attempt, I: Integer; Details: TArrayOfString;
begin
  Result := 26;
  Tool := ExpandConstant('{tmp}\KeyeGuard.exe');
  Params := Action + ' "' + ExpandConstant('{app}') + '" ' + IntToStr(SetupProcessId);
  { Retry only an OS sharing violation before a process has started.
    A helper that ran and returned an error must never be replayed. }
  for Attempt := 1 to 36 do begin
    if (not FileExists(Tool)) or (CompareText(GetSHA256OfFile(Tool),'{#GuardDigest}') <> 0) then begin
      Result := 23;
      break;
    end;
    if Exec(Tool,Params,ExpandConstant('{tmp}'),SW_HIDE,ewWaitUntilTerminated,RC) then begin
      Result := RC;
      break;
    end;
    Log('Keye guard start failed ' + Action + ' win32=' + IntToStr(RC));
    if RC = 5 then begin Result := 22; break; end;
    if (RC <> 32) and (RC <> 33) then break;
    Result := 27;
    if Attempt < 36 then begin
      if Action = 'begin' then begin
        WizardForm.PreparingLabel.Caption := '正在等待系统释放安装文件，最多再等 ' + IntToStr(36 - Attempt) + ' 秒。';
        WizardForm.PreparingLabel.Refresh;
    ShowUpdateStage(2, '正在等待系统释放安装文件…');
      end;
      Sleep(1000);
    end;
  end;
  Log('Keye upgrade ' + Action + ' result=' + IntToStr(Result));
  if Result <> 0 then
    if LoadStringsFromFile(ExpandConstant('{tmp}\KeyeGuard.log'), Details) then
      for I := 0 to GetArrayLength(Details)-1 do
        if I < 20 then Log('Keye guard detail ' + Details[I]);
end;

procedure DeinitializeSetup;
begin
  if GuardPending then begin
    ShowUpdateStage(0, '更新未完成，正在恢复旧版…');
    if Guard('undo') <> 0 then
      SuppressibleMsgBox(UpgradeMessage(25),mbError,MB_OK,IDOK);
  end;
  UnlockUpgrade;
  if UpdateForm <> nil then UpdateForm.Free;
end;

function PrepareUpgrade: String;
var RC: Integer;
begin
  Result := '';
  if Gate = 0 then Gate := OpenUpdateGate(0,False,'Keye.Desktop.Updating');
  if (Gate = 0) or CheckForMutexes('Keye.Desktop.Editor') then begin
    Result := UpgradeMessage(21);
    UnlockUpgrade;
    exit;
  end;
  try
    if not GuardExtracted then begin
      ExtractTemporaryFile('KeyeGuard.exe');
      GuardExtracted := True;
    end;
    IsUpgrade := FileExists(ExpandConstant('{app}\Keye.exe')) or
                 FileExists(ExpandConstant('{app}\ClasspageStudio.exe')) or
                 FileExists(ExpandConstant('{app}\setup\installed.sha256')) or
                 FileExists(ExpandConstant('{app}\.keye-upgrade\pending.json'));
    if IsUpgrade then begin
      WizardForm.PreparingLabel.Caption := '正在核对并备份程序。遇到临时占用时会等待片刻，请勿重复安装。';
      ShowUpdateStage(1, '正在解压更新文件…');
      if not Staged then begin
        if ExtractTemporaryFiles('{app}\*') < 2 then RaiseException(UpgradeMessage(23));
        Staged := True;
      end;
      ShowUpdateStage(2, '正在备份并更新程序文件…');
      RC := Guard('begin');
      if RC <> 0 then Result := UpgradeMessage(RC)
      else GuardPending := True;
    end;
  except
    Log('Keye setup preparation: ' + GetExceptionMessage);
    Result := UpgradeMessage(26);
  end;
  if Result <> '' then UnlockUpgrade;
end;

procedure CheckInstalledFiles;
var RC: Integer;
begin
  { Do not start the just-installed interpreter until every file matches. }
  if IsUpgrade then RC := Guard('check')
  else RC := Guard('fresh');
  if RC <> 0 then begin
    ProgramFailure := RC;
    RaiseException(UpgradeMessage(RC));
  end;
end;

procedure VerifyPrograms;
var RC: Integer;
begin
  RC := 0;
  if IsUpgrade then RC := Guard('commit');
  if RC <> 0 then begin
    ProgramFailure := RC;
    RaiseException(UpgradeMessage(RC));
  end;
  GuardPending := False;
  UnlockUpgrade;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var RC: Integer;
begin
  Result := '';
  Log('Checking .NET Framework 4.8 and WebView2 Runtime');
  if not HasFramework then begin
    ExtractTemporaryFile('net48.exe');
    if not ShellExec('runas',ExpandConstant('{tmp}\net48.exe'),'/passive /norestart','',SW_SHOW,ewWaitUntilTerminated,RC) then begin
      Result := '.NET Framework 安装未启动。请允许 Windows 的权限提示后重试。'; exit;
    end;
    if (RC = 3010) or (RC = 1641) then begin
      NeedsRestart := True; Result := '.NET Framework 要求重新启动 Windows。重启后再次打开此安装包。'; exit;
    end;
    if (RC <> 0) or not HasFramework then begin
      Result := Format('.NET Framework 4.8 补装未完成（%d）。检查网络或完成系统更新后重试。',[RC]); exit;
    end;
  end;
  if not HasWebView then begin
    ExtractTemporaryFile('webview.exe');
    if not Exec(ExpandConstant('{tmp}\webview.exe'),'/silent /install','',SW_HIDE,ewWaitUntilTerminated,RC) or not HasWebView then
      Result := Format('WebView2 Runtime 补装未完成（%d）。检查网络连接后重试。',[RC]);
  end;
  if Result = '' then begin
    Log('Both required runtimes verified');
    Result := PrepareUpgrade;
  end;
end;

procedure CurStepChanged(Step: TSetupStep);
var Hosts, Command, OldCommand, OldLabel, EditKey: String; RC: Integer;
begin
  if Step = ssInstall then ShowUpdateStage(3, '正在安装可页…');
  if Step = ssPostInstall then begin
    ShowUpdateStage(4, '正在核对程序文件…');
    if ProgramFailure <> 0 then exit;
    VerifyPrograms;
    ShowUpdateStage(4, '正在更新协作配置…');
  end;
  if (Step = ssDone) and (ProgramFailure = 0) then ShowUpdateStage(5, '安装完成，正在交回更新程序…');
  if Step <> ssPostInstall then exit;
  EditKey := 'Software\Classes\ClasspageStudio.Slide\shell\edit';
  if RegQueryStringValue(HKCU, EditKey, '', OldLabel) and (OldLabel = '用课页 Studio 编辑') and
     RegQueryStringValue(HKCU, EditKey + '\command', '', OldCommand) and
     (CompareText(OldCommand, ExpandConstant('"{app}\ClasspageStudio.exe" "%1"')) = 0) then begin
    RegDeleteValue(HKCU, EditKey + '\command', '');
    RegDeleteKeyIfEmpty(HKCU, EditKey + '\command');
    RegDeleteValue(HKCU, EditKey, '');
    RegDeleteKeyIfEmpty(HKCU, EditKey);
  end;
  Command := '-B -X utf8 "' + ExpandConstant('{app}\setup\agents.py') + '" upgrade codex dsh workbuddy claude';
  if (not Exec(ExpandConstant('{app}\runtime\python.exe'),Command,'',SW_HIDE,ewWaitUntilTerminated,RC)) or (RC <> 0) then begin
    AgentFailure := True;
    SuppressibleMsgBox('原有 Agent 配置无法自动更新。请在可页设置的「协作与模型」中核对。',mbError,MB_OK,IDOK);
  end;
  Hosts := '';
  if WizardIsTaskSelected('codex') then Hosts := Hosts + ' codex';
  if WizardIsTaskSelected('dsh') then Hosts := Hosts + ' dsh';
  if WizardIsTaskSelected('workbuddy') then Hosts := Hosts + ' workbuddy';
  if WizardIsTaskSelected('claude') then Hosts := Hosts + ' claude';
  Log('可页 MCP registration tasks:' + Hosts);
  if Hosts = '' then exit;
  Command := '-B -X utf8 "' + ExpandConstant('{app}\setup\agents.py') + '" install' + Hosts;
  if (not Exec(ExpandConstant('{app}\runtime\python.exe'),Command,'',SW_HIDE,ewWaitUntilTerminated,RC)) or (RC <> 0) then begin
    AgentFailure := True;
    SuppressibleMsgBox('可页已安装。部分 Agent 登记失败。请查看 %LOCALAPPDATA%\ClasspageStudio\agent-setup-error.txt，处理后可重新运行安装程序。',mbError,MB_OK,IDOK);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Owner, Python, Script: String; RC: Integer; CleanupFailed: Boolean;
begin
  if CurUninstallStep <> usUninstall then exit;
  Python := ExpandConstant('{app}\runtime\python.exe');
  Script := '-I -B -X utf8 "' + ExpandConstant('{app}\setup\uninstall_cache.py') + '" ';
  CleanupFailed := (not Exec(Python, Script + 'clean-runtime', '', SW_HIDE, ewWaitUntilTerminated, RC)) or (RC <> 0);
  if not UninstallSilent then
    if Exec(Python, Script + 'has-page-data', '', SW_HIDE, ewWaitUntilTerminated, RC) and (RC = 0) then
      if MsgBox('还要清除幻灯片内嵌网页在本机保存的数据吗？这会清除网页的交互状态、输入内容和草稿。' + #13#10 +
          '选择“否”保留这些数据。两种选择都会保留 HTML、HTMLPPT 文件和幻灯片库中的文稿。',
          mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        if (not Exec(Python, Script + 'clear-page-data', '', SW_HIDE, ewWaitUntilTerminated, RC)) or (RC <> 0) then
          CleanupFailed := True;
  if CleanupFailed then begin
    Log('Some Keye runtime or selected page data could not be cleaned.');
    SuppressibleMsgBox('部分缓存暂时无法清除。卸载将继续，用户文稿会保留。', mbInformation, MB_OK, IDOK);
  end;
  if RegQueryStringValue(HKCU, 'Software\Classes\.htmlppt', '', Owner) and (Owner = 'ClasspageStudio.Slide') then
    RegDeleteValue(HKCU, 'Software\Classes\.htmlppt', '');
end;

function GetCustomSetupExitCode: Integer;
begin
  { Inno can finish normally after a suppressed post-install exception. }
  if ProgramFailure <> 0 then Result := ProgramFailure
  else if GuardPending then Result := 25
  else if AgentFailure then Result := 3 else Result := 0;
end;

[Messages]
SetupAppTitle=可页安装程序
SetupAlreadyRunning=可页安装程序正在运行，请先完成上一次安装。
SetupAppRunningError=请先保存课件并关闭所有 %1 窗口，在任务栏通知区域退出可页，然后点击确定。
SetupAborted=安装没有完成。请保留安装目录和备份，处理提示的问题后重新运行同一安装包。
AbortRetryIgnoreSelectAction=安装文件未能写入
AbortRetryIgnoreRetry=问题处理后重试(&R)
AbortRetryIgnoreCancel=取消安装
AbortRetryIgnoreIgnore=忽略错误并继续（不推荐）
RetryCancelSelectAction=安装需要确认
RetryCancelRetry=重试(&R)
RetryCancelCancel=取消
FileAbortRetryIgnoreSkipNotRecommended=跳过此文件（不推荐，可能导致程序无法启动）
FileAbortRetryIgnoreIgnoreNotRecommended=忽略此错误（不推荐）
ErrorReplacingExistingFile=无法替换原有文件，请检查占用和权限
ErrorRenamingTemp=无法写入目标文件，请检查文件占用和目录权限。请勿跳过主程序
SetupWindowTitle=安装 %1
ButtonBack=上一步(&B)
ButtonNext=下一步(&N)
ButtonCancel=取消
ButtonInstall=安装(&I)
ButtonFinish=完成(&F)
ButtonOK=确定
ButtonYes=是(&Y)
ButtonNo=否(&N)
ButtonBrowse=浏览(&B)...
ButtonWizardBrowse=浏览(&R)...
ButtonNewFolder=新建文件夹(&M)
BrowseDialogTitle=选择安装文件夹
BrowseDialogLabel=选择文件夹后，点击“确定”。
NewFolderName=新建文件夹
WizardSelectDir=选择安装位置
SelectDirDesc=将[name]安装到哪个文件夹？
SelectDirLabel3=安装文件夹
SelectDirBrowseLabel=可直接修改路径，或点击“浏览”选择文件夹。升级时建议沿用原目录，更换位置不会移动原有文件。
#ifdef FullInstallMB
DiskSpaceGBLabel=完整安装的程序文件约占 {#FullInstallMB} MB，升级时会复用未更改的文件。
DiskSpaceMBLabel=完整安装的程序文件约占 {#FullInstallMB} MB，升级时会复用未更改的文件。
#else
DiskSpaceGBLabel=请选择有足够可用空间的安装位置。
DiskSpaceMBLabel=请选择有足够可用空间的安装位置。
#endif
InvalidDrive=所选驱动器不存在或无法访问，请选择其他位置。
InvalidPath=请输入完整路径，例如 D:\应用\可页。
InvalidDirName=文件夹名称无效，请选择其他位置。
BadDirName32=文件夹名称不能包含以下字符%n%n%1
DirNameTooLong=路径过长，请选择层级较少的文件夹。
DirExistsTitle=文件夹已存在
DirExists=以下文件夹已存在。%n%n%1%n%n是否安装到这个文件夹？
DirDoesntExistTitle=新建安装文件夹
DirDoesntExist=以下文件夹尚不存在。%n%n%1%n%n是否创建这个文件夹？
ErrorCreatingDir=无法创建安装文件夹“%1”
WizardSelectTasks=选择附加选项
SelectTasksDesc=桌面快捷方式默认勾选，可按需取消。
WizardReady=准备安装
ReadyMemoDir=安装位置
ReadyMemoTasks=附加选项
ReadyLabel1=即将安装 [name]。
ReadyLabel2a=点击“安装”开始安装，或点击“上一步”修改安装位置和其他选项。
ReadyLabel2b=点击“安装”开始安装。
WizardPreparing=准备安装
PreparingDesc=正在准备安装 [name]。
WizardInstalling=正在安装
InstallingLabel=正在安装 [name]，请稍候。
StatusCreateDirs=正在创建文件夹…
StatusExtractFiles=正在解压文件…
StatusCreateIcons=正在创建快捷方式…
StatusCreateRegistryEntries=正在登记打开方式…
StatusSavingUninstall=正在保存卸载信息…
FinishedHeadingLabel=[name] 安装完成
ClickFinish=点击“完成”退出安装程序。
ClickNext=点击“下一步”继续，或点击“取消”退出安装。
ExitSetupTitle=退出安装
ExitSetupMessage=安装尚未完成，确定退出吗？
WelcomeLabel1=安装可页
WelcomeLabel2=请先关闭正在运行的可页。下一步可选择安装位置。安装程序会检查运行环境，并按需联网补装。
SelectTasksLabel2=需要时再勾选 Agent。已有登记会保留，也可以安装后在可页里连接。
FinishedLabel=可页已安装。请在所选 Agent 中重新加载工具；若未显示，可正常退出并重新打开该 Agent。WorkBuddy 首次接入请在自定义连接器中信任 classpage。
