'use client'

import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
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
  secretHash: string
  origin: string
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
  const origin = window.location.origin
  return { secret, secretHash, origin, promptText: agentLoginPrompt(origin, secretHash), createdAt }
}

/** A new secret and the prompt that carries its hash. The secret stays in this browser. */
async function newPrompt(): Promise<PendingPrompt> {
  const p = await promptFor(randomSecret(), Date.now())
  remember(p)
  return p
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

type Method = 'address' | 'prompt'

/**
 * Sign in with your AI agent's Agentic Wallet. One prompt, one paste:
 * the agent signs, and this page signs you in by itself.
 * "Paste address" fills your address into the prompt, so the agent skips the lookup step.
 */
export function ConnectPanel() {
  const qc = useQueryClient()
  const [pending, setPending] = useState<PendingPrompt | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [method, setMethod] = useState<Method>('address')
  const [address, setAddress] = useState('')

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
    // Poll every second for the first two minutes (the agent usually finishes in that time), then every two.
    const startedAt = Date.now()
    let lastRun = 0
    async function tick() {
      const gap = Date.now() - startedAt < 120_000 ? 1_000 : POLL_MS
      if (stopped || busy || Date.now() - lastRun < gap) return
      busy = true
      lastRun = Date.now()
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
          // Show the signed-in page now, without waiting for another round trip to read the session.
          qc.setQueryData(['session'], { address: r.address, expiresAt: r.expiresAt })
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
    timer = setInterval(tick, 1_000)
    void tick()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
    }
  }, [pending, qc])

  const validAddress = ADDRESS_RE.test(address.trim()) ? address.trim() : null
  // With a valid address, the prompt already names it. Otherwise it is the generic prompt.
  const shownPrompt = pending
    ? method === 'address' && validAddress
      ? agentLoginPrompt(pending.origin, pending.secretHash, validAddress)
      : pending.promptText
    : null

  async function copyPrompt() {
    if (!shownPrompt) return
    try {
      await navigator.clipboard.writeText(shownPrompt)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Copy failed. Select the text and copy it by hand.')
    }
  }

  const tabClass = (m: Method) =>
    `rounded-full px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.08em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
      method === m ? 'bg-accent text-accent-ink shadow-[0_6px_18px_rgba(155,93,229,0.35)]' : 'text-ink-2 hover:text-ink'
    }`

  // Step numbers shift by one when the address step is shown.
  const copyStep = method === 'address' ? 2 : 1

  return (
    <section className="sp-panel mx-auto max-w-2xl p-6 sm:p-9">
      <p className="sp-label">CONNECT</p>
      <h2 className="sp-display mt-4 text-[clamp(2rem,4vw,3rem)]">Your Agent ID wallet</h2>
      <p className="mt-3 text-[15px] leading-relaxed text-ink-2">Sign in with your AI agent. Your wallet needs an Agent ID.</p>

      <div role="tablist" aria-label="Sign-in method" className="mt-7 grid grid-cols-2 gap-1 rounded-full border border-line bg-bg p-1">
        <button type="button" role="tab" id="tab-address" aria-selected={method === 'address'} aria-controls="connect-pane" onClick={() => setMethod('address')} className={tabClass('address')}>
          Paste address
        </button>
        <button type="button" role="tab" id="tab-prompt" aria-selected={method === 'prompt'} aria-controls="connect-pane" onClick={() => setMethod('prompt')} className={tabClass('prompt')}>
          Copy prompt
        </button>
      </div>

      {error ? (
        <p role="alert" className="mt-5 rounded-[12px] bg-bad-bg px-4 py-3 text-[13px] text-bad">
          {error}
        </p>
      ) : null}

      <div id="connect-pane" role="tabpanel" aria-labelledby={`tab-${method}`} className="mt-8">
        {method === 'address' ? (
          <Step n={1} done={!!validAddress} title="Paste your Agentic Wallet address">
            <input
              aria-label="Agentic Wallet address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              className="box-field mt-3 h-12 w-full px-4 font-mono text-[14px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
              {address.trim() && !validAddress ? (
                <span className="text-bad">Not a full address yet. It starts with 0x and has 42 characters.</span>
              ) : (
                <>
                  Not sure of it? Ask your agent to run <code className="font-mono text-peer">baw wallet address --json</code> and use the BSC (56)
                  entry. Or skip this step: the prompt works without it.
                </>
              )}
            </p>
          </Step>
        ) : null}

        <Step n={copyStep} title="Copy the prompt">
          <pre
            aria-label="Agent login prompt"
            className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[12px] border border-line bg-bg p-3 font-mono text-[11.5px] text-ink-2"
          >
            {shownPrompt ?? 'Preparing your prompt…'}
          </pre>
          <button type="button" onClick={copyPrompt} disabled={!shownPrompt} className="sp-action mt-3 w-full justify-center disabled:opacity-40">
            <span>{copied ? 'COPIED ✓' : 'COPY PROMPT'}</span>
            <span className="sp-action__icon" aria-hidden>
              ⧉
            </span>
          </button>
        </Step>

        <Step n={copyStep + 1} title="Paste it to your AI agent">
          <p className="mt-2 text-[13px] leading-relaxed text-ink-3">
            Binance AI Pro, or any agent with the <code className="font-mono text-peer">baw</code> CLI and an Agentic Wallet. It approves in your Binance
            App and sends the result back. This page signs you in when it is done.
          </p>
        </Step>

        {pending ? (
          <div role="status" className="mt-2 flex items-center gap-3 rounded-full bg-peer-bg px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.06em] text-peer">
            <span className="h-2 w-2 animate-pulse rounded-full bg-peer" aria-hidden />
            Waiting for your agent…
          </div>
        ) : null}
      </div>

      <div className="mt-8 border-t border-line pt-5 text-[12px] leading-relaxed text-ink-3">
        We never ask for keys, QR codes or passwords. The signature only proves this wallet is yours.
      </div>
    </section>
  )
}

/** One numbered step. A done step shows a check mark. */
function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children?: ReactNode }) {
  return (
    <div className="flex gap-4 pb-7">
      <span
        aria-hidden
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border font-mono text-[12px] ${
          done ? 'border-peer bg-peer text-accent-ink' : 'border-line-strong text-ink-2'
        }`}
      >
        {done ? '✓' : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium text-ink">{title}</p>
        {children}
      </div>
    </div>
  )
}
