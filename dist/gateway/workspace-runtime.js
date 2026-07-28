import { createEventLog } from "./event-log.js";
import { createPauseState } from "./pause-state.js";
import { createPendingPromptStore, } from "./pending-prompts.js";
/**
 * Builds one workspace's isolated runtime. The gateway mirrors no deck state of
 * its own: the completion alert is decided on the device, by the same pure
 * reducer, from the frames that workspace's own stream delivered (#57).
 */
export function createWorkspaceRuntime(options) {
    const eventLog = createEventLog(options.now ? { now: options.now } : {});
    const pauseState = createPauseState();
    const streamClosers = [];
    const hasDeck = () => streamClosers.length > 0;
    const permStore = createPendingPromptStore({
        hasDeck,
        isPaused: () => pauseState.isPaused(),
        ...(options.permissionTimeoutMs !== undefined ? { timeoutMs: options.permissionTimeoutMs } : {}),
    });
    const questionStore = createPendingPromptStore({
        hasDeck,
        isPaused: () => pauseState.isPaused(),
        timeoutMs: options.questionTimeoutMs,
    });
    return {
        eventLog,
        pauseState,
        permStore,
        questionStore,
        heldQuestions: new Map(),
        streamClosers,
        hasDeck,
    };
}
