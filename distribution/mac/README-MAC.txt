DummyBridge for macOS

How to run:

1. Extract this ZIP.
2. Open Terminal in the extracted folder.
3. Run: ./open.mac.command

If macOS blocks the command file with "permission denied", run:

    chmod +x ./open.mac.command
    ./open.mac.command

Keep open.mac.command and DummyBridge.app in the same folder.

Keep the original release ZIP in Downloads or next to the extracted folder for the first launch.
The launcher looks up the Mac ZIP checksum on the official GitHub release. When it matches, type y to approve the first launch.
If the lookup is unavailable, paste the SHA-256 from the official release page when prompted.
The launcher verifies the ZIP and app, re-signs this app locally, and removes its quarantine attribute.
Your Mac remembers the verified build for future copies. On managed Macs, macOS handles approval.
