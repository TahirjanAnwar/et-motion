; ET-MOTION installer for Windows (Inno Setup 6). Made by .github/workflows/build.yml:
;   iscc /DAppVersion=0.13.2 /DSourceDir=dist\stage /DOutDir=dist tools\installer\et-motion.iss
; Installs for the signed-in user only (no admin), into %LOCALAPPDATA%\Programs\ET-MOTION. Projects and
; settings live in %LOCALAPPDATA%\ET-MOTION and stay when the app is updated or removed.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\dist\stage"
#endif
#ifndef OutDir
  #define OutDir "..\..\dist"
#endif

[Setup]
AppId={{2E50D1CA-7929-4701-90DF-27146E2865C7}
AppName=ET-MOTION
AppVersion={#AppVersion}
AppVerName=ET-MOTION {#AppVersion}
AppPublisher=TahirjanAnwar
AppPublisherURL=https://github.com/TahirjanAnwar/et-motion
DefaultDirName={localappdata}\Programs\ET-MOTION
DefaultGroupName=ET-MOTION
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutDir}
OutputBaseFilename=ET-MOTION-Setup-{#AppVersion}-win-x64
SetupIconFile=..\..\assets\et-motion.ico
UninstallDisplayIcon={app}\assets\et-motion.ico
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "tr"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "nl"; MessagesFile: "compiler:Languages\Dutch.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; an update replaces the app's own files (old pieces of an older version do not stay behind)
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\web"
Type: filesandordirs; Name: "{app}\plugins"
Type: filesandordirs; Name: "{app}\node_modules"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\ET-MOTION"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\ET-MOTION.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\assets\et-motion.ico"
Name: "{autodesktop}\ET-MOTION"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\ET-MOTION.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\assets\et-motion.ico"; Tasks: desktopicon

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\ET-MOTION.vbs"""; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,ET-MOTION}"; Flags: postinstall nowait skipifsilent
; an update from inside the app (/SILENT /relaunch=1, server/updater.js): start the new version
Filename: "{sys}\wscript.exe"; Parameters: """{app}\ET-MOTION.vbs"""; WorkingDir: "{app}"; Flags: nowait; Check: Relaunch

[Code]
function Relaunch: Boolean;
begin
  Result := ExpandConstant('{param:relaunch|0}') = '1';
end;
