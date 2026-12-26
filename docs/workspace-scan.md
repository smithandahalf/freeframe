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
2. Open Characters, paste the helper's connection code the first time in this app or browser, and choose **Analyze this cut**. Once downloading begins you can switch cuts or close Review. The helper downloads the selected version using the default FreeFrame download, which may be the original if no MP4 is available. The media origin must match exactly. Redirects are blocked.
3. Review the groups. Only explicitly saved assignments change the transcript. To scan again, choose **Advanced → Delete saved analysis** for this version. Leave **Remember Mac Studio on this device** checked to reuse the connection when you reload. Once the helper accepts a scan, the preview stores a non-extractable key in IndexedDB for this account and site. Other browsers, the Review app and different hostnames each need their own first pairing. On a shared device uncheck this option. Choose **Disconnect** to remove a saved pairing, or to enter a new code if the helper changes it. If you chose a temporary pairing, paste the same code to reconnect after closing the panel.

The Review app can use a private NAS address. The preview asks FreeFrame's internal API for the selected version's signed download using your current permissions. Configure the helper for FreeFrame's default HTTPS storage origin. Ordinary playback continues to use the app's own route.

## Saved results and progress

Character Lab saves encrypted reports and group names in IndexedDB for the signed-in account, project, asset and version. Open the same cut on the same device, app and site to restore them. Clearing website storage removes these results. Disconnecting only removes the pairing. Group names stay local unless you explicitly save a transcript assignment. An imported dialogue file remains session-only. If the transcript line boundaries change, the old report is flagged instead of being applied to different lines.

The progress bar measures each stage separately. Download percentages reflect transferred bytes. Picture percentages use the scanner's sampled position when the duration is known. Voice analysis and stages without measurements show an indeterminate bar with elapsed time. Closing Character Lab detaches the viewer. **Cancel** explicitly stops the job.

The single preview container uses the named Docker volume `freeframe-workspace-studio` for encrypted pending requests, uncollected results and progress. Unclaimed requests expire after one minute. An active scan needs a worker heartbeat at least once every five minutes. The upgraded helper retries temporary preview failures for up to three minutes. Restarting the Mac or a longer outage may require a new scan. Uncollected results expire after 30 days. Return to the cut within that time to save the report locally. Rebuilding the preview keeps the volume. Previously running builds cannot migrate in-memory reports or jobs. The Mac removes temporary files on normal exit, cancellation or handled failures. Force-quitting or losing power may leave a temporary file. Never enter a vault passphrase into Review.

The helper only needs outbound HTTPS. It runs the existing offline scanner with cut identifiers and line boundaries. No FreeFrame login token, dialogue or speaker names are sent to the Mac. The report and unlock key travel together inside an encrypted response bound to this request. Review checks the cut and transcript again before displaying groups.

For offline transfers, use **Advanced → Manual scan and import**.
