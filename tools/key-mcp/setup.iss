[Setup]
AppId=chxcodepro.WebStartKeys
AppName=Web Start Keys MCP
AppVersion=1.3.0
VersionInfoVersion=1.3.0
AppPublisher=chxcodepro
DefaultDirName={code:DefaultFolder}
DisableDirPage=no
UsePreviousAppDir=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
SetupArchitecture=x64
MinVersion=10.0
CloseApplications=no
RestartApplications=no
WizardStyle=modern dynamic
OutputBaseFilename=WebStartKeys-Setup
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "zhCN"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "README.md"; DestDir: "{app}"; Flags: ignoreversion

[Code]
function GetDriveType(Root: String): Cardinal;
  external 'GetDriveTypeW@kernel32.dll stdcall';
function GetLogicalDrives: Cardinal;
  external 'GetLogicalDrives@kernel32.dll stdcall';
function DefaultFolder(Param: String): String;
var
  Drives: Cardinal;
  I: Integer;
  Root, SystemDrive: String;
  FreeBytes, TotalBytes: Int64;
begin
  Result := ExpandConstant('{userpf}\WebStartKeys');
  SystemDrive := ExtractFileDrive(ExpandConstant('{win}'));
  Drives := GetLogicalDrives;
  for I := 0 to 25 do begin
    if (Drives and (1 shl I)) = 0 then Continue;
    Root := Chr(65 + I) + ':\';
    if CompareText(ExtractFileDrive(Root), SystemDrive) = 0 then Continue;
    if GetDriveType(Root) <> 3 then Continue;
    if GetSpaceOnDisk64(Root, FreeBytes, TotalBytes) and (FreeBytes >= 134217728) then begin
      Result := Root + 'Apps\WebStartKeys';
      Exit;
    end;
  end;
end;
