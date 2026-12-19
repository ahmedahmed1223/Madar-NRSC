# Madar broadcast package proof

- Validate a v1 manifest with one WebM and timed two-line Arabic captions. Use half-open intervals on the player's media clock and accept plain text only.
- Implement a disk cache that validates a complete revision before installing it, remembers the latest valid revision, and keeps prior revisions playable. Reject stale, conflicting, or corrupt updates.
- Serve a loopback-only preview and a small synthetic video. The preview stays on the selected revision during playback; loading a new preview selects the latest complete cached revision. Exercise pause, seeking and source loss.
- No production routes, account permissions, broadcast destinations or bridge calls. A local folder represents package delivery; cloud distribution and a visual template designer are later work.

8.8 refinement: use OGraf Studio's ready v0.50.0 lower-third export and browser player as separate installed dependencies, pinned by digest; no in-repo vendor code and no new designer. The demo serves only the vetted module and resources. Verify OGraf lifecycle separately, and then verify all the video-clock and cache behaviors through the loopback preview.
