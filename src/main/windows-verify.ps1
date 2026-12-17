# Asks Windows to confirm the signed-in user (PIN, fingerprint, face or password).
# Windows shows the prompt itself; this script and the app only learn the result.
# Prints one word: Verified, Canceled, Failed or Unavailable.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
    $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    function Wait-Result($operation, $type) {
        $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
        $task.Wait()
        $task.Result
    }

    $available = Wait-Result ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) `
        ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
    if ("$available" -ne 'Available') { 'Unavailable'; exit }
    if ($env:EDAC_VERIFY_CHECK_ONLY) { 'Available'; exit }

    $result = Wait-Result ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('Unlock BillWay and set a new password')) `
        ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
    switch ("$result") {
        'Verified' { 'Verified' }
        'Canceled' { 'Canceled' }
        default { 'Failed' }
    }
} catch {
    'Unavailable'
}
