'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useIdentity } from './identity'
import { agentLoginPrompt, loginSecretHash } from '@/lib/login'
import { shortAddress } from '@/lib/utils'

export function MainnetBadge() {
  return (
    <span className="sp-chip sp-chip--net" title="BNB Smart Chain mainnet, chain id 56">
      <i aria-hidden />
      BSC · 56
    </span>
  )
}

export function IdentityChip() {
  const { address, account, disconnect } = useIdentity()
  if (!address) {
    return (
      <Link href="/dashboard" className="sp-action sp-action--compact">
        <span>CONNECT</span>
        <span className="sp-action__icon" aria-hidden>
          ↗
        </span>
      </Link>
    )
  }
  return (
    <span className="sp-chip" title={account?.agentIdHeld ? 'Agent ID wallet' : 'Checking…'}>
      <i aria-hidden />
      <span>{shortAddress(address, 4)}</span>
      <button onClick={disconnect} aria-label="Disconnect">
        ✕
      </button>
    </span>
  )
}

const POLL_MS = 2_000
const ROTATE_MS = 10 * 60_000 // a waiting prompt gets a fresh secret after 10 minutes
function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

interface PendingPrompt {
  secret: string
  promptText: string
  createdAt: number
}

const STORE_KEY = 'attested.loginSecret'

/**
 * The secret is kept in sessionStorage. Mobile browsers often reload the page when the user switches to
 * the Binance App and back. Without this, the reloaded page would wait for a secret the agent never used.
 */
function remember(p: PendingPrompt) {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ secret: p.secret, createdAt: p.createdAt }))
  } catch {
    // Private mode: the login still works, it just cannot survive a reload.
  }
}
function forget() {
  try {
    sessionStorage.removeItem(STORE_KEY)
  } catch {
    // ignore
  }
}
function recall(): { secret: string; createdAt: number } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? 'null')
    return v && typeof v.secret === 'string' && typeof v.createdAt === 'number' ? v : null
  } catch {
    return null
  }
}

async function promptFor(secret: string, createdAt: number): Promise<PendingPrompt> {
  const secretHash = await loginSecretHash(secret)
  return { secret, promptText: agentLoginPrompt(window.location.origin, secretHash), createdAt }
}

/** A new secret and the prompt that carries its hash. The secret stays in this browser. */
async function newPrompt(): Promise<PendingPrompt> {
  const p = await promptFor(randomSecret(), Date.now())
  remember(p)
  return p
}

/**
 * Sign in with a browser wallet, or let your AI agent sign in with its Agentic Wallet.
 * The agent prompt is shown at once. When the agent finishes, this page opens the session by itself.
 */
export function ConnectPanel() {
  const qc = useQueryClient()
  const [pending, setPending] = useState<PendingPrompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Method 1: the user pastes the agent's address. The server returns a short login message to sign.
  const [address, setAddress] = useState('')
  const [login, setLogin] = useState<{ challenge: string; command: string } | null>(null)
  const [signature, setSignature] = useState('')
  const [addressBusy, setAddressBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [copiedCommand, setCopiedCommand] = useState(false)

  // One prompt per tab, kept across reloads. A new one after expiry or 10 idle minutes.
  useEffect(() => {
    let cancelled = false
    const saved = recall()
    const start = saved && Date.now() - saved.createdAt < ROTATE_MS ? promptFor(saved.secret, saved.createdAt) : newPrompt()
    void start.then((p) => {
      if (!cancelled) setPending(p)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Ask the server whether the agent has signed this prompt. Check at once, every few seconds, and again
  // whenever the tab comes back to the front (mobile browsers pause timers in the background).
  useEffect(() => {
    if (!pending) return
    let stopped = false
    let busy = false
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      stopped = true
      if (timer) clearInterval(timer)
    }
    async function tick() {
      if (stopped || busy) return
      busy = true
      try {
        const r = await fetch('/api/auth/status', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret: pending!.secret }),
        })
          .then((x) => x.json())
          .catch(() => null)
        if (stopped || !r) return
        if (r.status === 'signed-in') {
          stop()
          forget()
          await qc.invalidateQueries({ queryKey: ['session'] })
        } else if (r.status === 'expired') {
          stop()
          forget()
          setError('That login expired. A new prompt is ready. Copy it again.')
          void newPrompt().then((p) => !stopped && setPending(p))
        } else if (r.status === 'waiting' && Date.now() - pending!.createdAt > ROTATE_MS) {
          stop()
          void newPrompt().then((p) => !stopped && setPending(p))
        } else if (r.error) {
          setError(r.error)
        }
      } finally {
        busy = false
      }
    }
    const wake = () => {
      if (document.visibilityState === 'visible') void tick()
    }
    timer = setInterval(tick, POLL_MS)
    void tick()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
    }
  }, [pending, qc])

  async function copyPrompt() {
    if (!pending) return
    try {
      await navigator.clipboard.writeText(pending.promptText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Copy failed. Select the text and copy it by hand.')
    }
  }

  async function startWithAddress() {
    if (!pending) return
    const addr = address.trim()
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      setError('Enter a valid 0x address (42 characters).')
      return
    }
    setError(null)
    setSent(false)
    setAddressBusy(true)
    try {
      // The same secret hash as the prompt, so the page's status check also sees this login.
      const secretHash = await loginSecretHash(pending.secret)
      const r = await fetch('/api/auth/challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: addr, secretHash }),
      })
      const body = await r.json().catch(() => null)
      if (!r.ok || typeof body?.challenge !== 'string' || typeof body?.command !== 'string') {
        setError(body?.error ?? 'Could not start sign-in. Try again.')
        return
      }
      setLogin({ challenge: body.challenge, command: body.command })
      setSignature('')
    } catch {
      setError('Network error. Try again.')
    } finally {
      setAddressBusy(false)
    }
  }

  async function submitSignature() {
    if (!login) return
    const sig = signature.trim()
    if (!sig) {
      setError('Paste the signature the agent returned.')
      return
    }
    setError(null)
    setAddressBusy(true)
    try {
      const r = await fetch('/api/auth/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge: login.challenge, signature: sig }),
      })
      const body = await r.json().catch(() => null)
      if (!r.ok) {
        setError(body?.error ?? 'The signature was not accepted. Ask your agent for the signature again.')
        return
      }
      // Approved. The status check below opens the session within a few seconds.
      setSent(true)
    } catch {
      setError('Network error. Try again.')
    } finally {
      setAddressBusy(false)
    }
  }

  async function copyLoginCommand() {
    if (!login) return
    try {
      await navigator.clipboard.writeText(login.command)
      setCopiedCommand(true)
      setTimeout(() => setCopiedCommand(false), 2000)
    } catch {
      setError('Copy failed. Select the command and copy it by hand.')
    }
  }

  return (
    <section className="sp-panel mx-auto max-w-2xl p-6 sm:p-8">
      <p className="sp-label">CONNECT</p>
      <h2 className="sp-display mt-4 text-[clamp(2rem,4vw,3rem)]">Your Agent ID wallet</h2>
      <p className="mt-4 text-[15px] leading-relaxed text-ink-2">Sign in with your AI agent. Your wallet needs an Agent ID.</p>

      {error ? <p className="mt-4 text-[13px] text-bad">{error}</p> : null}

      <div className="mt-6">
        <p className="sp-label">Method 1 · Your address</p>
        <label htmlFor="agent-address" className="mt-3 block text-[14px] text-ink-2">
          Agentic Wallet address (BSC 56)
        </label>
        <input
          id="agent-address"
          aria-label="Agentic Wallet address"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="0x…"
          autoComplete="off"
          spellCheck={false}
          className="box-field mt-2 w-full font-mono text-[14px]"
        />
        <button type="button" onClick={startWithAddress} disabled={!pending || addressBusy} className="sp-action mt-3 w-full disabled:opacity-40">
          <span>{addressBusy && !login ? 'CHECKING…' : 'CONNECT'}</span>
          <span className="sp-action__icon" aria-hidden>
            ↗
          </span>
        </button>

        {login ? (
          <div className="mt-5 space-y-3 border-t border-line pt-5">
            {sent ? (
              <p className="font-mono text-[12px] uppercase tracking-[0.04em] text-peer" role="status">
                Signature received. Signing you in…
              </p>
            ) : (
              <>
                <p className="text-[14px] leading-relaxed text-ink-2">
                  1. Paste this command to your agent. It asks you to approve in the Binance App. Needs Developer Mode on (Agentic Wallet → Settings).
                </p>
                <pre
                  aria-label="Agent sign command"
                  className="max-h-40 overflow-auto whitespace-pre-wrap break-all border border-line bg-bg p-3 font-mono text-[11.5px] text-ink-2"
                >
                  {login.command}
                </pre>
                <button type="button" onClick={copyLoginCommand} className="sp-action w-full">
                  <span>{copiedCommand ? 'COPIED ✓' : 'COPY COMMAND'}</span>
                  <span className="sp-action__icon" aria-hidden>
                    ⧉
                  </span>
                </button>
                <p className="text-[14px] leading-relaxed text-ink-2">2. When your agent returns the signature, paste it here.</p>
                <input
                  aria-label="Signature"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                  placeholder="0x… signature"
                  autoComplete="off"
                  spellCheck={false}
                  className="box-field w-full font-mono text-[13px]"
                />
                <button type="button" onClick={submitSignature} disabled={addressBusy || !signature.trim()} className="sp-action w-full disabled:opacity-40">
                  <span>{addressBusy ? 'CHECKING…' : 'SIGN IN'}</span>
                  <span className="sp-action__icon" aria-hidden>
                    ↗
                  </span>
                </button>
              </>
            )}
          </div>
        ) : null}
      </div>

      <div className="mt-8 flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3" aria-hidden>
        <span className="h-px flex-1 bg-line" />
        or
        <span className="h-px flex-1 bg-line" />
      </div>

      <p className="mt-8 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-3">Method 2 · Copy a prompt</p>
      <p className="mt-6 text-[14px] leading-relaxed text-ink-2">
        Copy this prompt and paste it to your AI agent (Binance AI Pro, or any agent with the <code className="font-mono text-peer">baw</code> CLI
        and an Agentic Wallet). It finds your address and signs. This page signs you in when it is done.
      </p>
      <pre
        aria-label="Agent login prompt"
        className="mt-4 max-h-56 overflow-auto whitespace-pre-wrap break-words border border-line bg-bg p-3 font-mono text-[11.5px] text-ink-2"
      >
        {pending ? pending.promptText : 'Preparing your prompt…'}
      </pre>
      <button type="button" onClick={copyPrompt} disabled={!pending} className="sp-action mt-3 w-full disabled:opacity-40">
        <span>{copied ? 'COPIED ✓' : 'COPY PROMPT'}</span>
        <span className="sp-action__icon" aria-hidden>
          ⧉
        </span>
      </button>
      {pending ? (
        <p className="mt-3 font-mono text-[12px] uppercase tracking-[0.04em] text-peer" role="status">
          Waiting for your agent…
        </p>
      ) : null}

      <div className="mt-8 border-t border-line pt-5 text-[13px] leading-relaxed text-ink-3">
        <p>
          Not sure of your address? Ask your AI agent to run <code className="font-mono text-peer">baw wallet address --json</code> and use the
          BSC (56) entry.
        </p>
        <p className="mt-2">We never ask for keys or passwords. The signature only proves this wallet is yours.</p>
      </div>
    </section>
  )
}
