---
"@fluidframework/container-runtime": minor
"__section": fix
---

Report expected summary cancellations consistently

When a summary attempt is interrupted by an expected disconnect or by a summary step observing cancellation, summary telemetry reports the cancellation at a non-error level and the `summarize` event reports `canceled`.
Unrelated failures still report as errors, even if cancellation happens at the same time.
Cancellation alone no longer triggers `summarizeAllAttemptsFailed`.
Any unfinished result promises from `summarizeOnDemand()` still resolve with `success: false` when the attempt is canceled.
