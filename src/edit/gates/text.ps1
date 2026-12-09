# QG-10's reader on Windows (EQ-11, EQ-17): Windows.Media.Ocr, part of Windows 10 and 11. No model download,
# nothing leaves the computer. Reads every .png in one folder and prints one JSON line per image, its lines top
# to bottom, as text.swift does on a Mac. Windows' reader gives no confidence, so every line is "c": 1: no word
# is excused as the reader's doubt, which is stricter than Vision's 0.8, never looser.
#   text.ps1 -Check                 prints which of en-US and hi-IN this PC can read, as JSON
#   text.ps1 <folder> [<language>]  reads the folder (en-US unless a language is given)
param([string]$Folder, [string]$Language = "en-US", [switch]$Check)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]

# WinRT's IAsyncOperation<T> awaited through .NET's AsTask, the one way Windows PowerShell 5.1 can
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}
function EngineFor([string]$tag) {
  $language = New-Object Windows.Globalization.Language $tag
  if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($language)) { return $null }
  [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
}

if ($Check) {
  $readable = [ordered]@{ "en-US" = [bool](EngineFor "en-US"); "hi-IN" = [bool](EngineFor "hi-IN") }
  [Console]::Out.WriteLine(($readable | ConvertTo-Json -Compress))
  exit 0
}

$engine = EngineFor $Language
if (-not $engine) {
  [Console]::Error.WriteLine("Windows has no text recognition for $Language on this PC.")
  exit 3
}
foreach ($item in Get-ChildItem -LiteralPath $Folder -Filter *.png -File | Sort-Object Name) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($item.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    # Windows' reader can miss a large line at full size that it reads at half (a 1080p intro card, found on real
    # renders): a page read empty is read once more at half size. A blank page is still blank, and what's read is
    # still judged word by word, so this finds text that's there and never excuses text that isn't
    if (@($result.Lines).Count -eq 0) {
      $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
      $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelWidth / 2))
      $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelHeight / 2))
      $transform.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
      $half = Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result = Await ($engine.RecognizeAsync($half)) ([Windows.Media.Ocr.OcrResult])
    }
  } finally {
    $stream.Dispose()
  }
  $lines = @($result.Lines | Sort-Object { $_.Words[0].BoundingRect.Y } | ForEach-Object { [ordered]@{ text = $_.Text; c = 1 } })
  [Console]::Out.WriteLine(([ordered]@{ image = $item.Name; lines = $lines } | ConvertTo-Json -Compress -Depth 4))
}
