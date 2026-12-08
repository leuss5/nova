# Nova helper: media in riproduzione, volume di sistema e traffico di rete.
# Scrive una riga JSON per evento su stdout; riceve comandi su stdin (toggle, next, prev, vol 0.5, mute).
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, System.Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, System.Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref System.Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev);
}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int f();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class NovaAudio {
  static IAudioEndpointVolume Vol() {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume epv = null;
    var epvid = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref epvid, 23, 0, out epv));
    return epv;
  }
  public static float Volume {
    get { float v = -1; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
    set { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(value, System.Guid.Empty)); }
  }
  public static bool Mute {
    get { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; }
    set { Marshal.ThrowExceptionForHR(Vol().SetMute(value, System.Guid.Empty)); }
  }
}
'@

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Await($op, [Type]$type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  [void]$t.Wait(3000)
  $t.Result
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType]
$mgr = Await ($mgrType::RequestAsync()) $mgrType

function Emit($o) {
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 3))
  [Console]::Out.Flush()
}

$script:lastKey = ''
$script:artSent = $false
function Get-Media {
  if (-not $mgr) { return @{ type = 'media'; active = $false } }
  $s = $mgr.GetCurrentSession()
  if (-not $s) { $script:lastKey = ''; return @{ type = 'media'; active = $false } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) $propsType
  $pb = $s.GetPlaybackInfo()
  $tl = $s.GetTimelineProperties()
  $key = "$($p.Title)|$($p.Artist)"
  if ($key -ne $script:lastKey) { $script:lastKey = $key; $script:artSent = $false }
  $art = $null
  if (-not $script:artSent -and $p.Thumbnail) {
    try {
      $st = Await ($p.Thumbnail.OpenReadAsync()) $streamType
      $ns = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($st)
      $ms = New-Object System.IO.MemoryStream
      $ns.CopyTo($ms)
      if ($ms.Length -gt 0) { $art = [Convert]::ToBase64String($ms.ToArray()); $script:artSent = $true }
    } catch {}
  }
  return @{
    type    = 'media'; active = $true; key = $key
    title   = $p.Title; artist = $p.Artist; app = $s.SourceAppUserModelId
    playing = ([int]$pb.PlaybackStatus -eq 4)
    pos     = $tl.Position.TotalSeconds
    dur     = ($tl.EndTime - $tl.StartTime).TotalSeconds
    updated = $tl.LastUpdatedTime.ToUnixTimeMilliseconds()
    art     = $art
  }
}

function Get-Vol {
  @{ type = 'vol'; v = [NovaAudio]::Volume; mute = [NovaAudio]::Mute }
}

$script:prevRx = -1; $script:prevTx = -1
$sw = [System.Diagnostics.Stopwatch]::StartNew()
function Get-Net {
  $rx = 0; $tx = 0
  foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($n.OperationalStatus -eq 'Up' -and $n.NetworkInterfaceType -ne 'Loopback' -and $n.NetworkInterfaceType -ne 'Tunnel') {
      $st = $n.GetIPStatistics(); $rx += $st.BytesReceived; $tx += $st.BytesSent
    }
  }
  $secs = [Math]::Max($sw.Elapsed.TotalSeconds, 0.1); $sw.Restart()
  $down = 0; $up = 0
  if ($script:prevRx -ge 0) { $down = [Math]::Max(0, ($rx - $script:prevRx) / $secs); $up = [Math]::Max(0, ($tx - $script:prevTx) / $secs) }
  $script:prevRx = $rx; $script:prevTx = $tx
  @{ type = 'net'; down = $down; up = $up }
}

function Invoke-Command2($line) {
  $parts = $line.Trim().Split(' ')
  $s = $null; if ($mgr) { $s = $mgr.GetCurrentSession() }
  switch ($parts[0]) {
    'toggle' { if ($s) { [void](Await ($s.TryTogglePlayPauseAsync()) ([bool])) } }
    'next'   { if ($s) { [void](Await ($s.TrySkipNextAsync()) ([bool])) } }
    'prev'   { if ($s) { [void](Await ($s.TrySkipPreviousAsync()) ([bool])) } }
    'vol'    { [NovaAudio]::Volume = [float]::Parse($parts[1], [Globalization.CultureInfo]::InvariantCulture); if ([NovaAudio]::Mute) { [NovaAudio]::Mute = $false } }
    'mute'   { [NovaAudio]::Mute = -not [NovaAudio]::Mute }
  }
}

# Console.In.ReadLineAsync in .NET Framework e' sincrono e bloccherebbe tutto:
# leggo lo stream grezzo con ReadAsync, che gira davvero in background.
$stdin = [Console]::OpenStandardInput()
$inBuf = New-Object byte[] 4096
$text = ''
$pending = $stdin.ReadAsync($inBuf, 0, $inBuf.Length)
while ($true) {
  Emit (Get-Media)
  Emit (Get-Vol)
  Emit (Get-Net)
  for ($i = 0; $i -lt 10; $i++) {
    while ($pending.IsCompleted) {
      $n = $pending.Result
      if ($n -le 0) { exit }
      $text += [System.Text.Encoding]::UTF8.GetString($inBuf, 0, $n)
      while ($text.Contains("`n")) {
        $idx = $text.IndexOf("`n")
        $line = $text.Substring(0, $idx)
        $text = $text.Substring($idx + 1)
        if ($line.Trim()) { Invoke-Command2 $line }
      }
      Start-Sleep -Milliseconds 150
      Emit (Get-Media)
      Emit (Get-Vol)
      $pending = $stdin.ReadAsync($inBuf, 0, $inBuf.Length)
    }
    Start-Sleep -Milliseconds 100
  }
}
