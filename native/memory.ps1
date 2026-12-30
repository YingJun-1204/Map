param([int]$RootProcess)
$all = Get-CimInstance -ClassName Win32_Process -Property ParentProcessId,ProcessId
$ids = @($RootProcess)
for ($i = 0; $i -lt $ids.Count; $i++) {
  $children = $all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $_.ProcessId -notin $ids }
  foreach ($child in $children) { $ids += $child.ProcessId }
}
$live = Get-Process -Id $ids -ErrorAction SilentlyContinue
@{ processes=$live.Count; privateMiB=[math]::Round(($live | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB,1); workingMiB=[math]::Round(($live | Measure-Object WorkingSet64 -Sum).Sum / 1MB,1) } | ConvertTo-Json -Compress
