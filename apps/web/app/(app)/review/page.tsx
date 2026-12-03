import type { Metadata } from 'next'
import Link from 'next/link'
import { explorerAddressUrl, normalizeKey } from '@skillproof/shared'
import { profileHref } from '@/components/builder-card'
import { AddressLink, TxLink } from '@/components/links'
import { AttestationRow, CredentialCard, ProjectCard } from '@/components/records'
import { SectionHead } from '@/components/section-head'
import { buttonClass } from '@/components/ui/button'
import { Empty, Notice, PageHero } from '@/components/ui/card'
import { deployedContracts, isLocalRpc, publicEnv } from '@/lib/env'
import { getAttestationsReceived, getCredentialsOf, getProfile, getProjectsOf, readAgentIdBalance, resolveProfileId } from '@/lib/reads'
import { parseVerifyQuery } from '@/lib/verify-query'

export const metadata: Metadata = { title: 'Review a contribution' }
export const dynamic = 'force-dynamic'

const fieldClass = 'min-w-0 border border-line-strong bg-surface px-3 py-2 text-[14px] text-ink focus:border-accent'

async function loadReview(profileId: bigint) {
  const profile = await getProfile(profileId)
  if (!profile) return null
  const [projects, attestations, credentials, balance] = await Promise.all([
    getProjectsOf(profileId),
    getAttestationsReceived(profileId),
    getCredentialsOf(profileId),
    readAgentIdBalance(profile.owner).catch(() => null),
  ])
  return { profile, projects: projects.reverse(), attestations, credentials, balance }
}

async function Review({ refValue, projectId, skillInput }: { refValue: string; projectId: string; skillInput: string }) {
  if (!deployedContracts()) return <Notice tone="warn">Contracts are unavailable on this deployment.</Notice>
  const skill = skillInput ? normalizeKey(skillInput) : null
  if (skillInput && !skill) return <Notice tone="warn">Enter a skill key of up to 32 characters.</Notice>

  let data: Awaited<ReturnType<typeof loadReview>>
  try {
    const parsed = parseVerifyQuery(refValue)
    const ref = parsed.kind === 'profile' ? parsed.ref : parsed.kind === 'address' ? parsed.address : null
    const id = ref === null ? null : await resolveProfileId(ref)
    data = id ? await loadReview(id) : null
  } catch {
    return <Notice tone="warn">Could not load this review from BNB Smart Chain. Try again shortly.</Notice>
  }
  if (!data) return <Notice tone="warn">Profile unavailable. Check the profile link or try again shortly.</Notice>

  const { profile, projects, attestations, credentials, balance } = data
  const name = profile.meta.data?.displayName ?? (profile.agentLabel ? `${profile.agentLabel}.ai` : `Builder #${profile.id}`)
  const project = projectId ? projects.find((p) => p.id === projectId) : projects.find((p) => p.status === 'active') ?? projects[0]
  const scoped = attestations.filter((a) => a.projectId === project?.id && (!skill || a.skill === skill)).reverse()
  const currentSigners = new Set(scoped.filter((a) => a.active).map((a) => a.issuer.toLowerCase())).size
  const projectLink = (id: string) => `/review?${new URLSearchParams({ profile: profile.id, project: id, ...(skill ? { skill } : {}) })}`
  const attestLink = project?.status === 'active'
    ? `/dashboard/endorsements?${new URLSearchParams({ profile: profile.id, project: project.id, ...(skill ? { skill } : {}) })}`
    : undefined
  const held = balance === null ? 'Check unavailable' : balance > 0n ? 'Held now' : 'No balance now'

  return (
    <>
      <section className="sp-panel space-y-4 p-5">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <h2 className="sp-display text-3xl">{name}</h2>
          <Link href={profileHref(profile)} className="text-sm text-ink-2 underline">Open profile</Link>
          <AddressLink address={profile.owner} />
        </div>
        <p className="text-sm text-ink-2">
          Agent ID at registration: <strong className="text-ink">checked by the contract</strong>
          {profile.agentLabel ? <> · {profile.agentLabel}.ai bound on-chain</> : null}
        </p>
        <p className="text-sm text-ink-2">
          Current balance (not the same as at registration): <strong className="text-ink">{held}</strong>
        </p>
        <p className="max-w-2xl text-sm leading-relaxed text-ink-2">
          The profile registry checked the builder’s Agent ID at registration. The status above comes from a current
          balance check against the <a className="underline" href={explorerAddressUrl(publicEnv.agentId, publicEnv.explorerUrl)} target="_blank" rel="noreferrer">Agent ID contract</a>.
        </p>
        <div className="flex flex-wrap gap-4">
          <TxLink kind="profile-created" id={profile.id} block={profile.createdBlock} label="Profile registration" showVerify />
          <Link className="text-sm underline" href={`/verify?q=${profile.owner}`}>Check wallet and roles</Link>
        </div>
      </section>

      {projects.length ? (
        <form action="/review" className="sp-panel grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <input type="hidden" name="profile" value={profile.id} />
          <label className="grid gap-1 text-sm">
            Project version
            <select className={fieldClass} name="project" defaultValue={project?.id ?? ''}>
              {!project ? <option value="" disabled>Choose a project</option> : null}
              {projects.map((p) => <option key={p.id} value={p.id}>#{p.id} · {p.meta.data?.title ?? 'Project'} · {p.status}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Skill to review (optional)
            <input className={fieldClass} name="skill" list="review-skills" defaultValue={skill ?? ''} maxLength={64} placeholder="e.g. solidity" />
            <datalist id="review-skills">
              {project?.meta.data?.skills.map((key) => <option key={key} value={key} />)}
            </datalist>
          </label>
          <button className={buttonClass('primary', 'md')}>Review evidence</button>
        </form>
      ) : null}

      <section className="space-y-4">
        <SectionHead kicker="BUILDER EVIDENCE" title="Project record" note="Open the original contribution links and check that the metadata hash matches the on-chain record." />
        {project ? <ProjectCard project={project} revisionHref={projectLink} endorseHref={attestLink} /> : <Empty>{projectId ? 'That project does not belong to this profile.' : 'This builder has not published a project.'}</Empty>}
      </section>

      {project ? (
        <section className="space-y-4">
          <SectionHead kicker="AGENT ID SIGNERS" title={skill ? `Peer evidence for ${skill}` : 'Peer evidence'} note="The attestation contract checked each signer’s Agent ID when they signed for this project record and skill." />
          {project.status === 'active' ? (
            <p className="text-sm text-ink-2">{currentSigners} distinct Agent ID {currentSigners === 1 ? 'wallet has' : 'wallets have'} an unrevoked attestation for {skill ? `${skill} on ` : ''}this version.</p>
          ) : (
            <Notice tone="warn">This project version is {project.status}. Its signatures remain auditable here and apply to this version only.</Notice>
          )}
          {scoped.length ? (
            <ul className="space-y-3">
              {scoped.map((a) => <AttestationRow key={a.id} a={a} />)}
            </ul>
          ) : <Empty>No peer attestations match this project version and skill filter.</Empty>}
        </section>
      ) : null}

      <section className="space-y-4">
        <SectionHead kicker="ORGANIZATION ISSUANCE" title="Profile credentials" note="These credentials apply to the profile. Consult each credential’s criteria and evidence for its scope." />
        {credentials.length ? credentials.map((c) => <CredentialCard key={c.id} cred={c} />) : <Empty>No organization has issued credentials for this profile yet.</Empty>}
      </section>
      {project ? (
        <Link className="text-sm underline text-ink-2" href={projectLink(project.id)}>Permanent link to this review</Link>
      ) : null}
    </>
  )
}

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ profile?: string | string[]; project?: string | string[]; skill?: string | string[] }>
}) {
  const query = await searchParams
  const profile = typeof query.profile === 'string' ? query.profile.trim().slice(0, 256) : ''
  const project = typeof query.project === 'string' ? query.project.slice(0, 78) : ''
  const skill = typeof query.skill === 'string' ? query.skill.trim().slice(0, 64) : ''
  return (
    <div className="space-y-10 pb-12">
      <PageHero kicker={isLocalRpc ? 'LOCAL DEMO · CONTRIBUTION REVIEW' : 'BNB SMART CHAIN · CONTRIBUTION REVIEW'} title="Review a contribution" lede="Choose the exact project version and skill. Follow the evidence, check who signed, and share the review URL with your team." />
      <form action="/review" className="sp-panel grid gap-3 p-4 sm:grid-cols-[1fr_auto] sm:items-end">
        <label className="grid gap-1 text-sm">
          Builder profile
          <input className={fieldClass} name="profile" defaultValue={profile} maxLength={256} required placeholder="Profile URL, number, bound .ai name, or wallet address" />
        </label>
        <button className={buttonClass('primary', 'md')}>Open review</button>
      </form>
      {profile ? <Review refValue={profile} projectId={project} skillInput={skill} /> : <p className="text-sm text-ink-2">Start with a link from a builder or <Link href="/builders" className="underline">browse profiles</Link>.</p>}
    </div>
  )
}
