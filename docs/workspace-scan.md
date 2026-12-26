# Analyze the cut open in Review

This preview works with the offline Character Lab scanner from #430. It discovers anonymous face groups and, with the optional local model, voice groups. Choose **Advanced → Match saved references** to review matches against previously identified characters.

## Set up the Mac

Use a trusted Mac with the tested Character Lab scan.sh and its offline dependencies. The Mac needs space for a temporary video download. Use a Python 3.10+ environment with cryptography installed. From the preview checkout, supply the HTTPS origins of Review and its signed media downloads, including any port and omitting paths and trailing slashes.

```sh
python3 tools/workspace_scan.py https://review.example.org https://media.example.org /path/to/character-lab/scan.sh
```

Optionally append `--model /path/to/local/Community-1` and set FF_PYTHON to the scanner's voice environment. The adapter runs in the foreground. Keep its private connection code out of screenshots, messages and logs. Anyone with the code and a valid account could submit a scan to this Mac. Stop with Control-C and restart to change the code.

## In the workspace preview

1. Open the uploaded video version in Review over HTTPS. It needs a ready transcript and permission to download the video. Use only footage authorized for analysis on this Mac.
2. Open Characters, paste the helper's connection code the first time in this app or browser, and choose **Analyze this cut**. Keep Character Lab open. The helper downloads the selected version using the default FreeFrame download, which may be the original if no MP4 is available. The media origin must match exactly. Redirects are blocked.
3. Review the groups. Only explicitly saved assignments change the transcript. Forget the report before starting a new scan. Leave **Remember Mac Studio on this device** checked to reuse the connection when you reload. Once the helper accepts a scan, the preview stores a non-extractable key in IndexedDB for this account and site. Other browsers, the Review app and different hostnames each need their own first pairing. On a shared device uncheck this option. Choose **Disconnect** to remove a saved pairing, or to enter a new code if the helper changes it. A reload still closes the active scan or report.

The Review app can use a private NAS address. The preview asks FreeFrame's internal API for the selected version's signed download using your current permissions. Configure the helper for FreeFrame's default HTTPS storage origin. Ordinary playback continues to use the app's own route.

The single preview container holds encrypted requests and results in memory. Restarting it interrupts a scan. Unclaimed requests expire after 30 seconds. The worker checks in every 15 seconds and stops when the request is cleared or expires. Closing the tab or losing connectivity may take about 90 seconds to register. The Mac removes temporary files on normal exit, cancellation or handled failures. Force-quitting or losing power may leave a temporary file. Never enter a vault passphrase into Review.

The helper only needs outbound HTTPS. It runs the existing offline scanner with cut identifiers and line boundaries. No FreeFrame login token, dialogue or speaker names are sent to the Mac. The report and unlock key travel together inside an encrypted response bound to this request. Review checks the cut and transcript again before displaying groups.

For offline transfers, use **Advanced → Manual scan and import**.
