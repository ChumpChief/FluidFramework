/*!
 * Copyright (c) Microsoft Corporation and contributors. All rights reserved.
 * Licensed under the MIT License.
 */

import { strict as assert } from "node:assert";

import {
	stringToBuffer,
	type IProvideLayerCompatDetails,
	type IProvideLayerCompatSupportRequirements,
} from "@fluid-internal/client-utils";
import {
	MockDocumentDeltaConnection,
	MockDocumentDeltaStorageService,
} from "@fluid-private/test-loader-utils";
import { AttachState } from "@fluidframework/container-definitions";
import { LoaderHeader } from "@fluidframework/container-definitions/internal";
import { FluidErrorTypes, type ConfigTypes } from "@fluidframework/core-interfaces/internal";
import {
	DriverErrorTypes,
	type IDocumentService,
	type IDocumentServiceFactory,
	type IDocumentStorageService,
	type IClientJoin,
	type IResolvedUrl,
	type ISnapshot,
	type IUrlResolver,
	MessageType,
	NackErrorType,
} from "@fluidframework/driver-definitions/internal";
import { NonRetryableError } from "@fluidframework/driver-utils/internal";
import {
	isFluidError,
	MockLogger,
	wrapConfigProviderWithDefaults,
	mixinMonitoringContext,
	createChildLogger,
	toITelemetryLoggerExt,
} from "@fluidframework/telemetry-utils/internal";
import { v4 as uuid } from "uuid";

import { asLegacyAlpha, Container } from "../container.js";
import { Loader } from "../loader.js";
import type { IPendingDetachedContainerState } from "../serializedStateManager.js";
import { getDetachedContainerStateFromSerializedContainer } from "../utils.js";

import { AbsentProperty, failProxy, failSometimeProxy } from "./failProxy.js";
import {
	createTestCodeLoaderProxy,
	createTestDocumentServiceFactoryProxy,
} from "./testProxies.js";

const documentServiceFactoryFailProxy = failSometimeProxy<
	IDocumentServiceFactory & IProvideLayerCompatDetails & IProvideLayerCompatSupportRequirements
>({
	ILayerCompatDetails: AbsentProperty,
	ILayerCompatSupportRequirements: AbsentProperty,
});

describe("loader unit test", () => {
	it("serializeAttached rejects detached and attaching containers", async () => {
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy(),
			documentServiceFactory: documentServiceFactoryFailProxy,
			urlResolver: failProxy(),
			configProvider: {
				getRawConfig: (name): ConfigTypes => {
					if (name === "Fluid.Container.DisableCloseOnAttachFailure") {
						return true;
					}
					return name === "Fluid.Container.enableOfflineFull" ? false : undefined;
				},
			},
		});
		const detached = asLegacyAlpha(await loader.createDetachedContainer({ package: "none" }));
		for (const includePendingLocalState of [true, false]) {
			await assert.rejects(
				detached.serializeAttached({ includePendingLocalState }),
				/Container must be attached, open, and not disposed/,
			);
		}
		await assert.rejects(detached.attach({ url: "none" }));
		assert.equal(detached.attachState, AttachState.Attaching);
		assert.equal(detached.closed, false);
		for (const includePendingLocalState of [true, false]) {
			await assert.rejects(
				detached.serializeAttached({ includePendingLocalState }),
				/Container must be attached, open, and not disposed/,
			);
		}
	});

	it("rehydrateDetachedContainerFromSnapshot with invalid format", async () => {
		const loader = new Loader({
			codeLoader: failProxy(),
			documentServiceFactory: documentServiceFactoryFailProxy,
			urlResolver: failProxy(),
		});

		try {
			await loader.rehydrateDetachedContainerFromSnapshot(`{"foo":"bar"}`);
			assert.fail("should fail");
		} catch (error) {
			assert.strict(isFluidError(error), `should be a Fluid error: ${error}`);
			assert.strictEqual(
				error.errorType,
				FluidErrorTypes.usageError,
				"should be a usage error",
			);
		}
	});

	it("rehydrateDetachedContainerFromSnapshot with valid format", async () => {
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy(),
			documentServiceFactory: documentServiceFactoryFailProxy,
			urlResolver: failProxy(),
		});
		const detached = await loader.createDetachedContainer({ package: "none" });
		const detachedContainerState = detached.serialize();
		const parsedState = JSON.parse(detachedContainerState) as IPendingDetachedContainerState;
		assert.strictEqual(parsedState.attached, false);
		assert.strictEqual(parsedState.hasAttachmentBlobs, false);
		assert.strictEqual(Object.keys(parsedState.snapshotBlobs).length, 4);
		assert(parsedState.baseSnapshot !== undefined);
		await loader.rehydrateDetachedContainerFromSnapshot(detachedContainerState);
	});

	it("rehydrateDetachedContainerFromSnapshot with valid format and attachment blobs", async () => {
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy({ createDetachedBlob: true }),
			documentServiceFactory: documentServiceFactoryFailProxy,
			urlResolver: failProxy(),
		});
		const detached = await loader.createDetachedContainer({ package: "none" });
		const detachedContainerState = detached.serialize();
		const parsedState = JSON.parse(detachedContainerState) as IPendingDetachedContainerState;
		assert.strictEqual(parsedState.attached, false);
		assert.strictEqual(parsedState.hasAttachmentBlobs, true);
		assert.strictEqual(Object.keys(parsedState.snapshotBlobs).length, 4);
		assert(parsedState.baseSnapshot !== undefined);
		await loader.rehydrateDetachedContainerFromSnapshot(detachedContainerState);
	});

	it("serialize and rehydrateDetachedContainerFromSnapshot while attaching", async () => {
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy(),
			documentServiceFactory: documentServiceFactoryFailProxy,
			urlResolver: failProxy(),
			configProvider: {
				getRawConfig: (name): ConfigTypes =>
					name === "Fluid.Container.DisableCloseOnAttachFailure" ? true : undefined,
			},
		});
		const detached = await loader.createDetachedContainer({ package: "none" });
		await detached.attach({ url: "none" }).then(
			() => assert.fail("attach should fail"),
			() => {},
		);

		assert.strictEqual(detached.closed, false);
		assert.strictEqual(detached.attachState, AttachState.Attaching);

		const detachedContainerState = detached.serialize();
		const parsedState = JSON.parse(detachedContainerState) as IPendingDetachedContainerState;
		assert.strictEqual(parsedState.attached, false);
		assert.strictEqual(parsedState.hasAttachmentBlobs, false);
		assert.strictEqual(Object.keys(parsedState.snapshotBlobs).length, 4);
		assert.deepStrictEqual(parsedState.pendingRuntimeState, { pending: [] });
		assert(parsedState.baseSnapshot !== undefined);
		await loader.rehydrateDetachedContainerFromSnapshot(detachedContainerState);
	});

	it("serialize and rehydrateDetachedContainerFromSnapshot while attaching with valid format and attachment blobs", async () => {
		const resolvedUrl: IResolvedUrl = {
			id: uuid(),
			endpoints: {},
			tokens: {},
			type: "fluid",
			url: "none",
		};
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy({ createDetachedBlob: true }),
			documentServiceFactory: createTestDocumentServiceFactoryProxy(resolvedUrl),
			urlResolver: failSometimeProxy<IUrlResolver>({
				resolve: async () => resolvedUrl,
			}),
			configProvider: {
				getRawConfig: (name): ConfigTypes =>
					name === "Fluid.Container.DisableCloseOnAttachFailure" ? true : undefined,
			},
		});
		const detached = await loader.createDetachedContainer({ package: "none" });

		await detached.attach({ url: "none" }).then(
			() => assert.fail("attach should fail"),
			() => {},
		);

		assert.strictEqual(detached.closed, false);
		assert.strictEqual(detached.attachState, AttachState.Attaching);

		const detachedContainerState = detached.serialize();
		const parsedState = JSON.parse(detachedContainerState) as IPendingDetachedContainerState;
		assert.strictEqual(parsedState.attached, false);
		assert.strictEqual(parsedState.hasAttachmentBlobs, true);
		assert.strictEqual(Object.keys(parsedState.snapshotBlobs).length, 4);
		assert(parsedState.baseSnapshot !== undefined);
		await loader.rehydrateDetachedContainerFromSnapshot(detachedContainerState);
	});

	it("ConnectionStateHandler feature gate overrides", () => {
		const configProvider = wrapConfigProviderWithDefaults(
			undefined, // original provider
			{
				"Fluid.Container.DisableCatchUpBeforeDeclaringConnected": true,
				"Fluid.Container.DisableJoinSignalWait": true,
			},
		);

		const logger = mixinMonitoringContext(
			createChildLogger({ logger: new MockLogger() }),
			configProvider,
		);

		// Ensure that this call does not crash due to potential reentrnacy:
		// - Container.constructor
		// - ConnectionStateHandler.constructor
		// - fetching overwrites from config
		// - logs event about fetching config
		// - calls property getters on logger setup by Container.constructor
		// - containerConnectionState getter
		// - Container.connectionState getter
		// - Container.connectionStateHandler.connectionState - crash, as Container.connectionStateHandler is undefined (not setup yet).
		new Container({
			urlResolver: failProxy(),
			documentServiceFactory: documentServiceFactoryFailProxy,
			codeLoader: createTestCodeLoaderProxy(),
			options: {},
			scope: {},
			subLogger: toITelemetryLoggerExt(logger.logger),
		});
	});

	it("can attach with `IRuntime` only implementing `setConnectionState`", async () => {
		const resolvedUrl: IResolvedUrl = {
			id: "none",
			endpoints: {},
			tokens: {},
			type: "fluid",
			url: "none",
		};
		const urlResolver = failSometimeProxy<IUrlResolver>({
			resolve: async () => resolvedUrl,
		});
		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy({ runtimeWithout_setConnectionStatus: true }),
			documentServiceFactory: createTestDocumentServiceFactoryProxy(resolvedUrl),
			urlResolver,
		});
		const container = await loader.createDetachedContainer({ package: "none" });
		await container.attach({ url: "none" });
	});

	for (const trigger of [
		"socket authorization error",
		"disposal from disconnected listener",
		"disposal from disconnected listener after a fatal NACK",
		"disposal from closed listener after a fatal NACK",
		"explicit disposal",
	] as const) {
		it(`preserves the runtime disposal cause after ${trigger}`, async () => {
			const resolvedUrl: IResolvedUrl = {
				id: "test",
				endpoints: {},
				tokens: {},
				type: "fluid",
				url: "https://localhost/tenant/test",
			};
			const urlResolver = failSometimeProxy<IUrlResolver>({
				resolve: async () => resolvedUrl,
			});
			const detached = await new Loader({
				urlResolver,
				codeLoader: createTestCodeLoaderProxy(),
				documentServiceFactory: createTestDocumentServiceFactoryProxy(resolvedUrl),
			}).createDetachedContainer({ package: "none" });
			const state = getDetachedContainerStateFromSerializedContainer(detached.serialize());
			detached.dispose();
			assert(state.baseSnapshot !== undefined);
			const snapshot: ISnapshot = {
				snapshotTree: { ...state.baseSnapshot, id: "test-snapshot" },
				blobContents: new Map(
					Object.entries(state.snapshotBlobs).map(([id, blob]) => [
						id,
						stringToBuffer(blob, "utf8"),
					]),
				),
				ops: [],
				sequenceNumber: 0,
				latestSequenceNumber: 0,
				snapshotFormatV: 1,
			};
			const connection = new MockDocumentDeltaConnection("test-client");
			let runtimeError: Error | undefined;
			const loader = new Loader({
				urlResolver,
				documentServiceFactory: failSometimeProxy<
					IDocumentServiceFactory &
						IProvideLayerCompatDetails &
						IProvideLayerCompatSupportRequirements
				>({
					createDocumentService: async () =>
						failSometimeProxy<IDocumentService>({
							resolvedUrl,
							policies: { supportGetSnapshotApi: true },
							connectToStorage: async () =>
								failSometimeProxy<IDocumentStorageService>({
									getSnapshot: async () => snapshot,
									getVersions: async () => [{ id: "test-snapshot", treeId: "test-snapshot" }],
									getSnapshotTree: async () => snapshot.snapshotTree,
									readBlob: async (id) => {
										const blob = snapshot.blobContents.get(id);
										assert(blob !== undefined);
										return blob;
									},
								}),
							connectToDeltaStorage: async () => new MockDocumentDeltaStorageService([]),
							connectToDeltaStream: async () => connection,
							dispose: () => {},
							on: AbsentProperty,
							off: AbsentProperty,
						}),
					ILayerCompatDetails: AbsentProperty,
					ILayerCompatSupportRequirements: AbsentProperty,
				}),
				codeLoader: createTestCodeLoaderProxy({
					runtimeWithout_setConnectionStatus: true,
					disposeRuntime: (cause) => {
						runtimeError = cause;
					},
				}),
			});
			const container = await loader.resolve({
				url: resolvedUrl.url,
				headers: {
					[LoaderHeader.loadMode]: { opsBeforeReturn: "cached" },
					[LoaderHeader.reconnect]: false,
					[LoaderHeader.clientDetails]: {
						capabilities: { interactive: false },
						type: "summarizer",
					},
				},
			});
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			assert(connection.listenerCount("disconnect") > 0);
			const fatalNack = trigger.endsWith("after a fatal NACK");
			const disposeOnClosed = trigger === "disposal from closed listener after a fatal NACK";
			const disposeOnDisconnect = trigger.startsWith("disposal from disconnected listener");
			if (disposeOnDisconnect || disposeOnClosed) {
				const connected = new Promise<void>((resolve) =>
					container.once("connected", () => resolve()),
				);
				const join: IClientJoin = {
					clientId: connection.clientId,
					detail: {
						mode: "write",
						details: { capabilities: { interactive: false }, type: "summarizer" },
						permission: [],
						user: connection.claims.user,
						scopes: connection.claims.scopes,
						timestamp: 0,
					},
				};
				connection.emitOp(resolvedUrl.id, [
					{
						type: MessageType.ClientJoin,
						// The protocol uses null for system messages.
						// eslint-disable-next-line unicorn/no-null
						clientId: null,
						sequenceNumber: 1,
						minimumSequenceNumber: 0,
						referenceSequenceNumber: 0,
						clientSequenceNumber: 1,
						contents: undefined,
						timestamp: 0,
						data: JSON.stringify(join),
					},
				]);
				await connected;
				if (disposeOnClosed) {
					container.once("closed", () => container.dispose());
				} else {
					container.once("disconnected", () => container.dispose());
				}
			}
			const error = new NonRetryableError("test error", DriverErrorTypes.authorizationError, {
				driverVersion: undefined,
			});
			const disposalErrors: unknown[] = [];
			container.once("disposed", (cause) => disposalErrors.push(cause));
			if (trigger === "explicit disposal") {
				container.dispose(error);
				assert.deepEqual(disposalErrors, [error]);
			} else {
				const closeErrors: unknown[] = [];
				container.once("closed", (cause) => closeErrors.push(cause));
				if (fatalNack) {
					connection.emitNack(resolvedUrl.id, [
						{
							content: {
								code: 403,
								type: NackErrorType.BadRequestError,
								message: "test nack",
							},
						},
					]);
				} else {
					connection.emit("disconnect", error);
				}
				const expectedCloseError = disposeOnClosed ? runtimeError : undefined;
				assert.deepEqual(closeErrors, disposeOnDisconnect ? [] : [expectedCloseError]);
				assert.deepEqual(disposalErrors, [undefined]);
			}
			if (fatalNack) {
				assert(isFluidError(runtimeError));
				assert.strictEqual(
					runtimeError.message,
					`Nack (${NackErrorType.BadRequestError}): test nack`,
				);
				assert.strictEqual(runtimeError.getTelemetryProperties().canRetry, false);
			} else {
				assert.strictEqual(runtimeError, error);
			}
		});
	}
});

describe("DisableLoadConnectionRetries", () => {
	const resolvedUrl: IResolvedUrl = {
		id: uuid(),
		endpoints: {},
		tokens: {},
		type: "fluid",
		url: `https://localhost/tenant/${uuid()}`,
	};

	const urlResolver = failSometimeProxy<IUrlResolver>({
		resolve: async () => resolvedUrl,
	});

	function createRetryableError(message: string): Error {
		const error = new Error(message);
		(error as unknown as { canRetry: boolean }).canRetry = true;
		return error;
	}

	it("load rejects when connectToStorage fails with retryable error and flag is enabled", async () => {
		const documentServiceFactory = failSometimeProxy<
			IDocumentServiceFactory &
				IProvideLayerCompatDetails &
				IProvideLayerCompatSupportRequirements
		>({
			createDocumentService: async () =>
				failSometimeProxy<IDocumentService>({
					policies: {},
					resolvedUrl,
					connectToStorage: async () => {
						throw createRetryableError("transient storage failure");
					},
					connectToDeltaStream: async () => new Promise(() => {}),
					on: AbsentProperty,
					off: AbsentProperty,
					dispose: () => {},
				}),
			ILayerCompatDetails: AbsentProperty,
			ILayerCompatSupportRequirements: AbsentProperty,
		});

		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy(),
			documentServiceFactory,
			urlResolver,
			configProvider: {
				getRawConfig: (name): ConfigTypes =>
					name === "Fluid.Container.DisableLoadConnectionRetries" ? true : undefined,
			},
		});

		// With the flag enabled, the load should reject immediately instead of retrying.
		await assert.rejects(
			async () => loader.resolve({ url: "test" }),
			"Load should reject when storage connection fails with retries disabled",
		);
	});

	it("load rejects when connectToDeltaStream fails with retryable error and flag is enabled", async () => {
		const documentServiceFactory = failSometimeProxy<
			IDocumentServiceFactory &
				IProvideLayerCompatDetails &
				IProvideLayerCompatSupportRequirements
		>({
			createDocumentService: async () =>
				failSometimeProxy<IDocumentService>({
					policies: {},
					resolvedUrl,
					connectToStorage: async () => new Promise(() => {}),
					connectToDeltaStream: async (): Promise<never> => {
						throw createRetryableError("transient connection failure");
					},
					on: AbsentProperty,
					off: AbsentProperty,
					dispose: () => {},
				}),
			ILayerCompatDetails: AbsentProperty,
			ILayerCompatSupportRequirements: AbsentProperty,
		});

		const loader = new Loader({
			codeLoader: createTestCodeLoaderProxy(),
			documentServiceFactory,
			urlResolver,
			configProvider: {
				getRawConfig: (name): ConfigTypes =>
					name === "Fluid.Container.DisableLoadConnectionRetries" ? true : undefined,
			},
		});

		// With the flag enabled, the load should reject immediately instead of retrying.
		await assert.rejects(
			async () => loader.resolve({ url: "test" }),
			"Load should reject when delta connection fails with retries disabled",
		);
	});
});
