import { describe, expect, it } from 'vitest'
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from 'viem'
import { keyToBytes32, skillAttestationAbi } from '@skillproof/shared'
import { attestationKeyOf, hasAttestationEvent, type ExpectedAttestation } from './attestation-check'

const CONTRACT = '0x713B02D4539F1D9EB60123C68cbf0D9fFA83612c' as Address
const ISSUER = '0xa708294C2c85e04526D4930bCF18f5d10C2cC241' as Address
const NOTE = `0x${'cd'.repeat(32)}` as Hex

const expected: ExpectedAttestation = {
  issuer: ISSUER,
  subjectProfileId: 3n,
  projectId: 7n,
  skill: 'solidity',
  metadataHash: NOTE,
}

/** The log the contract emits for AttestationIssued(1, issuer, 3, 7, "solidity", note). */
function issuedLog(overrides: Partial<{ address: Address; issuer: Address; subject: bigint; project: bigint; skill: string; note: Hex }> = {}) {
  const topics = encodeEventTopics({
    abi: skillAttestationAbi,
    eventName: 'AttestationIssued',
    args: { attestationId: 1n, issuer: overrides.issuer ?? ISSUER, subjectProfileId: overrides.subject ?? 3n },
  })
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'bytes32' }, { type: 'bytes32' }],
    [overrides.project ?? 7n, keyToBytes32(overrides.skill ?? 'solidity'), overrides.note ?? NOTE],
  )
  return { address: overrides.address ?? CONTRACT, topics, data } as never
}

describe('attestation receipt check', () => {
  it('accepts the event this action produces', () => {
    expect(hasAttestationEvent([issuedLog()], CONTRACT, expected)).toBe(true)
  })

  it('rejects an event from another contract', () => {
    const other = '0x209f0E30e1aec3470fF41a8fC67b0351f51a5433' as Address
    expect(hasAttestationEvent([issuedLog({ address: other })], CONTRACT, expected)).toBe(false)
  })

  it('rejects a different signer, profile, project version, skill or note', () => {
    const cases = [
      issuedLog({ issuer: '0x0000000000000000000000000000000000000001' }),
      issuedLog({ subject: 4n }),
      issuedLog({ project: 8n }),
      issuedLog({ skill: 'rust' }),
      issuedLog({ note: `0x${'ef'.repeat(32)}` }),
    ]
    for (const log of cases) expect(hasAttestationEvent([log], CONTRACT, expected)).toBe(false)
  })

  it('rejects a receipt with no attestation event', () => {
    expect(hasAttestationEvent([], CONTRACT, expected)).toBe(false)
  })

  it('computes a 32-byte key for the contract mapping', () => {
    const key = attestationKeyOf(ISSUER, 3n, 7n, 'solidity')
    expect(key).toMatch(/^0x[0-9a-f]{64}$/)
    expect(attestationKeyOf(ISSUER, 3n, 7n, 'rust')).not.toBe(key)
  })
})
