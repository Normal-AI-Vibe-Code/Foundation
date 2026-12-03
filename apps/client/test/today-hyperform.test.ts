/**
 * HyperForm on Today, the pure part (src/today/hyperformLogic.ts): a row's words and dot say where its app is in
 * HyperForm's deploys (a failed newest deploy is bad even while the old one serves; one under way is warn); the
 * line under the apps says whose HyperForm and how old the read is, or how to connect; a read older than five
 * minutes is read again, and only for a linked person.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { deployTone, deployWords, hyperformLine, shouldRead, STALE_MS, type AppDeploy, type HyperFormState } from "../src/today/hyperformLogic";

const NOW = 1_800_000_000_000;
const H = 3600_000;
const d = (x: Partial<AppDeploy>): AppDeploy => ({ project: "p", service: "web", status: "active", lastDeploy: "active", deployedAt: NOW - 2 * H, access: "members", ...x });

test("a row's dot and words follow its newest deploy", () => {
  assert.equal(deployTone(undefined), undefined);
  assert.equal(deployWords(undefined), "");
  assert.equal(deployTone(d({})), "ok");
  assert.equal(deployWords(d({}), NOW), "deployed 2h ago");
  assert.equal(deployTone(d({ lastDeploy: "failed", deployedAt: NOW - 26 * H })), "bad", "failed, even while the last good one is still serving");
  assert.equal(deployWords(d({ lastDeploy: "failed", deployedAt: NOW - 26 * H }), NOW), "last deploy failed yesterday");
  assert.equal(deployTone(d({ lastDeploy: "building", deployedAt: null })), "warn");
  assert.equal(deployWords(d({ lastDeploy: "building", deployedAt: null }), NOW), "building");
  assert.equal(deployTone(d({ status: "stopped", lastDeploy: "superseded" })), undefined, "stopped: no dot");
  assert.equal(deployWords(d({ status: "stopped", lastDeploy: "superseded" }), NOW), "stopped");
  assert.equal(deployWords(d({ deployedAt: null }), NOW), "", "live, but HyperForm didn't say when: nothing to add");
  assert.equal(deployTone(d({ lastDeploy: null, status: "crashed" })), "bad", "no deployments listed: the service's own state");
  // the real HyperForm, 2026-11-29: an idle app's newest deployment reads "sleeping" (it wakes on its next request)
  assert.equal(deployTone(d({ lastDeploy: "sleeping" })), "ok");
  assert.equal(deployWords(d({ lastDeploy: "sleeping", deployedAt: NOW - 3 * 24 * H }), NOW), "deployed 3 days ago");
});

const h = (x: Partial<HyperFormState>): HyperFormState => ({ connected: true, server: "dock.apps.normallab.co", readAt: NOW - 3 * 60_000, projects: 9, error: null, ...x });

test("the line under the apps", () => {
  assert.equal(hyperformLine(undefined), "");
  assert.match(hyperformLine(h({ connected: false })), /^Connect HyperForm/);
  assert.equal(hyperformLine(h({ readAt: null }), NOW), "Reading your projects on dock.apps.normallab.co…");
  assert.equal(hyperformLine(h({}), NOW), "9 projects on dock.apps.normallab.co, read 3m ago");
  assert.equal(hyperformLine(h({ projects: 1 }), NOW), "1 project on dock.apps.normallab.co, read 3m ago");
  assert.equal(hyperformLine(h({ error: "HyperForm answered 503" }), NOW), "9 projects on dock.apps.normallab.co, read 3m ago. The last try didn't work: HyperForm answered 503");
});

test("read again when old, and only for a linked person", () => {
  assert.equal(shouldRead(undefined, NOW), false);
  assert.equal(shouldRead(h({ connected: false, readAt: null }), NOW), false);
  assert.equal(shouldRead(h({ readAt: null }), NOW), true);
  assert.equal(shouldRead(h({ readAt: NOW - STALE_MS + 1000 }), NOW), false);
  assert.equal(shouldRead(h({ readAt: NOW - STALE_MS - 1000 }), NOW), true);
});
