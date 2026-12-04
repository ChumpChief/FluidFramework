/*!
 * Copyright (c) Microsoft Corporation and contributors. All rights reserved.
 * Licensed under the MIT License.
 */

import { assert, Deferred } from "@fluidframework/core-utils/internal";

import type {
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	IRetriableFailureError,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	SubmitSummaryFailureData,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	SubmitSummaryResult,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	SummarizeResultPart,
} from "../summarizerTypes.js";

import type {
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	IAckSummaryResult,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	IBroadcastSummaryResult,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	INackSummaryResult,
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	ISummarizeResults,
} from "./summaryResultTypes.js";

/** The internal reporting outcome of an attempt. A canceled attempt still fails any pending milestones. */
export type SummaryAttemptOutcome =
	| { result: "success" }
	| {
			result: "failure" | "canceled";
			// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
			error: IRetriableFailureError;
			failureMessage: string;
			summaryNack: boolean;
	  };

export class SummarizeResultBuilder {
	// Set before settling the ACK/NACK promise so the reporter can read it from its continuation.
	private attemptOutcome: SummaryAttemptOutcome | undefined;

	public readonly summarySubmitted = new Deferred<
		// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
		SummarizeResultPart<SubmitSummaryResult, SubmitSummaryFailureData>
	>();
	public readonly summaryOpBroadcasted = new Deferred<
		// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
		SummarizeResultPart<IBroadcastSummaryResult>
	>();
	public readonly receivedSummaryAckOrNack = new Deferred<
		// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
		SummarizeResultPart<IAckSummaryResult, INackSummaryResult>
	>();

	public get outcome(): SummaryAttemptOutcome {
		assert(this.attemptOutcome !== undefined, "The summary attempt has not finished");
		return this.attemptOutcome;
	}

	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	public acknowledge(data: IAckSummaryResult): void {
		this.attemptOutcome = { result: "success" };
		this.receivedSummaryAckOrNack.resolve({ success: true, data });
	}

	/**
	 * Fails one or more of the three results as per the passed params.
	 * If submit fails, all three results fail.
	 * If op broadcast fails, only op broadcast result and ack nack result fails.
	 * If ack nack fails, only ack nack result fails.
	 */
	public fail(
		message: string,
		// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
		error: IRetriableFailureError,
		{
			result = "failure",
			submitFailureResult,
			nackSummaryResult,
		}: {
			result?: "failure" | "canceled";
			// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
			submitFailureResult?: SubmitSummaryFailureData | undefined;
			// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
			nackSummaryResult?: INackSummaryResult | undefined;
		} = {},
	): void {
		assert(
			!this.receivedSummaryAckOrNack.isCompleted,
			0x25e /* "no reason to call fail if all promises have been completed" */,
		);

		// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
		const failure: SummarizeResultPart<undefined> = {
			success: false,
			message,
			data: undefined,
			error,
		} as const;

		this.attemptOutcome = {
			result,
			error,
			failureMessage: message,
			summaryNack: nackSummaryResult !== undefined,
		};

		// Note that if any of these are already resolved, it will be a no-op. For example, if ack nack failed but
		// submit summary and op broadcast has already been resolved as passed, only ack nack result will get modified.
		this.summarySubmitted.resolve({ ...failure, data: submitFailureResult });
		this.summaryOpBroadcasted.resolve(failure);
		this.receivedSummaryAckOrNack.resolve({ ...failure, data: nackSummaryResult });
	}
	// eslint-disable-next-line import-x/no-deprecated -- Internal implementation use is supported (AB#88250).
	public build(): ISummarizeResults {
		return {
			summarySubmitted: this.summarySubmitted.promise,
			summaryOpBroadcasted: this.summaryOpBroadcasted.promise,
			receivedSummaryAckOrNack: this.receivedSummaryAckOrNack.promise,
		} as const;
	}
}
