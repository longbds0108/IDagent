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

type Method = 'address' | 'prompt'

/**
 * Sign in with your AI agent's Agentic Wallet, in one of two ways:
 * paste the address and sign a short command, or copy a prompt the agent follows by itself.
 */
export function ConnectPanel() {
  const qc = useQueryClient()
  const [pending, setPending] = useState<PendingPrompt | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [method, setMethod] = useState<Method>('address')
  // Paste-address method: the server returns a short login message for the agent to sign.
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
      // Approved. The status check above opens the session within a few seconds.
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

  const tabClass = (m: Method) =>
    `rounded-full px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.08em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
      method === m ? 'bg-accent text-accent-ink shadow-[0_6px_18px_rgba(155,93,229,0.35)]' : 'text-ink-2 hover:text-ink'
    }`

  return (
    <section className="sp-panel mx-auto max-w-2xl p-6 sm:p-9">
      <p className="sp-label">CONNECT</p>
      <h2 className="sp-display mt-4 text-[clamp(2rem,4vw,3rem)]">Your Agent ID wallet</h2>
      <p className="mt-3 text-[15px] leading-relaxed text-ink-2">Sign in with your AI agent. Your wallet needs an Agent ID.</p>

      <div role="tablist" aria-label="Sign-in method" className="mt-7 grid grid-cols-2 gap-1 rounded-full border border-line bg-bg p-1">
        <button type="button" role="tab" id="tab-address" aria-selected={method === 'address'} aria-controls="pane-address" onClick={() => setMethod('address')} className={tabClass('address')}>
          Paste address
        </button>
        <button type="button" role="tab" id="tab-prompt" aria-selected={method === 'prompt'} aria-controls="pane-prompt" onClick={() => setMethod('prompt')} className={tabClass('prompt')}>
          Copy prompt
        </button>
      </div>

      {error ? (
        <p role="alert" className="mt-5 rounded-[12px] bg-bad-bg px-4 py-3 text-[13px] text-bad">
          {error}
        </p>
      ) : null}

      <div id="pane-address" role="tabpanel" aria-labelledby="tab-address" hidden={method !== 'address'} className="mt-8">
        <Step n={1} done={!!login} title="Enter your Agentic Wallet address">
          <div className="mt-3 flex flex-col gap-3 sm:flex-row">
            <input
              aria-label="Agentic Wallet address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              className="box-field h-12 min-w-0 flex-1 px-4 font-mono text-[14px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
            <button
              type="button"
              onClick={startWithAddress}
              disabled={!pending || addressBusy}
              className="sp-action w-full justify-center disabled:opacity-40 sm:w-44"
            >
              <span>{addressBusy && !login ? 'CHECKING…' : 'CONNECT'}</span>
              <span className="sp-action__icon" aria-hidden>
                ↗
              </span>
            </button>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
            Not sure of it? Ask your agent to run <code className="font-mono text-peer">baw wallet address --json</code> and use the BSC (56) entry.
          </p>
        </Step>

        <Step n={2} done={sent} dim={!login} title="Copy the command to your agent">
          {login && !sent ? (
            <div className="mt-3 space-y-3">
              <pre
                aria-label="Agent sign command"
                className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[12px] border border-line bg-bg p-3 font-mono text-[11.5px] text-ink-2"
              >
                {login.command}
              </pre>
              <button type="button" onClick={copyLoginCommand} className="sp-action w-full justify-center">
                <span>{copiedCommand ? 'COPIED ✓' : 'COPY COMMAND'}</span>
                <span className="sp-action__icon" aria-hidden>
                  ⧉
                </span>
              </button>
              <p className="text-[12px] leading-relaxed text-ink-3">
                Your agent asks you to approve in the Binance App. This needs Developer Mode on (Agentic Wallet → Settings).
              </p>
            </div>
          ) : null}
        </Step>

        <Step n={3} dim={!login || sent} title="Paste the signature your agent returns">
          {sent ? (
            <p role="status" className="mt-3 font-mono text-[12px] uppercase tracking-[0.06em] text-peer">
              Signature received. Signing you in…
            </p>
          ) : login ? (
            <div className="mt-3 flex flex-col gap-3 sm:flex-row">
              <input
                aria-label="Signature"
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="0x… signature"
                autoComplete="off"
                spellCheck={false}
                className="box-field h-12 min-w-0 flex-1 px-4 font-mono text-[13px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
              />
              <button
                type="button"
                onClick={submitSignature}
                disabled={addressBusy || !signature.trim()}
                className="sp-action w-full justify-center disabled:opacity-40 sm:w-44"
              >
                <span>{addressBusy ? 'CHECKING…' : 'SIGN IN'}</span>
                <span className="sp-action__icon" aria-hidden>
                  ↗
                </span>
              </button>
            </div>
          ) : null}
        </Step>
      </div>

      <div id="pane-prompt" role="tabpanel" aria-labelledby="tab-prompt" hidden={method !== 'prompt'} className="mt-8">
        <Step n={1} title="Copy this prompt">
          <pre
            aria-label="Agent login prompt"
            className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[12px] border border-line bg-bg p-3 font-mono text-[11.5px] text-ink-2"
          >
            {pending ? pending.promptText : 'Preparing your prompt…'}
          </pre>
          <button type="button" onClick={copyPrompt} disabled={!pending} className="sp-action mt-3 w-full justify-center disabled:opacity-40">
            <span>{copied ? 'COPIED ✓' : 'COPY PROMPT'}</span>
            <span className="sp-action__icon" aria-hidden>
              ⧉
            </span>
          </button>
        </Step>

        <Step n={2} title="Paste it to your AI agent">
          <p className="mt-2 text-[13px] leading-relaxed text-ink-3">
            Binance AI Pro, or any agent with the <code className="font-mono text-peer">baw</code> CLI and an Agentic Wallet. It finds your address and
            signs. This page signs you in when it is done.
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

/** One numbered step. A done step shows a check mark; a dimmed step waits for the step before it. */
function Step({ n, title, done, dim, children }: { n: number; title: string; done?: boolean; dim?: boolean; children?: ReactNode }) {
  return (
    <div className={`flex gap-4 pb-7 transition-opacity ${dim ? 'opacity-45' : ''}`}>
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
