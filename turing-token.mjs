import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const WORKER_PATH = fileURLToPath(new URL("./turing-worker.cjs", import.meta.url))
const REFRESH_INTERVAL_MS = 4 * 60 * 1000 // refresh at 4m (before ~5m upstream expiry)
const TOKEN_MAX_AGE_MS = 5 * 60 * 1000    // never send a stale token older than 5m
const FAIL_BACKOFF_MS = 60 * 1000
const STRUCTURAL_BACKOFF_MS = 10 * 60 * 1000
const FETCH_TIMEOUT_MS = 15_000

const DEFAULT_SHIM_DIRS = [
  join(homedir(), ".local", "share", "magpie-workbuddy-turing-shim"),
  join(homedir(), ".dsh", "turing-sdk-macos-shim"),
]
const DEFAULT_APP_SDK_DIR = join(
  process.env.WORKBUDDY_APP_PATH || "/Applications/WorkBuddy.app",
  "Contents",
  "Resources",
  "app.asar.unpacked",
  "native",
  "turing-sdk",
)

let cache = null // { token: string, fetchedAt: number, ms: number }
let lastError = null
let nextRetryAt = 0
let inFlight = null

function disabled() {
  const v = (process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN || "").trim().toLowerCase()
  return v === "0" || v === "false" || v === "off" || v === "no"
}

function resolveNodeBin() {
  for (const cand of [
    process.env.WORKBUDDY_NODE_BIN,
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "node",
  ]) {
    if (!cand) continue
    if (cand === "node" || existsSync(cand)) return cand
  }
  return "node"
}

function resolveSdkDir() {
  const envDir = (process.env.WORKBUDDY_TURING_SDK_DIR || "").trim()
  if (envDir) return existsSync(join(envDir, "build", "Release", "turing_sdk.node")) ? envDir : ""
  for (const dir of DEFAULT_SHIM_DIRS) {
    if (existsSync(join(dir, "index.cjs")) && existsSync(join(dir, "build", "Release", "turing_sdk.node"))) {
      return dir
    }
  }
  if (process.platform !== "darwin" && existsSync(join(DEFAULT_APP_SDK_DIR, "build", "Release", "turing_sdk.node"))) {
    return DEFAULT_APP_SDK_DIR
  }
  return ""
}

function isDomesticSdk(sdkDir) {
  const variantPath = join(sdkDir, "build", "Release", "turing-sdk-variant.json")
  if (!existsSync(variantPath)) return true
  try {
    const parsed = JSON.parse(readFileSync(variantPath, "utf8"))
    return parsed?.variant === "domestic"
  } catch {
    return false
  }
}

function spawnWorker() {
  const sdkDir = resolveSdkDir()
  if (!sdkDir) {
    lastError = "sdk-missing"
    nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
    return Promise.resolve("")
  }
  if (!isDomesticSdk(sdkDir)) {
    lastError = "sdk-non-domestic"
    nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
    return Promise.resolve("")
  }
  const nodeBin = resolveNodeBin()
  return new Promise((resolve) => {
    let settled = false
    let stdout = ""
    let stderr = ""
    const done = (tok) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      resolve(tok)
    }
    let child
    try {
      child = spawn(nodeBin, [WORKER_PATH, "token"], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME || homedir(),
          TMPDIR: process.env.TMPDIR || "/tmp",
          TURING_SDK_DIR: sdkDir,
          TURING_TIMEOUT_MS: String(FETCH_TIMEOUT_MS),
          TURING_CHANNEL_ID: process.env.WORKBUDDY_TURING_CHANNEL_ID || "109144",
          TURING_PRODUCT_NAME: "WorkBuddy",
          TURING_PRODUCT_VERSION: process.env.WORKBUDDY_APP_VERSION || "5.13.2",
          TURING_KEYCHAIN_STORAGE: "0",
          ...(process.env.WORKBUDDY_APP_PATH ? { WORKBUDDY_APP_PATH: process.env.WORKBUDDY_APP_PATH } : {}),
        },
      })
    } catch (e) {
      lastError = `spawn-failed:${e?.code || e?.message || e}`
      nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
      return done("")
    }
    const killTimer = setTimeout(() => {
      try { child.kill("SIGKILL") } catch {}
      lastError = "parent-timeout"
      nextRetryAt = Date.now() + FAIL_BACKOFF_MS
      done("")
    }, FETCH_TIMEOUT_MS + 3000)
    if (typeof killTimer.unref === "function") killTimer.unref()

    child.stdout.on("data", (chunk) => {
      if (stdout.length < 32768) stdout += String(chunk)
    })
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 2048) stderr += String(chunk)
    })
    child.on("error", (e) => {
      lastError = `child-error:${e?.code || e?.message || e}`
      nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
      done("")
    })
    child.on("close", (code) => {
      const lastLine = stdout.trim().split("\n").at(-1) || ""
      try {
        const msg = JSON.parse(lastLine)
        if (code === 0 && msg?.ok && typeof msg.token === "string" && msg.token.trim()) {
          const tok = msg.token.trim()
          cache = { token: tok, fetchedAt: Date.now(), ms: msg.ms ?? 0 }
          lastError = null
          nextRetryAt = 0
          return done(tok)
        }
        lastError = `${msg?.reason || "exit-" + code}`
      } catch {
        lastError = `bad-json-exit-${code}`
      }
      nextRetryAt = Date.now() + (code === 1 ? STRUCTURAL_BACKOFF_MS : FAIL_BACKOFF_MS)
      done("")
    })
  })
}

export async function getTuringToken() {
  if (disabled()) return ""
  const now = Date.now()
  if (cache && now - cache.fetchedAt < REFRESH_INTERVAL_MS) return cache.token
  if (now < nextRetryAt) {
    return cache && now - cache.fetchedAt < TOKEN_MAX_AGE_MS ? cache.token : ""
  }
  if (!inFlight) {
    inFlight = spawnWorker().finally(() => { inFlight = null })
  }
  const fresh = await inFlight
  if (fresh) return fresh
  return cache && Date.now() - cache.fetchedAt < TOKEN_MAX_AGE_MS ? cache.token : ""
}

// Attaches X-Device-Token for CN WorkBuddy ONLY; never touches workbuddy-ai or API-key sessions.
export async function attachTuringToken(site, headers, account) {
  if (!site || site.ai || account?.source === "key") return false
  const tok = await getTuringToken()
  if (!tok) return false
  if (headers instanceof Headers) {
    headers.set("X-Device-Token", tok)
    headers.delete("X-Machine-ID")
    headers.delete("X-Session-ID")
  } else if (headers && typeof headers === "object") {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "x-machine-id" || k.toLowerCase() === "x-session-id" || k.toLowerCase() === "x-device-token") {
        delete headers[k]
      }
    }
    headers["X-Device-Token"] = tok
  }
  return true
}

export function getTuringStatus() {
  return {
    disabled: disabled(),
    sdkDir: resolveSdkDir() || null,
    cached: !!cache,
    length: cache ? cache.token.length : 0,
    ageMs: cache ? Date.now() - cache.fetchedAt : null,
    lastMs: cache ? cache.ms : null,
    lastError,
  }
}

export const _test = {
  disabled,
  isDomesticSdk,
  resolveSdkDir,
  resolveNodeBin,
}
