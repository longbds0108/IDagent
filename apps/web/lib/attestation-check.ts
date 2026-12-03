import { encodeAbiParameters, keccak256, parseEventLogs, type Address, type Hex } from 'viem'
import { keyToBytes32, skillAttestationAbi } from '@skillproof/shared'

/** The key the contract uses for one active attestation: keccak256(abi.encode(issuer, profile, project, skill)). */
export function attestationKeyOf(issuer: Address, subjectProfileId: bigint, projectId: bigint, skill: string): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32' }],
      [issuer, subjectProfileId, projectId, keyToBytes32(skill)],
    ),
  )
}

export interface ExpectedAttestation {
  issuer: Address
  subjectProfileId: bigint
  projectId: bigint
  skill: string
  metadataHash: Hex
}

/**
 * True when a mined receipt contains the AttestationIssued event this action should produce:
 * emitted by the attestation contract, for this signer, profile, project version, skill and note hash.
 */
export function hasAttestationEvent(
  logs: Parameters<typeof parseEventLogs>[0]['logs'],
  contract: Address,
  expected: ExpectedAttestation,
): boolean {
  const skillKey = keyToBytes32(expected.skill).toLowerCase()
  const events = parseEventLogs({ abi: skillAttestationAbi, logs, eventName: 'AttestationIssued' })
  return events.some(
    (e) =>
      e.address.toLowerCase() === contract.toLowerCase() &&
      e.args.issuer.toLowerCase() === expected.issuer.toLowerCase() &&
      e.args.subjectProfileId === expected.subjectProfileId &&
      e.args.projectId === expected.projectId &&
      e.args.skillKey.toLowerCase() === skillKey &&
      e.args.metadataHash.toLowerCase() === expected.metadataHash.toLowerCase(),
  )
}
