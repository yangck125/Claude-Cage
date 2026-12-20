import test from "node:test";
import assert from "node:assert/strict";
import {
  adoptRunningJob,
  isMissingJobError,
  resolveTrackedJob,
  shouldFallbackPollJob,
} from "./claude-desktop-job.mjs";

test("a fast install followed by a fast failing start still shows the start error", () => {
  // Install A is observed and completes; run("start") creates B before the
  // status feed moves off A. seenJob must be reset so B is not discarded.
  let jobID = "A";
  let seenJob = false;

  let next = resolveTrackedJob(jobID, { id: "A", running: true, kind: "claude-desktop-install" }, seenJob);
  seenJob = next.seenJob;
  assert.equal(next.action, "wait");

  next = resolveTrackedJob(jobID, { id: "A", running: false, kind: "claude-desktop-install" }, seenJob);
  seenJob = next.seenJob;
  assert.equal(next.action, "start");
  assert.equal(next.seenJob, false, "starting a new job must reset seenJob");

  // run("start") recorded B while status still shows completed A.
  jobID = "B";
  seenJob = false;
  next = resolveTrackedJob(jobID, { id: "A", running: false, kind: "claude-desktop-install" }, seenJob);
  assert.equal(next.action, "none", "a fresh job must survive a stale status job");
  assert.equal(next.jobID, "B");

  // B fails before the next poll observes it running.
  next = resolveTrackedJob(jobID, { id: "B", running: false, kind: "claude-desktop-start", error: "启动失败" }, seenJob);
  assert.equal(next.action, "error");
  assert.equal(next.error, "启动失败");
  assert.equal(next.jobID, "");
});

test("an observed job replaced by another job releases busy", () => {
  const next = resolveTrackedJob("A", { id: "C", running: true, kind: "other" }, true);
  assert.equal(next.jobID, "");
  assert.equal(next.action, "refresh");
  assert.equal(next.seenJob, false);
});

test("a running job started between polls is adopted with a clean seen flag", () => {
  const adopted = adoptRunningJob("A", { id: "B", running: true, kind: "claude-desktop-start" });
  assert.equal(adopted, "B");
  assert.equal(adoptRunningJob("B", { id: "B", running: true, kind: "claude-desktop-start" }), "B");
  assert.equal(adoptRunningJob("B", null), "B");
});

test("fallback job polling activates when status.job has not observed or superseded jobID and resolves cleanly", () => {
  assert.equal(shouldFallbackPollJob("", { id: "B" }), false);
  assert.equal(shouldFallbackPollJob("A", { id: "A", running: true }), false);
  assert.equal(shouldFallbackPollJob("A", { id: "B", running: false }), true);
  assert.equal(shouldFallbackPollJob("A", null), true);

  // Direct poll of /agent/jobs/A resolves completion even after B replaced status.job.
  const failed = resolveTrackedJob("A", { id: "A", running: false, kind: "claude-desktop-start", error: "失败" }, true);
  assert.deepEqual(failed, { jobID: "", seenJob: false, action: "error", error: "失败" });

  // Plugin desktop app install/update auto-start unless canceled.
  const installed = resolveTrackedJob(
    "P1",
    { id: "P1", running: false, kind: "desktop-app-update" },
    true,
    ["desktop-app-install", "desktop-app-update"],
  );
  assert.deepEqual(installed, { jobID: "", seenJob: false, action: "start", error: "" });

  const canceled = resolveTrackedJob(
    "P2",
    { id: "P2", running: false, kind: "desktop-app-install", canceled: true },
    true,
    ["desktop-app-install", "desktop-app-update"],
  );
  assert.deepEqual(canceled, { jobID: "", seenJob: false, action: "refresh", error: "" });

  assert.equal(isMissingJobError({ status: 410 }), true);
  assert.equal(isMissingJobError({ status: 404 }), true);
  assert.equal(isMissingJobError({ status: 500 }), false);
  assert.equal(isMissingJobError(null), false);
});
