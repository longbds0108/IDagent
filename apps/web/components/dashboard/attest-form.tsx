'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { normalizeKey, relationships, skillAttestationAbi } from '@skillproof/shared'
import type { Address } from 'viem'
import { ActionRunner } from '@/components/action-runner'
import { AddressLink } from '@/components/links'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { Notice } from '@/components/ui/card'
import { useIdentity } from '@/components/wallet/identity'
import { attestationKeyOf } from '@/lib/attestation-check'
import { uploadMetadata } from '@/lib/client-api'
import { deployedContracts } from '@/lib/env'
import { publicClient } from '@/lib/public-client'
import { useIssued, useProfileBundle } from './hooks'

export function AttestForm({ initial }: { initial: { profile?: string; project?: string; skill?: string } }) {
  const { address } = useIdentity()
  const [target, setTarget] = useState(initial.profile ?? '')
  const [debounced, setDebounced] = useState(initial.profile ?? '')
  const [projectId, setProjectId] = useState(initial.project ?? '')
  const [skill, setSkill] = useState(initial.skill ?? '')
  const [relationship, setRelationship] = useState<(typeof relationships)[number]>('collaborator')
  const [comment, setComment] = useState('')
  const issued = useIssued()

  useEffect(() => {
    const t = setTimeout(() => setDebounced(target.trim()), 400)
    return () => clearTimeout(t)
  }, [target])

  const bundle = useProfileBundle(debounced || null)
  const b = bundle.data
  const active = useMemo(() => b?.projects.filter((p) => p.status === 'active') ?? [], [b])
  const project = active.find((p) => p.id === projectId)
  const skillKey = normalizeKey(skill)
  const isSelf = !!b && !!address && b.profile.owner.toLowerCase() === address.toLowerCase()
  const duplicate = issued.data?.attestations.find(
    (a) => a.active && a.subjectProfileId === b?.profile.id && a.projectId === projectId && a.skill === skillKey,
  )

  useEffect(() => {
    if (!projectId && active.length === 1) setProjectId(active[0]!.id)
  }, [active, projectId])

  // The active attestation for this signer, profile, project version and skill, read before signing.
  // Watching for a change from this value means an old attestation can never count as the new one.
  const contracts = deployedContracts()
  const baseline = useRef<bigint>(0n)
  const reviewHref = b && project && skillKey
    ? `/review?${new URLSearchParams({ profile: b.profile.id, project: project.id, skill: skillKey })}`
    : undefined

  async function readActive(): Promise<bigint> {
    if (!contracts || !address || !b || !project || !skillKey) return 0n
    return publicClient.readContract({
      address: contracts.attestationRegistry,
      abi: skillAttestationAbi,
      functionName: 'activeAttestationByKey',
      args: [attestationKeyOf(address as Address, BigInt(b.profile.id), BigInt(project.id), skillKey)],
    })
  }

  async function prepare() {
    const { hash } = await uploadMetadata('attestation', { relationship, comment })
    baseline.current = await readActive()
    return { action: 'attest' as const, profileId: BigInt(b!.profile.id), projectId: BigInt(project!.id), skill: skillKey!, metadataHash: hash }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Builder" htmlFor="at-target" hint="Profile id or the .ai name bound on attested" error={debounced && bundle.isError ? 'Profile not found' : null}>
          <Input id="at-target" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="e.g. 12 or alice.ai" className="font-mono" />
        </Field>
        <Field label="Project" htmlFor="at-project">
          <Select id="at-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={!b}>
            <option value="">{b ? (active.length ? 'Choose a project' : 'No active projects') : '—'}</option>
            {active.map((p) => (
              <option key={p.id} value={p.id}>
                #{p.id} · {p.meta.data?.title ?? 'untitled'}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {b ? (
        <p className="text-[13px] text-ink-2">
          Attesting for <strong>{b.profile.meta.data?.displayName ?? `profile #${b.profile.id}`}</strong>
          {b.profile.agentLabel ? <span className="font-mono"> ({b.profile.agentLabel}.ai)</span> : null}. Review their evidence on the{' '}
          <a className="underline" href={`/p/${b.profile.id}${projectId ? `#project-${projectId}` : ''}`} target="_blank" rel="noreferrer">
            public profile ↗
          </a>{' '}
          before signing.
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Skill" htmlFor="at-skill" hint={skillKey ? `Key: ${skillKey}` : 'Pick one the project lists, or type another'} error={skill && !skillKey ? 'Cannot normalize this skill' : null}>
          <Input id="at-skill" list="at-skill-list" value={skill} onChange={(e) => setSkill(e.target.value)} className="font-mono" />
          <datalist id="at-skill-list">
            {project?.meta.data?.skills.map((k) => <option key={k} value={k} />)}
          </datalist>
        </Field>
        <Field label="Your relationship to this work" htmlFor="at-rel">
          <Select id="at-rel" value={relationship} onChange={(e) => setRelationship(e.target.value as typeof relationship)}>
            {relationships.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="What you witnessed (optional, public)" htmlFor="at-comment">
        <Textarea id="at-comment" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
      </Field>
      {isSelf ? <Notice tone="bad">You cannot attest to your own profile; the contract rejects self-attestation.</Notice> : null}
      {duplicate ? <Notice tone="warn">You already have active attestation #{duplicate.id} for this project and skill. Revoke it first to re-issue.</Notice> : null}
      {b && project && skillKey ? (
        <dl className="box-field grid gap-x-4 gap-y-2 p-4 text-[13.5px] sm:grid-cols-[150px_1fr]">
          <dt className="text-ink-3">You are signing</dt>
          <dd>
            That you observed <strong>{skillKey}</strong> on <strong>{project.meta.data?.title ?? `project #${project.id}`}</strong>, version #{project.id}.
          </dd>
          <dt className="text-ink-3">For builder</dt>
          <dd>
            {b.profile.meta.data?.displayName ?? `Profile #${b.profile.id}`} · profile #{b.profile.id} · <AddressLink address={b.profile.owner} />
          </dd>
          <dt className="text-ink-3">Relationship</dt>
          <dd>{relationship}</dd>
          <dt className="text-ink-3">Public note</dt>
          <dd>{comment.trim() || 'None'}</dd>
          <dt className="text-ink-3">Signed from</dt>
          <dd>
            <AddressLink address={address ?? ''} />
          </dd>
        </dl>
      ) : (
        <Notice>Pick a builder, a project version and a skill. The summary of what you sign appears here.</Notice>
      )}
      <Notice>
        You are signing a public statement from your own address. It proves that you signed it, not that it is true. You can
        revoke it later, but the history stays visible.
      </Notice>
      <ActionRunner
        label="Sign attestation on-chain"
        disabled={!b || !project || !skillKey || isSelf || !!duplicate}
        prepare={prepare}
        detect={async () => {
          const now = await readActive()
          return now > 0n && now !== baseline.current
        }}
        returnLink={reviewHref ? { href: reviewHref, label: 'Back to the review' } : undefined}
      />
    </div>
  )
}
