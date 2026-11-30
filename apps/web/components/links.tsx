'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { explorerAddressUrl, explorerTxUrl } from '@skillproof/shared'
import { publicEnv } from '@/lib/env'
import { shortAddress } from '@/lib/utils'

const linkCls = 'font-mono text-[10.5px] uppercase tracking-[0.04em] text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-peer hover:decoration-accent'

export function AddressLink({ address, label }: { address: string; label?: string }) {
  return (
    <a href={explorerAddressUrl(address, publicEnv.explorerUrl)} target="_blank" rel="noreferrer" className={`${linkCls} !normal-case`}>
      {label ?? shortAddress(address)}
    </a>
  )
}

/** "View transaction": finds the tx that wrote a record via a single-block log query. */
export function TxProofLinks({ hash, label = 'View transaction', showVerify = false }: { hash: string; label?: string; showVerify?: boolean }) {
  return (
    <>
      <a href={explorerTxUrl(hash, publicEnv.explorerUrl)} target="_blank" rel="noreferrer" className={linkCls}>
        {label} ↗
      </a>
      {showVerify ? <Link className={linkCls} href={`/verify?q=${hash}`} prefetch={false}>Decode transaction</Link> : null}
    </>
  )
}

export function TxLink({
  kind, id, block, label, showVerify,
}: { kind: string; id: string; block: number; label?: string; showVerify?: boolean }) {
  const q = useQuery({
    queryKey: ['tx', kind, id, block],
    enabled: block > 0,
    staleTime: Infinity,
    retry: 1,
    queryFn: async () => {
      const r = await fetch(`/api/tx?kind=${kind}&id=${id}&block=${block}`)
      if (!r.ok) throw new Error('lookup failed')
      const { hash } = (await r.json()) as { hash: string | null }
      if (!hash) throw new Error('no matching event yet')
      return hash
    },
  })
  if (!block) return null
  if (q.data) return <TxProofLinks hash={q.data} label={label} showVerify={showVerify} />
  if (q.isPending || q.isFetching) return <span className="sp-label" role="status">Finding transaction…</span>
  return (
    <>
      <span className="sp-label">Transaction unavailable</span>
      <button type="button" className={linkCls} onClick={() => void q.refetch()}>Retry</button>
      <a href={`${publicEnv.explorerUrl}/block/${block}`} target="_blank" rel="noreferrer" className={linkCls}>
        Browse block {block} ↗
      </a>
    </>
  )
}
