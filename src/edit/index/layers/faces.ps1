# L8 face boxes on Windows (EQ-11): Windows.Media.FaceAnalysis.FaceDetector, part of Windows 10 and 11. No model
# download, nothing leaves the computer. Reads every .jpg in one folder and prints one JSON line per frame, as
# faces.swift does on a Mac: boxes normalised to the frame, origin at the bottom left (Vision's), so readFaces in
# faces.js turns both into the same top-left pixel boxes. Windows' detector gives no confidence: every box is "c": 1.
#   faces.ps1 -Check     prints whether this PC has the detector, as JSON
#   faces.ps1 <folder>   reads the folder
param([string]$Folder, [switch]$Check)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.FaceAnalysis.FaceDetector, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}

$supported = [Windows.Media.FaceAnalysis.FaceDetector]::IsSupported
if ($Check) {
  [Console]::Out.WriteLine(([ordered]@{ faces = [bool]$supported } | ConvertTo-Json -Compress))
  exit 0
}
if (-not $supported) {
  [Console]::Error.WriteLine("Windows has no face detector on this PC.")
  exit 3
}

$detector = Await ([Windows.Media.FaceAnalysis.FaceDetector]::CreateAsync()) ([Windows.Media.FaceAnalysis.FaceDetector])
$gray = [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8
$listType = [System.Collections.Generic.IList[Windows.Media.FaceAnalysis.DetectedFace]]
foreach ($item in Get-ChildItem -LiteralPath $Folder -Filter *.jpg -File | Sort-Object Name) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($item.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  } finally {
    $stream.Dispose()
  }
  # The detector takes 8-bit grey (FaceDetector.GetSupportedBitmapPixelFormats)
  if ($bitmap.BitmapPixelFormat -ne $gray) { $bitmap = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($bitmap, $gray) }
  $width = [double]$bitmap.PixelWidth
  $height = [double]$bitmap.PixelHeight
  $found = Await ($detector.DetectFacesAsync($bitmap)) $listType
  $faces = @($found | ForEach-Object {
      $box = $_.FaceBox
      [ordered]@{ x = $box.X / $width; y = 1 - ($box.Y + $box.Height) / $height; w = $box.Width / $width; h = $box.Height / $height; c = 1 }
    })
  [Console]::Out.WriteLine(([ordered]@{ frame = $item.Name; faces = $faces } | ConvertTo-Json -Compress -Depth 4))
}
