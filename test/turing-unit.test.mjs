import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { attachTuringToken, getTuringStatus, _test } from "../turing-token.mjs"

test("international site (workbuddy-ai) is strictly exempt from token attachment", async () => {
  const headers = new Headers({ "X-Machine-ID": "keep-me", "X-Session-ID": "keep-session" })
  const attached = await attachTuringToken({ ai: true, name: "WorkBuddy AI" }, headers, { source: "oauth" })
  assert.equal(attached, false)
  assert.equal(headers.has("X-Device-Token"), false)
  assert.equal(headers.get("X-Machine-ID"), "keep-me")
  assert.equal(headers.get("X-Session-ID"), "keep-session")
})

test("API-key sessions never attach device token", async () => {
  const headers = { "X-Machine-ID": "keep-me" }
  const attached = await attachTuringToken({ ai: false, name: "WorkBuddy" }, headers, { source: "key" })
  assert.equal(attached, false)
  assert.equal("X-Device-Token" in headers, false)
  assert.equal(headers["X-Machine-ID"], "keep-me")
})

test("null or missing site is a safe no-op", async () => {
  assert.equal(await attachTuringToken(null, new Headers(), {}), false)
  assert.equal(await attachTuringToken(undefined, {}, {}), false)
})

test("MAGPIE_WORKBUDDY_DEVICE_TOKEN=0 disables injection cleanly", () => {
  const prev = process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN
  try {
    process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN = "0"
    assert.equal(_test.disabled(), true)
    assert.equal(getTuringStatus().disabled, true)

    process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN = "false"
    assert.equal(_test.disabled(), true)

    delete process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN
    assert.equal(_test.disabled(), false)
  } finally {
    if (prev === undefined) delete process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN
    else process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN = prev
  }
})

test("isDomesticSdk allows only domestic variant and fails closed on non-domestic or corrupt JSON", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-turing-test-"))
  try {
    const rel = join(root, "build", "Release")
    mkdirSync(rel, { recursive: true })

    // No variant file -> permissive default
    assert.equal(_test.isDomesticSdk(root), true)

    writeFileSync(join(rel, "turing-sdk-variant.json"), JSON.stringify({ variant: "domestic" }))
    assert.equal(_test.isDomesticSdk(root), true)

    writeFileSync(join(rel, "turing-sdk-variant.json"), JSON.stringify({ variant: "international" }))
    assert.equal(_test.isDomesticSdk(root), false)

    writeFileSync(join(rel, "turing-sdk-variant.json"), "{invalid json")
    assert.equal(_test.isDomesticSdk(root), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("resolveSdkDir returns empty string when explicit override lacks native binary", () => {
  const prev = process.env.WORKBUDDY_TURING_SDK_DIR
  const root = mkdtempSync(join(tmpdir(), "wb-turing-empty-"))
  try {
    process.env.WORKBUDDY_TURING_SDK_DIR = root
    assert.equal(_test.resolveSdkDir(), "")
  } finally {
    if (prev === undefined) delete process.env.WORKBUDDY_TURING_SDK_DIR
    else process.env.WORKBUDDY_TURING_SDK_DIR = prev
    rmSync(root, { recursive: true, force: true })
  }
})
