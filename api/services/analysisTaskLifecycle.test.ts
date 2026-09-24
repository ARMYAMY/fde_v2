import { describe, expect, it } from "vitest";
import {
  getCompensationAction,
  getFailureTransition,
  MAX_TASK_ATTEMPTS,
} from "./analysisTaskLifecycle";

describe("analysis task retry transition", () => {
  it("requeues after the first and second failed attempts", () => {
    expect(getFailureTransition(0)).toEqual({
      retryCount: 1,
      status: "pending",
      step: "retry_waiting",
    });
    expect(getFailureTransition(1)).toEqual({
      retryCount: 2,
      status: "pending",
      step: "retry_waiting",
    });
  });

  it("stops after exactly three failed attempts", () => {
    expect(MAX_TASK_ATTEMPTS).toBe(3);
    expect(getFailureTransition(2)).toEqual({
      retryCount: 3,
      status: "failed",
      step: "failed",
    });
  });
});

describe("analysis compensation decision", () => {
  it("never recreates an automatically exhausted failed task", () => {
    expect(
      getCompensationAction({
        hasCurrentSummary: false,
        hasTranscript: true,
        latestTaskStatus: "failed",
      })
    ).toBe("skip");
  });

  it("re-enqueues a stranded pending task and creates only when no task exists", () => {
    expect(
      getCompensationAction({
        hasCurrentSummary: false,
        hasTranscript: true,
        latestTaskStatus: "pending",
      })
    ).toBe("enqueue");
    expect(
      getCompensationAction({
        hasCurrentSummary: false,
        hasTranscript: true,
        latestTaskStatus: null,
      })
    ).toBe("create");
  });
});
