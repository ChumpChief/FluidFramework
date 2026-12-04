---
"@fluidframework/container-runtime": minor
"__section": fix
---

Report expected summary cancellations consistently

When a summary attempt is interrupted by an expected disconnect or by a summary step observing cancellation, summary telemetry reports the cancellation at a non-error level and the `summarize` event reports `canceled`.
Unrelated failures still report as errors, even if cancellation happens at the same time.
Cancellation alone no longer triggers `summarizeAllAttemptsFailed`.
When a `summarizeOnDemand()` attempt is canceled, the result promises for stages the final attempt did not reach resolve with `success: false`.
If disposal interrupts the wait for pending operations before summary generation begins, the failed submission reports stage `"base"` instead of `"unknown"`.
